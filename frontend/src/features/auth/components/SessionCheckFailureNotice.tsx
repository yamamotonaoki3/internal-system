import type { ReactNode } from "react";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useSession } from "../hooks/useSession";
import { isTransientSessionFailure } from "../session-trust";

const FAILURE_TEXT =
  "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。";

export function SessionCheckFailureNotice(): ReactNode {
  const session = useSession();
  if (
    !session.isError ||
    session.data === undefined ||
    !isTransientSessionFailure(session.error)
  )
    return null;
  return (
    <div role="status">
      <Alert tone="warning">
        <div className="flex items-start justify-between gap-2">
          <p>{FAILURE_TEXT}</p>
          <Button
            variant="secondary"
            disabled={session.isFetching}
            onClick={() => void session.refetch()}
          >
            確認し直す
          </Button>
        </div>
      </Alert>
    </div>
  );
}
