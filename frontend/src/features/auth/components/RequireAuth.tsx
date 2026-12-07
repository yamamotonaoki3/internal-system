// ログイン済みのときだけ中身を出す。未ログイン（401）なら /login へ移り、
// 初回パスワードの変更が必要な利用者には案内だけを出す。
// 確認中・確認できない・変更待ちの画面は、共通レイアウト（AppShell）の外なので、自分で画面の枠（main と h1）を持つ。
import { Fragment, useSyncExternalStore, type ReactNode } from "react";
import { Navigate } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { PageLayout } from "../../../components/PageLayout";
import { useSession } from "../hooks/useSession";
import { useSignedInUserId } from "../hooks/useSignedInUserId";
import { authLoginState } from "../login-transition";
import {
  isSessionTrusted,
  sessionGateOf,
  subscribeSessionTrust,
} from "../session-trust";
import { PasswordChangePending } from "./PasswordChangePending";
import { SessionCheckFailureNotice } from "./SessionCheckFailureNotice";

const SESSION_CHECK_TITLE = "ログイン状態の確認";

export function RequireAuth({ children }: { children: ReactNode }) {
  const session = useSession();
  // useSession の通知は遅れて届くため、同期で読む ID で作り直しと一致の確認をする
  const signedInUserId = useSignedInUserId();
  const trusted = useSyncExternalStore(subscribeSessionTrust, isSessionTrusted);
  const gate = sessionGateOf({
    isError: session.isError,
    error: session.error,
    data: session.data,
    trusted,
  });

  if (gate.kind === "checking") return <SessionChecking />;
  if (gate.kind === "unauthenticated")
    return <Navigate to="/login" replace state={authLoginState} />;

  if (gate.kind === "unconfirmed") {
    return (
      <PageLayout title={SESSION_CHECK_TITLE} width="narrow">
        <Alert tone="error" role="alert">
          <p className="mb-3">ログイン状態を確認できませんでした。</p>
          <Button variant="secondary" onClick={() => void session.refetch()}>
            再試行
          </Button>
        </Alert>
      </PageLayout>
    );
  }

  // 利用者の切り替えの直後、遅れた通知が届くまでは、前の利用者の表示を出さない
  if (signedInUserId === undefined || signedInUserId !== gate.session.user.id)
    return <SessionChecking />;

  // 利用者が替わったら、成功の後の画面全体（入力中の状態を含む）を作り直す
  return (
    <Fragment key={signedInUserId}>
      {gate.session.mustChangePassword ? (
        <PageLayout title="パスワードの変更が必要です" width="narrow">
          <SessionCheckFailureNotice />
          <PasswordChangePending />
        </PageLayout>
      ) : (
        children
      )}
    </Fragment>
  );
}

function SessionChecking() {
  return (
    <PageLayout title={SESSION_CHECK_TITLE} width="narrow">
      <p role="status" className="mb-3 text-text-muted">
        確認中です
      </p>
    </PageLayout>
  );
}
