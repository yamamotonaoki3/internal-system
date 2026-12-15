import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { isConflictError } from "../../services/api-client";
import { fetchOwnerCandidates, type Department } from "./department-api";
import {
  describeOwnerChange,
  type ConfirmedOwnerChange,
} from "./owner-change-summary";
import { needsSuccessor, reviewOwnerChange } from "./owner-selection";
import { OwnerSelectFields } from "./OwnerSelectFields";
import { linkAbort, reportForbiddenRead } from "../management-access";
import { departmentKeys } from "./query-keys";
import { useDepartmentMutations } from "./useDepartmentMutations";
import {
  describeWriteError,
  isApiError,
  isDepartmentAccessDenied,
} from "./write-errors";

type Props = {
  department: Department | null;
  userId: string;
  onForbidden: () => void;
  signal?: AbortSignal;
  reloadTarget: () => Promise<Department | null>;
  onClose: () => void;
  onDone: () => void;
  onGone: () => void;
};

type Phase = "select" | "confirm" | "refreshing" | "refreshFailed";
type SelectionError = { field: "owner" | "successor"; message: string };
type RefreshReason =
  | { kind: "conflict"; message: string }
  | { kind: "validation"; selectionError: SelectionError };

function refreshReasonFor(
  error: unknown,
  message: string,
): RefreshReason | undefined {
  if (isConflictError(error)) return { kind: "conflict", message };
  if (!isApiError(error) || error.status !== 422) return;
  if (error.fields?.includes("ownerUserId")) {
    return { kind: "validation", selectionError: { field: "owner", message } };
  }
  if (error.fields?.includes("previousDepartmentSuccessorUserId")) {
    return {
      kind: "validation",
      selectionError: { field: "successor", message },
    };
  }
}

function selectionPrompt(
  field: SelectionError["field"],
  refreshed: boolean,
): string {
  if (field === "owner") {
    return refreshed
      ? "選んだ社員は選べなくなりました。選び直してください"
      : "新しいオーナーを選んでください";
  }
  return refreshed
    ? "元部署の後任を選び直してください"
    : "元部署の後任を選んでください";
}

function ownerName(department: ConfirmedOwnerChange["department"]): string {
  return department.ownerDisplayName === null
    ? "なし"
    : `${department.ownerDisplayName} さん`;
}

function OwnerConfirmation({
  confirmed,
  headingRef,
}: {
  confirmed: ConfirmedOwnerChange;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const { department, owner, successor } = confirmed;
  return (
    <section className="mb-4 space-y-2 break-all">
      <h3 ref={headingRef} tabIndex={-1} className="text-lg font-bold">
        内容の確認
      </h3>
      <dl className="space-y-1">
        <div>
          <dt className="inline font-bold">対象部署：</dt>
          <dd className="inline">{department.name}</dd>
        </div>
        <div>
          <dt className="inline font-bold">現在のオーナー：</dt>
          <dd className="inline">{ownerName(department)}</dd>
        </div>
        <div>
          <dt className="inline font-bold">新しいオーナー：</dt>
          <dd className="inline">{`${owner.displayName}（${owner.loginId}）`}</dd>
        </div>
        {successor !== null && (
          <div>
            <dt className="inline font-bold">元部署の後任：</dt>
            <dd className="inline">{`${successor.displayName}（${successor.loginId}）`}</dd>
          </div>
        )}
      </dl>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {describeOwnerChange(confirmed).map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </section>
  );
}

export function OwnerChangeDialog({
  department,
  userId,
  onForbidden,
  signal,
  reloadTarget,
  onClose,
  onDone,
  onGone,
}: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const ownerRef = useRef<HTMLSelectElement>(null);
  const successorRef = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null);
  const { changeOwner } = useDepartmentMutations();
  const candidates = useQuery({
    queryKey: departmentKeys.ownerCandidates(userId),
    queryFn: ({ signal }) =>
      reportForbiddenRead(fetchOwnerCandidates(signal), onForbidden),
    retry: false,
  });
  const [phase, setPhase] = useState<Phase>("select");
  const [confirmed, setConfirmed] = useState<ConfirmedOwnerChange | null>(null);
  const [ownerUserId, setOwnerUserId] = useState("");
  const [successorUserId, setSuccessorUserId] = useState("");
  const [selectionError, setSelectionError] = useState<SelectionError>();
  const [serverError, setServerError] = useState<string>();
  const [refreshReason, setRefreshReason] = useState<RefreshReason>();
  const busy = phase === "refreshing" || changeOwner.isPending;
  const forbidden = isDepartmentAccessDenied(candidates.error);

  useLayoutEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  useEffect(() => {
    if (phase === "confirm") headingRef.current?.focus();
    if (phase !== "select" || selectionError === undefined) return;
    const field = selectionError.field === "owner" ? ownerRef : successorRef;
    (field.current ?? ownerRef.current)?.focus();
  }, [phase, confirmed, selectionError]);

  function buildConfirmation(
    input: Parameters<typeof reviewOwnerChange>[0],
    reason?: RefreshReason,
  ) {
    const result = reviewOwnerChange(input);
    if (input.department === null || result.status === "target_gone") {
      onGone();
      return;
    }
    const rejected =
      reason?.kind === "validation" ? reason.selectionError : undefined;
    if (result.status !== "ok" || rejected !== undefined) {
      const field =
        result.status === "owner_unavailable"
          ? "owner"
          : (rejected?.field ?? "successor");
      const message =
        rejected?.field === field
          ? rejected.message
          : selectionPrompt(field, reason !== undefined);
      setConfirmed(null);
      setPhase("select");
      setRefreshReason(undefined);
      if (field === "owner") setOwnerUserId("");
      setSuccessorUserId("");
      setSelectionError({ field, message });
      return;
    }

    const {
      id,
      name,
      version,
      ownerDisplayName,
      dedicatedChannelId,
      announcementChannelId,
    } = input.department;
    if (result.successor === null) setSuccessorUserId("");
    setSelectionError(undefined);
    setServerError(undefined);
    setRefreshReason(reason);
    setConfirmed({
      department: {
        id,
        name,
        version,
        ownerDisplayName,
        dedicatedChannelId,
        announcementChannelId,
      },
      owner: result.owner,
      successor: result.successor,
    });
    setPhase("confirm");
  }

  async function refreshConfirmation(
    selection: ConfirmedOwnerChange,
    reason: RefreshReason,
  ) {
    setRefreshReason(reason);
    setPhase("refreshing");
    const refreshed = await Promise.all([
      reloadTarget(),
      candidates.refetch({ throwOnError: true }),
    ]).catch((error: unknown) => {
      if (isDepartmentAccessDenied(error)) onForbidden();
      else setPhase("refreshFailed");
      return null;
    });
    if (refreshed === null) return;
    const [target, candidatesResult] = refreshed;
    if (candidatesResult.data === undefined) {
      setPhase("refreshFailed");
      return;
    }
    buildConfirmation(
      {
        department: target,
        candidates: candidatesResult.data,
        ownerUserId: selection.owner.id,
        successorUserId: selection.successor?.id ?? "",
      },
      reason,
    );
  }

  async function submit() {
    if (phase !== "confirm" || confirmed === null || busy) return;
    const { department: target, owner, successor } = confirmed;
    setRefreshReason(undefined);
    setServerError(undefined);
    const operation = linkAbort(signal);
    pending.current = operation;
    try {
      await changeOwner.mutateAsync({
        department: { id: target.id, version: target.version },
        assignment: {
          ownerUserId: owner.id,
          ...(successor === null
            ? {}
            : { previousDepartmentSuccessorUserId: successor.id }),
        },
        expected: {
          ownerDepartmentId: owner.departmentId,
          ownerIsGlobalAdmin: owner.isGlobalAdmin,
        },
        signal: operation.signal,
      });
    } catch (error) {
      if (operation.signal.aborted) return;
      if (isDepartmentAccessDenied(error)) {
        onForbidden();
        return;
      }
      const message = describeWriteError(error);
      if (message === null) throw error;
      const reason = refreshReasonFor(error, message);
      if (reason !== undefined) {
        await refreshConfirmation(confirmed, reason);
      } else {
        setServerError(message);
      }
      return;
    } finally {
      pending.current = null;
    }
    if (!operation.signal.aborted) onDone();
  }

  function renderSelection() {
    const selectable = (candidates.data ?? []).filter(
      (candidate) => candidate.id !== department?.ownerUserId,
    );
    const owner = selectable.find((candidate) => candidate.id === ownerUserId);
    return (
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          buildConfirmation({
            department,
            candidates: candidates.data ?? [],
            ownerUserId,
            successorUserId,
          });
        }}
      >
        {department !== null && (
          <p className="mb-4 break-all">{`対象：${department.name}（現在のオーナー：${ownerName(department)}）`}</p>
        )}
        {candidates.isError && (
          <Alert tone="error" role="alert">
            オーナーの候補を取得できませんでした。閉じて、もう一度お試しください。
          </Alert>
        )}
        <OwnerSelectFields
          ownerLabel="新しいオーナー"
          candidates={selectable}
          candidatesReady={candidates.isSuccess && !candidates.isFetching}
          ownerUserId={ownerUserId}
          successorUserId={successorUserId}
          ownerError={
            selectionError?.field === "owner"
              ? selectionError.message
              : undefined
          }
          successorError={
            selectionError?.field === "successor"
              ? selectionError.message
              : undefined
          }
          ownerRef={ownerRef}
          successorRef={successorRef}
          onOwnerChange={setOwnerUserId}
          onSuccessorChange={setSuccessorUserId}
        />
        {selectionError?.field === "successor" && !needsSuccessor(owner) && (
          <Alert tone="error" role="alert">
            {selectionError.message}
          </Alert>
        )}
        <div className="flex flex-col gap-2 md:flex-row">
          <Button type="submit">内容を確認</Button>
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
        </div>
      </form>
    );
  }

  function renderRefreshFailure() {
    if (confirmed === null || refreshReason === undefined) return null;
    return (
      <>
        <Alert tone="error" role="alert">
          最新の内容を読み込めませんでした
        </Alert>
        <div className="flex flex-col gap-2 md:flex-row">
          <Button
            onClick={() => void refreshConfirmation(confirmed, refreshReason)}
          >
            もう一度読み込む
          </Button>
          <Button variant="secondary" onClick={onClose}>
            キャンセル
          </Button>
        </div>
      </>
    );
  }

  if (forbidden) return null;
  return (
    <dialog
      ref={dialogRef}
      aria-label="オーナーの変更"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">オーナーの変更</h2>
      {phase === "select" && renderSelection()}
      {(phase === "confirm" || phase === "refreshing") &&
        confirmed !== null && (
          <>
            <OwnerConfirmation confirmed={confirmed} headingRef={headingRef} />
            {phase === "refreshing" && (
              <p role="status">最新の内容を読み込んでいます</p>
            )}
            {phase === "confirm" && refreshReason?.kind === "conflict" && (
              <Alert tone="error" role="alert">
                <p>{refreshReason.message}</p>
                <p>
                  内容が変わりました。確かめてから、もう一度「変更する」を押してください
                </p>
              </Alert>
            )}
            {serverError !== undefined && (
              <Alert tone="error" role="alert">
                {serverError}
              </Alert>
            )}
            <div className="flex flex-col gap-2 md:flex-row">
              <Button onClick={() => void submit()} disabled={busy}>
                {changeOwner.isPending ? "変更中" : "変更する"}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => setPhase("select")}
              >
                戻る
              </Button>
              <Button variant="secondary" disabled={busy} onClick={onClose}>
                キャンセル
              </Button>
            </div>
          </>
        )}
      {phase === "refreshFailed" && renderRefreshFailure()}
    </dialog>
  );
}
