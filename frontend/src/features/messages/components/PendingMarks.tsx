import { useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { Button } from "../../../components/Button";
import type { RoomMessage } from "../api/message-api";
import type {
  ChangeRequestDetailStore,
  ChangeRequestSurface,
} from "../hooks/change-request-detail-store";
import {
  ChangeRequestSurfaceContext,
  useRoomChangeRequestContext,
} from "../hooks/useRoomChangeRequests";
import {
  EMERGENCY_DELETION_MARK,
  type MarkKind,
} from "../../../../../shared/announcement-rules";
import type { AnnouncementActionTarget } from "../hooks/useAnnouncementModeration";
import { ChangeRequestDetails } from "./ChangeRequestDetails";
import { EmergencyDeletionRequestDetails } from "./EmergencyDeletionRequestDetails";

const labels = {
  edit: "編集が依頼されています",
  delete: "削除が依頼されています",
};

function Marks({
  store,
  surface,
  message,
  kinds,
  target,
}: {
  store: ChangeRequestDetailStore;
  surface: ChangeRequestSurface;
  message: Pick<RoomMessage, "id" | "deleted">;
  kinds: readonly MarkKind[];
  target?: AnnouncementActionTarget;
}) {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { id, deleted } = message;
  useLayoutEffect(() => {
    if (deleted) store.confirmDeleted(id);
  }, [deleted, id, store]);
  const changes = kinds.filter((kind) => kind !== EMERGENCY_DELETION_MARK);
  const text = changes.map((kind) => labels[kind]).join("、");
  const emergency =
    kinds.includes(EMERGENCY_DELETION_MARK) && target !== undefined;
  const emergencyText = "緊急削除が申請中です";
  const readableText = [text, emergency ? emergencyText : ""]
    .filter(Boolean)
    .join("、");
  if (deleted || !store.canOpen(id))
    return <p className="text-sm">{readableText}</p>;
  const open = store.current(surface, id);
  const emergencyOpen = store.current(surface, id, "emergency");
  return (
    <div className="mb-2">
      {changes.length > 0 && (
        <Button
          variant="ghost"
          aria-expanded={open !== undefined}
          onClick={() => {
            if (open === undefined) store.open(surface, id, changes);
            else store.close(open.id);
          }}
        >
          {text}
        </Button>
      )}
      {open !== undefined && (
        <ChangeRequestDetails key={open.id} store={store} open={open} />
      )}
      {emergency && (
        <Button
          variant="ghost"
          aria-expanded={emergencyOpen !== undefined}
          onClick={() => {
            if (emergencyOpen === undefined) store.openEmergency(surface, id);
            else store.close(emergencyOpen.id);
          }}
        >
          {emergencyText}
        </Button>
      )}
      {emergency && emergencyOpen !== undefined && (
        <EmergencyDeletionRequestDetails
          key={emergencyOpen.id}
          store={store}
          open={emergencyOpen}
          target={target}
        />
      )}
    </div>
  );
}

export function PendingMarks({
  message,
  target,
}: {
  message: Pick<RoomMessage, "id" | "deleted">;
  target?: AnnouncementActionTarget;
}) {
  const room = useRoomChangeRequestContext();
  const surface = useContext(ChangeRequestSurfaceContext);
  if (room === null) return null;
  const kinds = room.kindsOf(message.id);
  if (kinds.length === 0) return null;
  return (
    <Marks
      store={room.store}
      surface={surface}
      message={message}
      kinds={kinds}
      target={target}
    />
  );
}
