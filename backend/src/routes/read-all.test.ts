import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import {
  DEPT_NOW,
  insertChannel,
  insertMember,
} from "../../test/department-fixtures";
import { cleanupDmScenario, insertDm } from "../../test/dm-fixtures";
import {
  insertMessagesAt,
  readPositionOf,
  readPositionRows,
  ulidAtMs,
} from "../../test/read-position-fixtures";
import { insertDepartment, TEST_TAG } from "../../test/role-fixtures";
import { app } from "../index";

const PATH = "/api/me/read-all";
const AT = Date.parse(DEPT_NOW) + 60_000;
const pair = { roomId: ulidAtMs(AT), lastReadMessageId: ulidAtMs(AT + 1) };

let department: string;
let a: Awaited<ReturnType<typeof insertReadyUser>>;
let b: Awaited<ReturnType<typeof insertReadyUser>>;
let c: Awaited<ReturnType<typeof insertReadyUser>>;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  department = await insertDepartment("240一括既読API");
  a = await insertReadyUser("testuser_240_api_a", department);
  b = await insertReadyUser("testuser_240_api_b", department);
  c = await insertReadyUser("testuser_240_api_c", department);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupDmScenario();
});

const send = (body: unknown, token: string | null = a.token, origin?: string) =>
  apiRequest("POST", PATH, {
    body,
    token,
    ...(origin === undefined ? {} : { origin }),
  });

async function position(roomId: string) {
  const [lastReadMessageId] = await insertMessagesAt(roomId, b.userId, AT, 1);
  if (lastReadMessageId === undefined)
    throw new Error("テスト用の投稿がありません");
  return { roomId, lastReadMessageId };
}

describe("#240 AC-2-b/c 一括既読 API", () => {
  it("#240 AC-2-c T-19/24: 204・本文なし・no-store。本人の位置だけ進め、監査ログは増やさない", async () => {
    const roomId = await insertDm(a.userId, b.userId);
    const item = await position(roomId);
    const auditCount = () =>
      env.DB.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_id = ?")
        .bind(a.userId)
        .first();
    const before = await auditCount();
    const response = await send({ rooms: [item] });
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await readPositionOf(a.userId, roomId)).toBe(item.lastReadMessageId);
    expect(await readPositionOf(b.userId, roomId)).toBeNull();
    expect(await auditCount()).toEqual(before);
  });

  it("#240 AC-2-c T-19: 未認証は 401、送信元が許可外または未指定なら 403", async () => {
    const body = { rooms: [pair] };
    const guest = await send(body, null);
    expect(guest.status).toBe(401);
    expect(await guest.json()).toMatchObject({ code: "UNAUTHENTICATED" });

    const forbidden = await send(body, a.token, "https://origin.invalid");
    const missing = await app.request(
      PATH,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      env,
    );
    for (const response of [forbidden, missing]) {
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
  });

  it.each([
    ["空", { rooms: [] }],
    [
      "2001 件",
      {
        rooms: Array.from({ length: 2001 }, (_, i) => ({
          ...pair,
          roomId: ulidAtMs(AT + i),
        })),
      },
    ],
    [
      "部屋の重複",
      { rooms: [pair, { ...pair, lastReadMessageId: ulidAtMs(AT + 2) }] },
    ],
    ["部屋 ID", { rooms: [{ ...pair, roomId: "bad" }] }],
    ["投稿 ID", { rooms: [{ ...pair, lastReadMessageId: "bad" }] }],
    ["直下の余分な項目", { rooms: [pair], userId: "other" }],
    ["組の余分な項目", { rooms: [{ ...pair, userId: "other" }] }],
    ["本文なし", undefined],
  ])("#240 AC-2-c T-20: 不正な本文は 422（%s）", async (_label, body) => {
    const response = await send(body);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("#240 AC-2-c T-20: 2000 件ちょうどは受け付ける", async () => {
    const rooms = Array.from({ length: 2000 }, (_, i) => ({
      ...pair,
      roomId: ulidAtMs(AT + i),
    }));
    expect((await send({ rooms })).status).toBe(204);
  });

  it("#240 AC-2-b T-21: 見えない組だけでも 204 で、既読位置は作らない", async () => {
    const publicRoom = await insertChannel({
      name: `${TEST_TAG}240未参加`,
      purpose: "normal",
      departmentId: department,
    });
    await insertMember(publicRoom, b.userId);
    const otherDM = await insertDm(b.userId, c.userId);
    const before = await readPositionRows();
    const rooms = [await position(publicRoom), await position(otherDM), pair];
    expect((await send({ rooms })).status).toBe(204);
    expect(await readPositionRows()).toEqual(before);
  });
});
