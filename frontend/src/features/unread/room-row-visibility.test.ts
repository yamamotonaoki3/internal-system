import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { roomSummary } from "../../test/unread-handlers";
import { removeHiddenRoom } from "./forget-unread-room";
import {
  hideRoomRows,
  nextRoomRowsFetchSeq,
  roomRowsVisibility,
  visibleRoomRows,
} from "./room-row-visibility";

const r = roomSummary(1);
const s = roomSummary(2);
const rooms = [r, s];

describe("#240 AC-1-d 資格を失った部屋の取得番号", () => {
  it("#240 AC-1-d T-37h: 取得番号はクライアント別に増え、再登録はその時点の番号になる", () => {
    const a = new QueryClient();
    const b = new QueryClient();
    expect(nextRoomRowsFetchSeq(a)).toBe(1);
    expect(hideRoomRows(a, r.roomId)).toBe(1);
    expect(nextRoomRowsFetchSeq(a)).toBe(2);
    expect(hideRoomRows(a, r.roomId)).toBe(2);
    expect(hideRoomRows(b, r.roomId)).toBe(0);
    expect(nextRoomRowsFetchSeq(b)).toBe(1);
    expect(nextRoomRowsFetchSeq(a)).toBe(3);
  });

  it("#240 AC-1-d T-37h: 登録を購読中だけ知らせ、通知時に版が変わっている", () => {
    const client = new QueryClient();
    const visibility = roomRowsVisibility(client);
    const beforeHide = visibility.getVersion();
    const versions: number[] = [];
    const unsubscribe = visibility.subscribe(() => {
      versions.push(visibility.getVersion());
    });

    hideRoomRows(client, r.roomId);

    expect(visibility.getVersion()).not.toBe(beforeHide);
    expect(versions).toEqual([visibility.getVersion()]);

    unsubscribe();
    hideRoomRows(client, s.roomId);

    expect(versions).toHaveLength(1);
  });

  it("#240 AC-1-d T-37i: 登録と同じか古い取得だけを除き、登録が空なら元の配列を使う", () => {
    const hidden = new Map([[r.roomId, 3]]);
    expect(visibleRoomRows(rooms, 2, hidden)).toEqual([s]);
    expect(visibleRoomRows(rooms, 3, hidden)).toEqual([s]);
    expect(visibleRoomRows(rooms, 4, hidden)).toEqual(rooms);
    expect(visibleRoomRows(rooms, 1, new Map())).toBe(rooms);
  });

  it("#240 AC-1-d T-37j: 古い取得で対象の部屋があるときだけ書き換え、番号を保つ", () => {
    const remove = removeHiddenRoom(r.roomId, 3);
    expect(remove(undefined)).toBeUndefined();
    expect(remove({ rooms, fetchSeq: 4 })).toBeUndefined();
    expect(remove({ rooms: [s], fetchSeq: 2 })).toBeUndefined();
    expect(remove({ rooms, fetchSeq: 2 })).toEqual({ rooms: [s], fetchSeq: 2 });
    expect(remove({ rooms, fetchSeq: 3 })).toEqual({ rooms: [s], fetchSeq: 3 });
  });
});
