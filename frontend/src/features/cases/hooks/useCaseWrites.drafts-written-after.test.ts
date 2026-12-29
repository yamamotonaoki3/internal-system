// #551（151-b）その部屋の持ち主の下書きに、ある時刻より後に書かれたものがあるか（喪失の後の下書きの消去の前の確かめ。C-207・C-251）。
// 期待値は useCaseWrites.ts の caseRoomDraftsWrittenAfter の説明から決める：保存先を開けない（参照を拒まれた）ときは unreadable と答え、
// 「無い」と答えない（一時的な拒否の後に回復すると、後に書かれた下書きを見落としたまま消してしまうため）。例外にもしない。
// 保存先の拒否は、window.localStorage の参照を SecurityError で断る形で作る。データはすべて架空（[UNIT_TEST]。ID は ULID の形）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { caseRoomDraftsWrittenAfter } from "./useCaseWrites";

const USER_ID = "01JTESTMEMBER5510000000A01";
const ROOM_ID = "01JTESTRM55100000000000001";
const OTHER_ROOM_ID = "01JTESTRM55100000000000002";
const SINCE = Date.UTC(2026, 11, 29, 0, 0, 0);

function writeStored(roomId: string, updatedAt: number) {
  window.localStorage.setItem(
    `internal-system:draft:v1:${USER_ID}:room:${roomId}`,
    JSON.stringify({ body: "[UNIT_TEST]551書きかけ", updatedAt }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("#551 喪失の根拠を得た後に書かれた下書きの確かめ", () => {
  it("#551 C-251: 保存先を開けないときは、unreadable と答える（無いと答えず、例外にもしない）", () => {
    writeStored(ROOM_ID, SINCE + 1000);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST]551保存先の拒否", "SecurityError");
    });
    expect(caseRoomDraftsWrittenAfter(USER_ID, ROOM_ID, SINCE)).toBe(
      "unreadable",
    );
  });

  it("#551 対照: 開けるときは、その部屋にその時刻より後の下書きがあれば some、無ければ none（ほかの部屋の下書きは数えない）", () => {
    writeStored(OTHER_ROOM_ID, SINCE + 1000);
    writeStored(ROOM_ID, SINCE - 1000);
    expect(caseRoomDraftsWrittenAfter(USER_ID, ROOM_ID, SINCE)).toBe("none");
    writeStored(ROOM_ID, SINCE + 1000);
    expect(caseRoomDraftsWrittenAfter(USER_ID, ROOM_ID, SINCE)).toBe("some");
  });
});
