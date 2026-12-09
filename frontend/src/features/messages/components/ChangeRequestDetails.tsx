import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { describeError } from "../describe-error";
import { formatMessageTime } from "../format-time";
import type {
  ChangeRequestDetailStore,
  DetailOpen,
} from "../hooks/change-request-detail-store";
import { useChangeRequestDetails } from "../hooks/useChangeRequestDetails";

export function ChangeRequestDetails({
  store,
  open,
}: {
  store: ChangeRequestDetailStore;
  open: DetailOpen;
}) {
  const { visible, query } = useChangeRequestDetails(store, open);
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
  if (query.data.length === 0) return <p>未処理の依頼はありません</p>;
  return (
    <ul className="mb-2 text-sm">
      {query.data.map((request) => (
        <li key={request.id} className="mb-2">
          <p>{request.kind === "edit" ? "編集の依頼" : "削除の依頼"}</p>
          <p className="whitespace-pre-wrap">{request.reason ?? "理由なし"}</p>
          <p>
            {request.requestedBy.displayName}{" "}
            <time dateTime={request.createdAt}>
              {formatMessageTime(request.createdAt)}
            </time>
          </p>
        </li>
      ))}
    </ul>
  );
}
