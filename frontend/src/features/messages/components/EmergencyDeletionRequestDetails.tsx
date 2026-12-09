import { useState } from "react";
import { Link } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { describeError } from "../describe-error";
import { formatMessageTime } from "../format-time";
import type {
  ChangeRequestDetailStore,
  DetailOpen,
} from "../hooks/change-request-detail-store";
import {
  useAnnouncementModeration,
  type AnnouncementActionTarget,
} from "../hooks/useAnnouncementModeration";
import { useCancelEmergencyDeletionRequest } from "../hooks/useCancelEmergencyDeletionRequest";
import { useEmergencyDeletionRequestDetail } from "../hooks/useEmergencyDeletionRequestDetail";

export function EmergencyDeletionRequestDetails({
  store,
  open,
  target,
}: {
  store: ChangeRequestDetailStore;
  open: DetailOpen;
  target: AnnouncementActionTarget;
}) {
  const { visible, query } = useEmergencyDeletionRequestDetail(store, open);
  const moderation = useAnnouncementModeration();
  const cancel = useCancelEmergencyDeletionRequest();
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);

  if (!visible) return null;
  if (query.isFetching || query.isPending)
    return <p role="status">読み込み中です</p>;
  if (query.isError)
    return (
      <Alert tone="error" role="alert">
        <p>{describeError(query.error)}</p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          もう一度読み込む
        </Button>
      </Alert>
    );
  const request = query.data;
  if (request === null)
    return (
      <p>
        申請中の緊急削除はないか、内容を確かめられるのは申請した本人と全体管理者だけです
      </p>
    );
  const own = request.requestedBy.id === moderation?.selfId;

  return (
    <div className="mb-2 text-sm">
      <p className="whitespace-pre-wrap">{request.reason}</p>
      <p>
        {request.requestedBy.displayName}{" "}
        <time dateTime={request.createdAt}>
          {formatMessageTime(request.createdAt)}
        </time>
      </p>
      {own && (
        <p>
          <Link
            className="underline"
            to="/emergency-deletion-requests?view=mine"
          >
            自分の申請の一覧
          </Link>
        </p>
      )}
      {own &&
        (confirming ? (
          <>
            <p>この申請を取り消しますか？</p>
            <Button
              disabled={sending}
              onClick={() => {
                if (!store.isVisible(open.id)) return;
                setSending(true);
                void cancel(target, request.id, { store, openId: open.id });
              }}
            >
              取り消す
            </Button>
            <Button
              variant="secondary"
              disabled={sending}
              onClick={() => setConfirming(false)}
            >
              やめる
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={() => setConfirming(true)}>
            申請を取り消す
          </Button>
        ))}
    </div>
  );
}
