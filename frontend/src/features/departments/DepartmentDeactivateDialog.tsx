import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { isConflictError } from "../../services/api-client";
import { authKeys } from "../auth";
import {
  fetchDeactivationStatus,
  type DeactivationStatus,
} from "./department-api";
import { linkAbort, reportForbiddenRead } from "../management-access";
import { departmentKeys } from "./query-keys";
import { ReassignSection } from "./ReassignSection";
import { useDepartmentMutations } from "./useDepartmentMutations";
import { isApiError, NotSentError } from "./write-errors";

type Props = {
  id: string;
  userId: string;
  onClose: () => void;
  onDone: () => void;
  onGone: () => void;
  onForbidden: () => void;
  signal?: AbortSignal;
};

function Conditions({ status }: { status: DeactivationStatus }) {
  return (
    <>
      <p className="mb-2 font-bold">{status.name}</p>
      <ul className="mb-4 space-y-1">
        <li>所属している社員：{status.memberCount}人</li>
        <li>
          オーナー：
          {status.ownerHandedOver ? "引き継ぎ済み" : "引き継ぎが必要です"}
        </li>
        <li>
          付け替えが必要な案件・申請：{status.caseCount + status.requestCount}件
        </li>
      </ul>
      {!status.isActive && <p>この部署は無効です。</p>}
    </>
  );
}

export function DepartmentDeactivateDialog({
  id,
  userId,
  onClose,
  onDone,
  onGone,
  onForbidden,
  signal,
}: Props) {
  const queryClient = useQueryClient();
  const { deactivate } = useDepartmentMutations();
  const writing =
    useIsMutating({ mutationKey: departmentKeys.write(userId) }) > 0;
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  const [error, setError] = useState<string>();
  const [reassigned, setReassigned] = useState<string>();
  const status = useQuery({
    queryKey: departmentKeys.deactivation(id, userId),
    queryFn: ({ signal }) =>
      reportForbiddenRead(fetchDeactivationStatus(id, signal), onForbidden),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const readError = isApiError(status.error) ? status.error : undefined;
  const forbidden = readError?.code === "FORBIDDEN";
  const missing = readError?.status === 404;

  useLayoutEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      active.current?.abort();
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (forbidden) {
      active.current?.abort();
      onForbidden();
    } else if (missing) {
      active.current?.abort();
      onGone();
    }
  }, [forbidden, missing, onForbidden, onGone]);

  const statusReady = !status.isError && !status.isFetching;
  const ready = statusReady && status.data?.canDeactivate === true;

  async function handleWriteFailure(
    cause: unknown,
    operation: AbortController,
  ) {
    if (operation.signal.aborted || cause instanceof NotSentError) return;
    const failure = isApiError(cause) ? cause : undefined;
    if (failure?.code === "FORBIDDEN") {
      operation.abort();
      onForbidden();
    } else if (failure?.status === 404) {
      onGone();
    } else if (failure?.code === "REAUTH_REQUIRED") {
      setError("再認証の有効期間が切れました。もう一度操作してください。");
      await queryClient.invalidateQueries({ queryKey: authKeys.session });
    } else if (failure && isConflictError(failure)) {
      setError(failure.message);
      await status.refetch();
    } else {
      setError("送れませんでした。もう一度お試しください");
    }
  }

  async function submit() {
    if (!ready || status.data === undefined || active.current !== null) return;
    const operation = linkAbort(signal);
    active.current = operation;
    setError(undefined);
    try {
      await deactivate.mutateAsync({
        id,
        version: status.data.version,
        signal: operation.signal,
      });
      if (!operation.signal.aborted) onDone();
    } catch (cause) {
      await handleWriteFailure(cause, operation);
    } finally {
      active.current = null;
    }
  }

  if (forbidden || missing) return null;
  return (
    <dialog
      ref={dialog}
      aria-label="部署の無効化"
      className="m-auto w-full max-w-lg rounded-lg bg-surface p-6 text-text backdrop:bg-backdrop"
      onCancel={(event) => {
        event.preventDefault();
        if (!writing) onClose();
      }}
    >
      <h2 className="mb-4 text-lg font-bold">部署の無効化</h2>
      {status.isPending && <p role="status">条件を確かめています</p>}
      {status.isError && (
        <div className="space-y-2">
          <Alert tone="error" role="alert">
            無効化の条件を読み込めませんでした
          </Alert>
          <Button
            variant="secondary"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            もう一度読み込む
          </Button>
        </div>
      )}
      {status.data !== undefined && <Conditions status={status.data} />}
      <ReassignSection
        status={status.data}
        statusReady={statusReady}
        userId={userId}
        refreshStatus={status.refetch}
        onGone={onGone}
        onForbidden={onForbidden}
        signal={signal}
        onDone={({ caseCount, requestCount }) =>
          setReassigned(
            `担当部署を付け替えました（案件 ${caseCount} 件・申請 ${requestCount} 件）`,
          )
        }
      />
      {reassigned && <p role="status">{reassigned}</p>}
      <p className="my-4">
        無効にすると、この部署のチャンネル（専用・お知らせ・申請で作ったもの）はすべて読み取り専用になります。お知らせの未処理の依頼と審査中の緊急削除の申請は無効になります。無効にした部署を元に戻す操作はありません。
      </p>
      {error && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={writing} onClick={onClose}>
          キャンセル
        </Button>
        <Button
          variant="danger"
          disabled={!ready || writing}
          onClick={() => void submit()}
        >
          無効にする
        </Button>
      </div>
    </dialog>
  );
}
