import { Button } from "../../../components/Button";

export function AnnouncementActions({ onDelete }: { onDelete: () => void }) {
  return (
    <Button variant="ghost" onClick={onDelete}>
      削除
    </Button>
  );
}
