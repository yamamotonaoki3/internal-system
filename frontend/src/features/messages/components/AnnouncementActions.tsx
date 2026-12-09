import { Button } from "../../../components/Button";
import type {
  AnnouncementActionTarget,
  AnnouncementModeration,
} from "../hooks/useAnnouncementModeration";

export function AnnouncementActions({
  moderation,
  target,
}: {
  moderation: AnnouncementModeration;
  target: AnnouncementActionTarget;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {moderation.role === "admin" && (
        <Button variant="ghost" onClick={() => moderation.openDelete(target)}>
          削除
        </Button>
      )}
      <Button
        variant="ghost"
        aria-label={`${target.authorName}さんの投稿の編集を依頼`}
        onClick={() => moderation.openChangeRequest(target, "edit")}
      >
        編集を依頼
      </Button>
      {moderation.role === "owner" && (
        <>
          <Button
            variant="ghost"
            aria-label={`${target.authorName}さんの投稿の削除を依頼`}
            onClick={() => moderation.openChangeRequest(target, "delete")}
          >
            削除を依頼
          </Button>
          <Button
            variant="ghost"
            aria-label={`${target.authorName}さんの投稿の緊急削除を申請`}
            onClick={() => moderation.openEmergencyRequest(target)}
          >
            緊急削除を申請
          </Button>
        </>
      )}
    </div>
  );
}
