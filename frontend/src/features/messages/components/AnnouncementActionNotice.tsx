import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";

const MESSAGES = {
  done: "削除しました",
  checking: "今の状態を確かめています",
  deleted: "この投稿は削除されています",
  present: "この投稿は削除されていません。必要ならもう一度操作してください",
  failed:
    "今の状態を確かめられませんでした。画面を読み込み直して確かめてください",
};

export type AnnouncementNoticeStatus = keyof typeof MESSAGES;

export function AnnouncementActionNotice({
  status,
  message,
  onRetry,
}: {
  status: AnnouncementNoticeStatus;
  message?: string;
  onRetry: () => void;
}) {
  return (
    <div className="mb-4">
      {message && (
        <Alert tone="error" role="alert">
          {message}
        </Alert>
      )}
      {status === "failed" ? (
        <Alert tone="error" role="alert">
          <p>{MESSAGES.failed}</p>
          <Button variant="secondary" onClick={onRetry}>
            もう一度確かめる
          </Button>
        </Alert>
      ) : (
        <Alert tone="info" role="status">
          {MESSAGES[status]}
        </Alert>
      )}
    </div>
  );
}
