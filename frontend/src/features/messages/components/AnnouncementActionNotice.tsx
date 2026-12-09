import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { directDeleteNotice } from "../hooks/announcement-notice-text";

export type AnnouncementNoticeStatus = keyof typeof directDeleteNotice;

export function AnnouncementActionNotice({
  status,
  message,
  onRetry,
  text = directDeleteNotice[status],
}: {
  status: AnnouncementNoticeStatus;
  message?: string;
  onRetry: () => void;
  text?: string;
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
          <p>{text}</p>
          <Button variant="secondary" onClick={onRetry}>
            もう一度確かめる
          </Button>
        </Alert>
      ) : (
        <Alert tone="info" role="status">
          {text}
        </Alert>
      )}
    </div>
  );
}
