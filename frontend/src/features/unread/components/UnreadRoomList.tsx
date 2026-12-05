import { Link } from "react-router";
import type { UnreadRoomSummary } from "../api/unread-api";
import { useUnreadRoomSummaries } from "../hooks/useUnreadRoomSummaries";
import { RoomLinkLabel } from "./RoomLinkLabel";

const TITLE = "未読のチャンネル・DM";
const ROOM_KIND = {
  channel: { mark: "#", label: "チャンネル" },
  direct: { mark: "@", label: "DM" },
  case: { mark: "案件", label: "案件" },
};

function roomPath(room: UnreadRoomSummary): string {
  switch (room.kind) {
    case "channel":
      return `/channels/${room.roomId}`;
    case "direct":
      return `/dms/${room.roomId}`;
    case "case":
      return `/cases/${room.caseId}`;
  }
}

export function UnreadRoomList() {
  const { rooms, isPending, isError } = useUnreadRoomSummaries();
  if (!isError && !isPending && rooms.length === 0) return null;

  return (
    <section className="mb-6" aria-labelledby="unread-room-list-title">
      <h2 id="unread-room-list-title" className="mb-2 text-lg font-bold">
        {TITLE}
      </h2>
      {isError ? (
        <p className="text-sm text-danger">未読の部屋を読み込めませんでした</p>
      ) : isPending ? (
        <p className="text-sm">読み込み中です</p>
      ) : (
        <ul aria-label={TITLE}>
          {rooms.map((room) => (
            <li key={room.roomId} className="border-b border-border">
              <Link
                to={roomPath(room)}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 py-2 hover:bg-bg"
              >
                <span>
                  <span aria-hidden="true" className="mr-2 text-text-muted">
                    {ROOM_KIND[room.kind].mark}
                  </span>
                  <span className="sr-only">{ROOM_KIND[room.kind].label}</span>
                  <RoomLinkLabel name={room.name} count={room.count} />
                </span>
                <time
                  dateTime={room.latestMessageAt}
                  className="text-sm text-text-muted"
                >
                  {new Date(room.latestMessageAt).toLocaleString("ja-JP", {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
