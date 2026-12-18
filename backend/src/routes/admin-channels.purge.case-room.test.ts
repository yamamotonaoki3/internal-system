// #151（151-b）B-20：チャンネルの物理削除の受付（EP-2-39）は、案件の部屋（purpose='case'）を受け付けない。
// アーカイブした案件の部屋に、全体管理者が再認証したうえで物理削除を求めても、409 not_purgeable で、削除の記録は作られず、部屋は変わらない。
// 案件の物理削除は別の入口（151-e）。データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  archiveCaseRoom,
  archiveSnapshot,
  channelState,
} from "../../test/case-archive-fixtures";
import {
  cleanupCaseRoomWorld,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { purgeRecord } from "../../test/channel-purge-fixtures";
import { newSessionFor } from "../../test/message-modify-fixtures";

let cw: CaseRoomWorld;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  cw = await setupCaseRoomWorld(1550);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

it("#151 AC-5 B-20: アーカイブした案件の部屋は、チャンネルの物理削除の受付で 409 not_purgeable（記録を作らず、部屋は変わらない）", async () => {
  await archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id);
  const state = await channelState(cw.open.roomId);
  const session = await newSessionFor(cw.w.admin.id, 60_000);
  const before = await archiveSnapshot();
  const res = await apiRequest(
    "POST",
    `/api/admin/channels/${cw.open.roomId}/purge`,
    {
      token: session,
      body: { version: state.version, reason: "[UNIT_TEST]151案件の部屋" },
      bindings: { CHANNEL_PURGE_ENABLED: "true" },
    },
  );
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({
    code: "CONFLICT",
    reason: "not_purgeable",
  });
  expect(await purgeRecord(cw.open.roomId)).toBeNull();
  expect(await archiveSnapshot()).toEqual(before);
});
