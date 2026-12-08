// S-22 アカウントの再有効化。所属部署を選び、再認証の後に送る。成功すると一時パスワードを一度だけ表示する。
// 一時パスワードはダイアログだけに置き、閉じるか文書を離れる時点で捨てる（project-rules #199）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { flushSync } from "react-dom";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { SelectField } from "../../components/SelectField";
import { useOneTimeSecret } from "../../hooks/useOneTimeSecret";
import { useSubmissionAttempt } from "../../hooks/useSubmissionAttempt";
import { readPostError } from "../../services/api-client";
import { useReauth } from "../auth";
import { useLeaveGuard } from "../leave-guard";
import {
  fetchDepartmentOptions,
  reactivateAccount,
  type AccountListItem,
  type AccountReactivated,
} from "./account-api";
import {
  describeLifecycleError,
  isDepartmentFieldError,
  NotSentError,
  sendWithReauth,
} from "./lifecycle-errors";
import { accountKeys } from "./query-keys";
import { invalidateAfterLifecycle } from "./useAccountLifecycle";

type Props = {
  account: AccountListItem;
  onClose: () => void;
  /** 一時パスワードの表示を閉じたとき（一覧に完了のメッセージを出す） */
  onDone: () => void;
};

export function ReactivateDialog({ account, onClose, onDone }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reauthWait = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  const departments = useQuery({
    queryKey: accountKeys.departmentOptions,
    queryFn: fetchDepartmentOptions,
    retry: false,
  });
  const [departmentId, setDepartmentId] = useState("");
  const [departmentError, setDepartmentError] = useState<string>();
  const [serverError, setServerError] = useState<string>();
  const { registered, show, clear } = useOneTimeSecret();
  const { submitting, busy, start, documentOf, settle } =
    useSubmissionAttempt();
  useLeaveGuard({
    isDirty: false,
    busy,
    onDiscard: clear,
    focus: () => dialogRef.current?.focus(),
  });

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  useLayoutEffect(() => () => reauthWait.current?.abort(), []);

  function close() {
    if (busy()) return;
    if (registered !== null) {
      clear();
      onDone();
    } else {
      onClose();
    }
  }

  async function handleFailure(error: unknown, id: number) {
    const failure = readPostError(error);
    const noResponse = failure?.status === 0;
    const rejected = error instanceof NotSentError ? error : failure;
    const message = noResponse ? null : describeLifecycleError(rejected);
    const isCurrent = documentOf(id) !== null;
    if (isCurrent) {
      if (message === null) {
        setServerError(
          "再有効化できたか確かめられませんでした。一覧で、この社員の状態を確かめてください",
        );
      } else if (isDepartmentFieldError(rejected)) {
        setDepartmentError(message);
      } else {
        setServerError(message);
      }
      settle(id);
    }
    if (message === null) {
      if (!noResponse || isCurrent) {
        reportError(
          new Error("アカウントの再有効化の結果を処理できませんでした"),
        );
      }
      await invalidateAfterLifecycle(queryClient);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy()) return;
    const id = start();
    setServerError(undefined);
    setDepartmentError(undefined);
    if (departmentId === "") {
      setDepartmentError("所属部署を選んでください");
      settle(id);
      return;
    }
    const waiting = new AbortController();
    reauthWait.current = waiting;
    function stopForPageHide() {
      // 文書が保存される前に再認証を取り消し、復元直後から見送りの案内を表示する。
      flushSync(() => {
        waiting.abort();
        setServerError(
          "画面を離れたため、再有効化は行っていません。もう一度操作してください",
        );
        settle(id);
      });
    }
    function finishWaiting() {
      window.removeEventListener("pagehide", stopForPageHide);
      if (reauthWait.current === waiting) reauthWait.current = null;
    }
    window.addEventListener("pagehide", stopForPageHide, {
      signal: waiting.signal,
    });
    let result: AccountReactivated | null;
    try {
      result = await sendWithReauth(
        (title, operation) => withReauth(title, operation, waiting.signal),
        "アカウントの再有効化",
        async () => {
          finishWaiting();
          if (documentOf(id) !== "active") return null;
          return reactivateAccount(account.id, { departmentId });
        },
      );
    } catch (error) {
      if (!waiting.signal.aborted) await handleFailure(error, id);
      return;
    } finally {
      finishWaiting();
    }

    if (result === null) {
      settle(id);
      return;
    }
    const doc = documentOf(id);
    if (doc !== null) {
      show({
        loginId: account.loginId,
        initialPassword: doc === "active" ? result.initialPassword : null,
      });
      settle(id);
    }
    await invalidateAfterLifecycle(queryClient);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="アカウントの再有効化"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <section>
        <h2 className="mb-4 text-xl font-bold">アカウントの再有効化</h2>
        {registered !== null ? (
          <>
            <dl className="mb-4">
              <dt className="text-xs text-text-muted">社員ID</dt>
              <dd className="mb-3">
                <code className="font-mono break-all">
                  {registered.loginId}
                </code>
              </dd>
              {registered.initialPassword !== null && (
                <>
                  <dt className="text-xs text-text-muted">一時パスワード</dt>
                  <dd className="mb-3">
                    <code className="font-mono break-all">
                      {registered.initialPassword}
                    </code>
                  </dd>
                </>
              )}
            </dl>
            <p className="mb-4">
              {registered.initialPassword === null
                ? "画面を離れたため、一時パスワードは表示しません。本人へ伝えていない場合は、パスワードを再発行してください"
                : "一時パスワードは、ここで一度だけ表示します。別の連絡手段で本人へ伝え、次のログインで変更してもらってください。"}
            </p>
            <Button onClick={close}>閉じる</Button>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)} noValidate>
            <p className="mb-4">
              「{account.displayName}
              」を再有効化します。ロールと個別のチャンネルの参加は戻りません。
            </p>
            {departments.isError && (
              <Alert tone="error" role="alert">
                所属部署の候補を取得できませんでした。閉じて、もう一度お試しください。
              </Alert>
            )}
            <SelectField
              label="所属部署"
              value={departmentId}
              error={departmentError}
              onChange={(event) => setDepartmentId(event.target.value)}
            >
              <option value="">選んでください</option>
              {(departments.data ?? []).map((department) => (
                <option key={department.id} value={department.id}>
                  {department.name}
                </option>
              ))}
            </SelectField>
            {serverError && (
              <Alert tone="error" role="alert">
                {serverError}
              </Alert>
            )}
            {submitting && (
              <p role="status" className="mb-3 text-text-muted">
                再有効化しています。完了するまで、この画面から移動できません
              </p>
            )}
            <div className="flex gap-2">
              <Button type="submit" disabled={submitting}>
                再有効化する
              </Button>
              <Button variant="secondary" disabled={submitting} onClick={close}>
                キャンセル
              </Button>
            </div>
          </form>
        )}
      </section>
    </dialog>
  );
}
