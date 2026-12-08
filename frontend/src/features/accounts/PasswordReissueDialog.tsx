import { useQueryClient } from "@tanstack/react-query";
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
import { useOneTimeSecret } from "../../hooks/useOneTimeSecret";
import { useSubmissionAttempt } from "../../hooks/useSubmissionAttempt";
import { readPostError } from "../../services/api-client";
import { useReauth } from "../auth";
import { useLeaveGuard } from "../leave-guard";
import { InitialPasswordNotice } from "../setup";
import {
  reissueAccountPassword,
  type AccountListItem,
  type AccountPasswordReissued,
} from "./account-api";
import {
  describeLifecycleError,
  NotSentError,
  sendWithReauth,
} from "./lifecycle-errors";
import { accountKeys } from "./query-keys";

type Props = {
  account: AccountListItem;
  onClose: () => void;
  onDone: () => void;
};

const NOT_SENT =
  "画面を離れたため、再発行は行っていません。もう一度操作してください";
const RESULT_UNKNOWN =
  "再発行できたか確かめられませんでした。一覧を読み込み直し、本人へ伝える値が無い場合は、もう一度再発行してください";

export function PasswordReissueDialog({ account, onClose, onDone }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const reauthWait = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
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

  function handleFailure(error: unknown, id: number) {
    const failure = readPostError(error);
    const noResponse = failure?.status === 0;
    const rejected = error instanceof NotSentError ? error : failure;
    const message = noResponse ? null : describeLifecycleError(rejected);
    const isCurrent = documentOf(id) !== null;
    if (isCurrent) {
      if (failure?.status !== 401) setServerError(message ?? RESULT_UNKNOWN);
      settle(id);
    }
    if (message === null && (!noResponse || isCurrent)) {
      reportError(new Error("パスワードの再発行の結果を処理できませんでした"));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy()) return;
    const id = start();
    setServerError(undefined);
    const waiting = new AbortController();
    reauthWait.current = waiting;

    function stopForPageHide() {
      // 再認証の待機を終わらせ、復元直後にも見送りの理由が分かるようにする。
      flushSync(() => {
        waiting.abort();
        setServerError(NOT_SENT);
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
    let result: AccountPasswordReissued | null;
    try {
      result = await sendWithReauth(
        (title, operation) => withReauth(title, operation, waiting.signal),
        "パスワードの再発行",
        async () => {
          finishWaiting();
          if (documentOf(id) !== "active") return null;
          return reissueAccountPassword(account.id);
        },
      );
    } catch (error) {
      if (!waiting.signal.aborted) handleFailure(error, id);
      return;
    } finally {
      finishWaiting();
    }

    const doc = documentOf(id);
    if (doc !== null) {
      if (result === null) {
        setServerError(NOT_SENT);
      } else {
        show({
          loginId: account.loginId,
          initialPassword: doc === "active" ? result.initialPassword : null,
        });
      }
      settle(id);
    }
    if (result !== null)
      await queryClient.invalidateQueries({ queryKey: accountKeys.all });
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="パスワードの再発行"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      {registered !== null ? (
        <InitialPasswordNotice
          heading="パスワードを再発行しました"
          loginId={registered.loginId}
          initialPassword={registered.initialPassword}
          proceedLabel="閉じる"
          onProceed={close}
        />
      ) : (
        <form onSubmit={(event) => void submit(event)}>
          <h2 className="mb-4 text-xl font-bold">パスワードの再発行</h2>
          <dl className="mb-4">
            <dt className="text-xs text-text-muted">社員ID</dt>
            <dd className="mb-3">{account.loginId}</dd>
            <dt className="text-xs text-text-muted">表示名</dt>
            <dd className="mb-3">{account.displayName}</dd>
            <dt className="text-xs text-text-muted">所属部署</dt>
            <dd>{account.department?.name ?? "未所属"}</dd>
          </dl>
          <p className="mb-4">
            再発行すると、この社員のすべてのセッションが無効になり、次のログインでパスワードの変更が必要になります。
          </p>
          {serverError && (
            <Alert tone="error" role="alert">
              {serverError}
            </Alert>
          )}
          {submitting && (
            <p role="status" className="mb-3 text-text-muted">
              再発行しています。完了するまで、この画面から移動できません
            </p>
          )}
          <div className="flex gap-2">
            <Button type="submit" disabled={submitting}>
              再発行する
            </Button>
            <Button variant="secondary" disabled={submitting} onClick={close}>
              キャンセル
            </Button>
          </div>
        </form>
      )}
    </dialog>
  );
}
