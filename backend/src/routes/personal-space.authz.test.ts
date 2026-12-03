import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  FOLDERS,
  ITEMS,
  TAG,
  channel,
  cleanupPersonalSpace,
  itemList,
  makeFolder,
  makeItem,
  seedPeople,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-4: 一般社員・全体管理者・オーナーからも他人のフォルダと登録を読めず変更できない", async () => {
  const { a, b, admin, owner, department } = people;
  const room = await channel("保護対象", department);
  const folder = await makeFolder(a.token, TAG + "本人のフォルダ");
  const item = await makeItem(a.token, "channel", room, folder.id);
  const otherFolder = await makeFolder(b.token, TAG + "他人のフォルダ");
  const otherItem = await makeItem(b.token, "channel", room);
  for (const { token } of [b, admin, owner]) {
    expect(
      await (await apiRequest("GET", FOLDERS, { token })).text(),
    ).not.toContain(folder.id);
    expect(
      await (await apiRequest("GET", itemList(), { token })).text(),
    ).not.toContain(item.itemId);
    for (const [method, path, body] of [
      ["GET", itemList(folder.id), undefined],
      ["PATCH", `${FOLDERS}/${folder.id}`, { name: TAG + "改名" }],
      ["PATCH", `${ITEMS}/${item.itemId}`, { folderId: otherFolder.id }],
      ["DELETE", `${FOLDERS}/${folder.id}`, undefined],
      ["DELETE", `${ITEMS}/${item.itemId}`, undefined],
    ] as const) {
      const response = await apiRequest(method, path, { token, body });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
    }
  }
  const moved = await apiRequest("PATCH", `${ITEMS}/${otherItem.itemId}`, {
    token: b.token,
    body: { folderId: folder.id },
  });
  expect(moved.status).toBe(404);
  expect(
    await (await apiRequest("GET", FOLDERS, { token: a.token })).json(),
  ).toMatchObject({
    items: [{ id: folder.id, name: folder.name, itemCount: 1 }],
  });
  expect(
    await (
      await apiRequest("GET", itemList(folder.id), { token: a.token })
    ).json(),
  ).toMatchObject({ items: [{ itemId: item.itemId, folderId: folder.id }] });
});

it("#420 2-8 AC-4: 8 操作は認証が必要で、書き込み 6 操作は外部 Origin を拒否する", async () => {
  const id = testId("420OWN");
  const operations = [
    ["GET", FOLDERS, undefined],
    ["GET", itemList(), undefined],
    ["POST", FOLDERS, { name: TAG + "認証対象" }],
    ["POST", ITEMS, { targetType: "channel", targetId: id }],
    ["PATCH", `${FOLDERS}/${id}`, { name: TAG + "変更" }],
    ["PATCH", `${ITEMS}/${id}`, { folderId: null }],
    ["DELETE", `${FOLDERS}/${id}`, undefined],
    ["DELETE", `${ITEMS}/${id}`, undefined],
  ] as const;
  for (const [method, path, body] of operations) {
    const unsigned = await apiRequest(method, path, { body });
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get("cache-control")).toBe("no-store");
    if (method !== "GET") {
      const foreign = await apiRequest(method, path, {
        token: people.a.token,
        origin: "https://example.com",
        body,
      });
      expect(foreign.status).toBe(403);
      expect(foreign.headers.get("cache-control")).toBe("no-store");
      expect(await foreign.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
  }
});

it("#420 2-8 AC-4: 利用者と部屋の ID を本文から受け取らず、操作は監査などを増やさない", async () => {
  const { a, b, department } = people;
  const room = await channel("本人だけ", department);
  for (const extra of [{ userId: b.userId }, { accessRoomId: room }]) {
    const response = await apiRequest("POST", ITEMS, {
      token: a.token,
      body: { targetType: "channel", targetId: room, ...extra },
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  }
  const state = () =>
    env.DB.prepare(
      `SELECT
    (SELECT count(*) FROM audit_logs) AS audit,
    (SELECT count(*) FROM notifications) AS notifications,
    (SELECT count(*) FROM read_positions) AS reads,
    (SELECT count(*) FROM channel_members) AS members`,
    ).first();
  const before = await state();
  const folder = await makeFolder(a.token, TAG + "本人の名前");
  const item = await makeItem(a.token, "channel", room, folder.id);
  await apiRequest("GET", itemList(folder.id), { token: a.token });
  await apiRequest("GET", FOLDERS, { token: a.token });
  expect(
    (await apiRequest("DELETE", `${FOLDERS}/${folder.id}`, { token: a.token }))
      .status,
  ).toBe(204);
  expect(
    (await apiRequest("DELETE", `${ITEMS}/${item.itemId}`, { token: a.token }))
      .status,
  ).toBe(204);
  expect(await state()).toEqual(before);
});
