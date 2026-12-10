import { useEffect, type ComponentProps, type ReactNode } from "react";
import { Button } from "../../../components/Button";
import type { EmergencyDeletionPageKey } from "../api/query-keys";
import { useEmergencyDeletionPage } from "../hooks/useEmergencyDeletionPage";
import { EmergencyDeletionItem } from "./EmergencyDeletionItem";

function Column({ children }: { children: ReactNode }) {
  return (
    <th scope="col" className="px-3 py-2 font-bold">
      {children}
    </th>
  );
}

export function EmergencyDeletionList({
  pageKey,
  cursor,
  mayReview,
  pending,
  onError,
  onReady,
  onDecide,
  onNavigate,
}: {
  pageKey: EmergencyDeletionPageKey;
  cursor: string | null;
  mayReview: boolean;
  pending: boolean;
  onError: (failure: "forbidden" | "error") => void;
  onReady: () => void;
  onDecide: ComponentProps<typeof EmergencyDeletionItem>["onDecide"];
  onNavigate: (cursor: string | null) => void;
}) {
  const query = useEmergencyDeletionPage(pageKey, cursor, onError);
  const page =
    query.isSuccess && query.fetchStatus === "idle" ? query.data : undefined;
  useEffect(() => {
    if (page !== undefined) onReady();
  }, [onReady, page]);
  if (page === undefined) return <p role="status">読み込み中です</p>;
  if (page.scope === "review" && !mayReview) return null;
  const review = page.scope === "review";
  return (
    <>
      {page.items.length === 0 ? (
        <p>
          {review ? "処理待ちの申請はありません" : "該当する申請はありません"}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="block w-full text-left text-sm md:table">
            <thead className="sr-only md:not-sr-only md:table-header-group">
              <tr>
                <Column>申請日時</Column>
                <Column>チャンネル</Column>
                <Column>投稿者</Column>
                {review && <Column>申請者</Column>}
                <Column>状態</Column>
                <Column>投稿</Column>
                <Column>申請の理由</Column>
                <Column>却下の理由</Column>
                <Column>処理した人と日時</Column>
                {review && <Column>決裁</Column>}
              </tr>
            </thead>
            <tbody className="grid gap-3 md:table-row-group">
              {page.items.map((item) => (
                <EmergencyDeletionItem
                  key={item.id}
                  item={item}
                  review={review}
                  pending={pending}
                  onDecide={onDecide}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(cursor !== null || page.nextCursor !== null) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {cursor !== null && (
            <Button variant="secondary" onClick={() => onNavigate(null)}>
              最初のページ
            </Button>
          )}
          {page.nextCursor !== null && (
            <Button
              variant="secondary"
              onClick={() => onNavigate(page.nextCursor)}
            >
              次のページ
            </Button>
          )}
        </div>
      )}
    </>
  );
}
