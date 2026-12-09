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
import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";
import { ChangeRequestDetails } from "./ChangeRequestDetails";

const labels = {
  edit: "編集が依頼されています",
  delete: "削除が依頼されています",
};

function Marks({
  store,
  surface,
  message,
  kinds,
}: {
  store: ChangeRequestDetailStore;
  surface: ChangeRequestSurface;
  message: Pick<RoomMessage, "id" | "deleted">;
  kinds: readonly ChangeRequestKind[];
}) {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { id, deleted } = message;
  useLayoutEffect(() => {
    if (deleted) store.confirmDeleted(id);
  }, [deleted, id, store]);
  const text = kinds.map((kind) => labels[kind]).join("、");
  if (deleted || !store.canOpen(id)) return <p className="text-sm">{text}</p>;
  const open = store.current(surface, id);
  return (
    <div className="mb-2">
      <Button
        variant="ghost"
        aria-expanded={open !== undefined}
        onClick={() => {
          if (open === undefined) store.open(surface, id, kinds);
          else store.close(open.id);
        }}
      >
        {text}
      </Button>
      {open !== undefined && (
        <ChangeRequestDetails key={open.id} store={store} open={open} />
      )}
    </div>
  );
}

export function PendingMarks({
  message,
}: {
  message: Pick<RoomMessage, "id" | "deleted">;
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
    />
  );
}
