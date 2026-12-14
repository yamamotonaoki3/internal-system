import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { REASSIGNMENT_OVERRIDE_LIMIT } from "../../../../shared/department-rules";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { SelectField } from "../../components/SelectField";
import { isConflictError } from "../../services/api-client";
import { authKeys } from "../auth";
import {
  fetchReassignmentTargets,
  type DeactivationStatus,
  type Department,
  type ReassignInput,
  type ReassignedDepartment,
  type ReassignmentChoice,
  type ReassignmentTarget,
  type ReassignmentTargetPage,
} from "./department-api";
import { linkAbort, reportForbiddenRead } from "../management-access";
import { departmentKeys } from "./query-keys";
import { buildReassignInput } from "./reassign-selection";
import { useAllDepartments } from "./useAllDepartments";
import { useDepartmentMutations } from "./useDepartmentMutations";
import {
  ConfirmationChangedError,
  isApiError,
  NotSentError,
} from "./write-errors";

type Props = {
  status: DeactivationStatus | undefined;
  statusReady: boolean;
  userId: string;
  refreshStatus: () => Promise<unknown>;
  onDone: (result: ReassignedDepartment) => void;
  onGone: () => void;
  onForbidden: () => void;
  signal?: AbortSignal;
};
type EditorProps = Omit<Props, "status"> & { status: DeactivationStatus };
type WriteError = { message: string; fields?: string[] };

const statusLabels = {
  active: "進行中",
  closed: "終了",
  pending: "審査中",
} as const;

// 選んだ部署が候補から消えた行は、一括と同じに戻さず未解決として残す（指定と違う部署へ移さない）
const UNRESOLVED_VALUE = "unresolved";
const UNRESOLVED_ROW = "指定した部署が無効になりました。選び直してください";
const UNRESOLVED_SECTION =
  "無効になった部署を指定している行があります。行ごとに選び直すか「一括と同じ」を選んでください";

const choiceKey = ({ kind, id }: Pick<ReassignmentChoice, "kind" | "id">) =>
  `${kind}:${id}`;

function optionsFor(departments: Department[], sourceId: string) {
  return departments.filter(
    (department) => department.id !== sourceId && department.isActive,
  );
}

function readPages(pages: ReassignmentTargetPage[] = []) {
  const token = pages[0]?.targetToken;
  return {
    token,
    consistent: pages.every((page) => page.targetToken === token),
    items: pages.flatMap((page) => page.items),
    more: pages.at(-1)?.nextCursor != null,
  };
}

function currentSelection(
  status: DeactivationStatus,
  page: ReturnType<typeof readPages>,
  options: Department[],
  destination: string,
  overrides: Map<string, ReassignmentChoice>,
) {
  const available = new Set(options.map((option) => option.id));
  const visibleKeys = new Set(page.items.map(choiceKey));
  const chosen = [...overrides.values()];
  const eligible = chosen.filter((choice) =>
    available.has(choice.toDepartmentId),
  );
  const visible = eligible.filter((choice) =>
    visibleKeys.has(choiceKey(choice)),
  );
  const toDepartmentId = available.has(destination) ? destination : "";
  const input =
    page.token && toDepartmentId
      ? buildReassignInput(
          {
            toDepartmentId,
            version: status.version,
            expectedCaseCount: status.caseCount,
            expectedRequestCount: status.requestCount,
            targetToken: page.token,
          },
          visible,
        )
      : undefined;
  const unresolved = eligible.length !== chosen.length;
  const unconfirmed =
    page.more && chosen.some((choice) => !visibleKeys.has(choiceKey(choice)));
  return {
    toDepartmentId,
    input,
    unresolved,
    unconfirmed,
    incomplete: unresolved || unconfirmed,
  };
}

function writeMessages(error: WriteError | undefined, tooMany: boolean) {
  const defaultError = error?.fields?.includes("toDepartmentId")
    ? error.message
    : undefined;
  const individualError = error?.fields?.includes("overrides")
    ? error.message
    : undefined;
  return {
    defaultError,
    individualError: tooMany
      ? `行ごとの指定は${REASSIGNMENT_OVERRIDE_LIMIT}件までです`
      : individualError,
    generalError: defaultError || individualError ? undefined : error?.message,
  };
}

function readErrorMessage(consistent: boolean, errors: unknown[]) {
  // 対象が多すぎる等、サーバーが理由を返す409は、古いページの食い違いより先に理由を示す
  const conflict = errors.filter(isApiError).find(isConflictError);
  if (conflict) return conflict.message;
  if (!consistent) return "付け替えの対象が変わりました";
  if (errors.some(Boolean))
    return "付け替えの対象または候補を読み込めませんでした";
  return undefined;
}

function accessError(targetError: unknown, departmentError: unknown) {
  if (
    [targetError, departmentError].some(
      (error) => isApiError(error) && error.code === "FORBIDDEN",
    )
  )
    return "forbidden";
  if (isApiError(targetError) && targetError.status === 404) return "gone";
  return undefined;
}

function DepartmentOptions({ departments }: { departments: Department[] }) {
  return departments.map((department) => (
    <option key={department.id} value={department.id}>
      {department.name}
    </option>
  ));
}

function ReassignmentChoices({
  items,
  options,
  overrides,
  disabled,
  onSelect,
}: {
  items: ReassignmentTarget[];
  options: Department[];
  overrides: Map<string, ReassignmentChoice>;
  disabled: boolean;
  onSelect: (choice: ReassignmentChoice) => void;
}) {
  if (items.length === 0) return null;
  const available = new Set(options.map((option) => option.id));
  return (
    <ul className="space-y-2">
      {items.map((item) => {
        const key = choiceKey(item);
        const chosen = overrides.get(key)?.toDepartmentId;
        const unresolved = chosen !== undefined && !available.has(chosen);
        return (
          <li key={key} className="rounded-md border border-border p-3">
            <p>
              {item.kind === "case" ? `案件 ${item.caseNumber}` : "申請"} ·{" "}
              {statusLabels[item.status]}
            </p>
            <p className="font-bold">{item.title}</p>
            <p>
              {item.departments
                .map(
                  (department) =>
                    `${department.name}${department.isActive ? "" : "（無効）"}`,
                )
                .join("、")}
            </p>
            <SelectField
              label={`${item.title}の付け替え先`}
              value={unresolved ? UNRESOLVED_VALUE : (chosen ?? "")}
              disabled={disabled}
              error={unresolved ? UNRESOLVED_ROW : undefined}
              onChange={(event) =>
                onSelect({
                  kind: item.kind,
                  id: item.id,
                  toDepartmentId: event.target.value,
                })
              }
            >
              {unresolved && (
                <option value={UNRESOLVED_VALUE} disabled>
                  選び直してください
                </option>
              )}
              <option value="">一括と同じ</option>
              <DepartmentOptions departments={options} />
            </SelectField>
          </li>
        );
      })}
    </ul>
  );
}

function ReassignmentReadState({
  fetching,
  pending,
  message,
  onRefresh,
}: {
  fetching: boolean;
  pending: boolean;
  message: string | undefined;
  onRefresh: () => void;
}) {
  return (
    <>
      {pending && <p role="status">付け替えの対象と候補を読み込んでいます</p>}
      {message && (
        <>
          <Alert tone="error" role="alert">
            {message}
          </Alert>
          <Button variant="secondary" disabled={fetching} onClick={onRefresh}>
            もう一度読み込む
          </Button>
        </>
      )}
    </>
  );
}

function ErrorNotice({ message }: { message: string | undefined }): ReactNode {
  return message ? (
    <Alert tone="error" role="alert">
      {message}
    </Alert>
  ) : null;
}

function useReassignmentWrite(
  { status, onDone, onForbidden, onGone, signal: guardSignal }: EditorProps,
  refresh: () => Promise<void>,
  onSaved: () => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  const { reassign } = useDepartmentMutations();
  const operation = useRef<AbortController | null>(null);
  const [error, setError] = useState<WriteError>();
  const [saving, setSaving] = useState(false);

  useLayoutEffect(() => () => operation.current?.abort(), []);

  async function handleFailure(cause: unknown, signal: AbortSignal) {
    if (signal.aborted || cause instanceof NotSentError) return;
    if (cause instanceof ConfirmationChangedError) {
      setError({ message: cause.message });
      return;
    }
    if (isApiError(cause)) {
      if (cause.code === "FORBIDDEN") {
        onForbidden();
        return;
      }
      if (cause.status === 404) {
        onGone();
        return;
      }
      if (cause.code === "REAUTH_REQUIRED") {
        setError({
          message: "再認証の有効期間が切れました。もう一度操作してください。",
        });
        await queryClient.invalidateQueries({ queryKey: authKeys.session });
        return;
      }
      // 利用者の食い違いの409は、共通の処理がセッションを取り直すため、ここでは取り直さない
      if (isConflictError(cause)) {
        setError({ message: cause.message });
        await refresh();
        return;
      }
      if (cause.code === "VALIDATION_ERROR") {
        setError({ message: cause.message, fields: cause.fields });
        return;
      }
    }
    setError({ message: "送れませんでした。もう一度お試しください" });
  }

  async function submit(input: ReassignInput, confirmed: () => boolean) {
    if (operation.current !== null) return;
    const controller = linkAbort(guardSignal);
    operation.current = controller;
    setSaving(true);
    setError(undefined);
    try {
      const result = await reassign.mutateAsync({
        id: status.id,
        input,
        confirmed,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      onDone(result);
      await onSaved();
    } catch (cause) {
      await handleFailure(cause, controller.signal);
    } finally {
      operation.current = null;
      setSaving(false);
    }
  }

  return { error, saving, submit, clearError: () => setError(undefined) };
}

// 保存中かどうかを除いた「いま送れる内容」。再認証を待つ間に変わっていないかを、送信の直前に確かめる
function useSendableInput(
  allowed: boolean,
  selected: ReturnType<typeof currentSelection>["input"],
) {
  const sendable =
    allowed && selected?.kind === "ready" ? selected.input : undefined;
  const latest = useRef(sendable);
  useLayoutEffect(() => {
    latest.current = sendable;
  });
  return {
    sendable,
    stillSendable: (confirmed: ReassignInput) => () =>
      JSON.stringify(latest.current) === JSON.stringify(confirmed),
  };
}

function useReassignEditor(props: EditorProps) {
  const { status, statusReady, userId, refreshStatus, onForbidden, onGone } =
    props;
  const [destination, setDestination] = useState("");
  const [overrides, setOverrides] = useState(
    new Map<string, ReassignmentChoice>(),
  );
  const departments = useAllDepartments(userId, true, onForbidden);
  const targets = useInfiniteQuery({
    queryKey: departmentKeys.reassignTargets(status.id, userId),
    queryFn: ({ pageParam, signal }) =>
      reportForbiddenRead(
        fetchReassignmentTargets(status.id, pageParam, signal),
        onForbidden,
      ),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    gcTime: 0,
    refetchOnMount: "always",
    // 確認した全対象の照合値を、画面の復帰だけで置き換えない。
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const blocked = accessError(targets.error, departments.error);
  useLayoutEffect(() => {
    if (blocked === "forbidden") onForbidden();
    if (blocked === "gone") onGone();
  }, [blocked, onForbidden, onGone]);

  async function refresh() {
    const [latestTargets, latestDepartments] = await Promise.all([
      targets.refetch(),
      departments.refetch(),
      refreshStatus(),
    ]);
    if (!latestDepartments.isSuccess || !latestTargets.isSuccess) return;
    const permitted = new Set(
      optionsFor(latestDepartments.data, status.id).map(
        (department) => department.id,
      ),
    );
    // 行ごとの指定は、対象でなくなった行だけを捨てる（無効になった部署の指定は未解決として残す）
    const page = readPages(latestTargets.data.pages);
    const latestKeys = new Set(page.items.map(choiceKey));
    setDestination((previous) => (permitted.has(previous) ? previous : ""));
    setOverrides(
      (previous) =>
        new Map(
          [...previous].filter(([key]) => page.more || latestKeys.has(key)),
        ),
    );
  }

  const write = useReassignmentWrite(props, refresh, async () => {
    setDestination("");
    setOverrides(new Map());
    await Promise.all([targets.refetch(), refreshStatus()]);
  });
  const page = readPages(targets.data?.pages);
  const options = optionsFor(departments.data ?? [], status.id);
  const selection = currentSelection(
    status,
    page,
    options,
    destination,
    overrides,
  );
  const message = readErrorMessage(page.consistent, [
    targets.error,
    departments.error,
  ]);
  const fetching = departments.isFetching || targets.isFetching;
  const enabled = statusReady && !message && !fetching && !write.saving;
  const { sendable, stillSendable } = useSendableInput(
    statusReady && !message && !selection.incomplete && page.items.length > 0,
    selection.input,
  );
  const canSubmit = enabled && sendable !== undefined;

  return {
    blocked,
    page,
    options,
    overrides,
    selection,
    fetching,
    enabled,
    canSubmit,
    message,
    pending: targets.isPending || departments.isPending,
    destinationsLoaded: departments.data !== undefined,
    empty: targets.isSuccess && page.items.length === 0,
    messages: writeMessages(
      write.error,
      selection.input?.kind === "too_many_overrides",
    ),
    refresh,
    more: targets.fetchNextPage,
    submit() {
      if (!canSubmit) return;
      return write.submit(sendable, stillSendable(sendable));
    },
    selectDestination(value: string) {
      setDestination(value);
      write.clearError();
    },
    selectOverride(choice: ReassignmentChoice) {
      setOverrides((previous) => {
        const key = choiceKey(choice);
        const next = new Map(previous);
        if (choice.toDepartmentId === "") next.delete(key);
        else next.set(key, choice);
        return next;
      });
      write.clearError();
    },
  };
}

export function ReassignSection({ status, ...props }: Props) {
  if (!status?.isActive || status.caseCount + status.requestCount === 0)
    return null;
  return <ReassignEditor {...props} status={status} />;
}

function ReassignEditor(props: EditorProps) {
  const editor = useReassignEditor(props);
  if (editor.blocked) return null;
  const { status } = props;
  return (
    <section aria-label="担当部署の付け替え" className="space-y-3">
      <h3 className="font-bold">担当部署の付け替え</h3>
      <ReassignmentReadState
        fetching={editor.fetching}
        pending={editor.pending}
        message={editor.message}
        onRefresh={() => void editor.refresh()}
      />
      {editor.destinationsLoaded && (
        <SelectField
          label="一括の付け替え先"
          value={editor.selection.toDepartmentId}
          disabled={!editor.enabled || editor.options.length === 0}
          error={editor.messages.defaultError}
          onChange={(event) => editor.selectDestination(event.target.value)}
        >
          <option value="">
            {editor.options.length === 0
              ? "有効な付け替え先がありません"
              : "付け替え先を選んでください"}
          </option>
          <DepartmentOptions departments={editor.options} />
        </SelectField>
      )}
      {editor.empty && <p>付け替える案件・申請はありません</p>}
      <ErrorNotice message={editor.messages.individualError} />
      <ErrorNotice
        message={editor.selection.unresolved ? UNRESOLVED_SECTION : undefined}
      />
      <ReassignmentChoices
        items={editor.page.items}
        options={editor.options}
        overrides={editor.overrides}
        disabled={!editor.enabled || editor.selection.toDepartmentId === ""}
        onSelect={editor.selectOverride}
      />
      {editor.page.more && (
        <Button
          variant="secondary"
          disabled={editor.fetching || !editor.page.consistent}
          onClick={() => void editor.more()}
        >
          さらに表示
        </Button>
      )}
      {editor.selection.unconfirmed && (
        <p role="status">
          選択した案件・申請を確かめるため、続きの一覧を表示してください
        </p>
      )}
      <ErrorNotice message={editor.messages.generalError} />
      <Button disabled={!editor.canSubmit} onClick={() => void editor.submit()}>
        {status.caseCount + status.requestCount}件を付け替える
      </Button>
    </section>
  );
}
