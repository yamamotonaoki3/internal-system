import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import { insertMember } from "../../test/department-fixtures";
import { deactivateDepartment } from "../../test/message-modify-fixtures";
import {
  AT,
  FOLDERS,
  ITEMS,
  TAG,
  channel,
  cleanupPersonalSpace,
  itemList,
  makeFolder,
  makeItem,
  register,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#154 AC-1 A-11（C-138(4)）: 部署が無効のチャンネルも参加者は整理スペースに登録できる", async () => {
  const roomId = await channel("154a 読み取り専用", people.department);
  await insertMember(roomId, people.a.userId);
  await deactivateDepartment(people.department);
  const response = await register(people.a.token, "channel", roomId);
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ targetId: roomId });
});

it("#420 2-8 AC-1・AC-3: 5 種類が登録でき、返信と添付には親の ID が含まれる", async () => {
  const t = await seedTargets(people);
  const token = people.a.token;
  for (const [kind, id] of [
    ["channel", t.publicRoom],
    ["message", t.message],
    ["file", t.file],
    ["case", t.project.id],
    ["dm", t.dm],
  ] as const) {
    const response = await register(token, kind, id);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      itemId: expect.any(String),
      targetType: kind,
      targetId: id,
      folderId: null,
      alreadyRegistered: false,
    });
  }
  const response = await apiRequest("GET", itemList(), { token });
  expect(response.status).toBe(200);
  const { items } = (await response.json()) as {
    items: { targetType: string }[];
  };
  expect(items).toHaveLength(5);
  const expected = [
    {
      targetType: "message",
      sourceStatus: "available",
      display: { isReply: true },
      destination: {
        roomId: t.privateRoom,
        roomKind: "channel",
        messageId: t.message,
        parentMessageId: t.parent,
      },
    },
    {
      targetType: "file",
      sourceStatus: "available",
      display: { name: TAG + "添付.txt" },
      destination: {
        messageId: t.message,
        parentMessageId: t.parent,
        attachmentId: t.file,
      },
    },
    {
      targetType: "case",
      sourceStatus: "available",
      display: { caseNumber: "XYZ-261117-0420", title: TAG + "案件件名" },
      destination: { caseId: t.project.id },
    },
    {
      targetType: "dm",
      sourceStatus: "available",
      display: {
        partnerDisplayName: "testuser_420_b",
        partnerRetired: false,
      },
      destination: { roomId: t.dm },
    },
    {
      targetType: "channel",
      sourceStatus: "available",
      display: { name: TAG + "公開", visibility: "public" },
      destination: { channelId: t.publicRoom },
    },
  ];
  for (const target of expected)
    expect(
      items.find((item) => item.targetType === target.targetType),
    ).toMatchObject(target);
});

it("#420 2-8 AC-5・AC-8: 見られない全種類、未投稿の添付、アーカイブ、不存在は同じ 404", async () => {
  const t = await seedTargets(people);
  const missing = await register(
    people.b.token,
    "channel",
    testId("420MISSING"),
  );
  expect(missing.status).toBe(404);
  const body = await missing.json();
  for (const [kind, id, token] of [
    ["channel", t.privateRoom, people.b.token],
    ["message", t.message, people.b.token],
    ["file", t.file, people.b.token],
    ["file", t.pending, people.a.token],
    ["dm", t.dm, people.admin.token],
    ["case", t.project.id, people.owner.token],
    ["case", t.project.id, people.admin.token],
    ["channel", t.project.roomId, people.a.token],
  ] as const) {
    const denied = await register(token, kind, id);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual(body);
  }
  await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
    .bind(AT, t.publicRoom)
    .run();
  expect((await register(people.a.token, "channel", t.publicRoom)).status).toBe(
    404,
  );
  await env.DB.prepare("UPDATE departments SET is_active = 0 WHERE id = ?")
    .bind(people.department)
    .run();
  expect(
    (await register(people.a.token, "channel", t.privateRoom)).status,
  ).toBe(201);
  expect((await register(people.a.token, "message", t.message)).status).toBe(
    201,
  );
});

it("#420 2-8 AC-2・AC-7: フォルダの作成・改名・移動・削除と重複登録は再認証を求めない", async () => {
  const { a, department } = people;
  const id = await channel("整理対象", department);
  const first = await makeFolder(a.token, "　[UNIT_TEST]420 確認待ち　");
  const second = await makeFolder(a.token, TAG + "移動先");
  const item = await makeItem(a.token, "channel", id, first.id);
  const duplicate = await register(a.token, "channel", id, second.id);
  expect(duplicate.status).toBe(200);
  expect(await duplicate.json()).toMatchObject({
    itemId: item.itemId,
    folderId: first.id,
    alreadyRegistered: true,
  });
  const name = TAG + "改名後";
  const renamed = await apiRequest("PATCH", `${FOLDERS}/${first.id}`, {
    token: a.token,
    body: { name },
  });
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toEqual({ id: first.id, name });
  for (const folderId of [second.id, null, first.id]) {
    const moved = await apiRequest("PATCH", `${ITEMS}/${item.itemId}`, {
      token: a.token,
      body: { folderId },
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toEqual({ itemId: item.itemId, folderId });
  }
  const deleted = await apiRequest("DELETE", `${FOLDERS}/${first.id}`, {
    token: a.token,
  });
  expect(deleted.status).toBe(204);
  expect(await deleted.text()).toBe("");
  const unfiled = await apiRequest("GET", itemList(), { token: a.token });
  expect(await unfiled.json()).toMatchObject({
    items: [{ itemId: item.itemId, folderId: null }],
  });
  expect(
    (await apiRequest("DELETE", `${ITEMS}/${item.itemId}`, { token: a.token }))
      .status,
  ).toBe(204);
  expect(
    await env.DB.prepare("SELECT name FROM channels WHERE room_id = ?")
      .bind(id)
      .first(),
  ).toEqual({ name: TAG + "整理対象" });
});

it.each(["閲覧資格の喪失", "アーカイブ"] as const)(
  "#420 2-8 AC-5・AC-8: 登録済みでも %s の後は再登録できない",
  async (change) => {
    const targets = await seedTargets(people);
    const { a } = people;
    const room =
      change === "閲覧資格の喪失" ? targets.privateRoom : targets.publicRoom;
    await makeItem(a.token, "channel", room);
    if (change === "閲覧資格の喪失") {
      await env.DB.prepare(
        "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
      )
        .bind(room, a.userId)
        .run();
    } else {
      await env.DB.prepare(
        "UPDATE channels SET deleted_at = ? WHERE room_id = ?",
      )
        .bind(AT, room)
        .run();
    }

    const denied = await register(a.token, "channel", room);
    const missing = await register(a.token, "channel", testId("420OTHERROOM"));
    expect(missing.status).toBe(404);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual(await missing.json());
  },
);

it.each(["他人", "存在しない"] as const)(
  "#420 2-8 AC-4・AC-7: 登録済みでも %s フォルダを指定して再登録できない",
  async (destination) => {
    const { a, b, department } = people;
    const room = await channel("再登録の対象", department);
    const current = await makeFolder(a.token, TAG + "現在の登録先");
    await makeItem(a.token, "channel", room, current.id);
    const folderId =
      destination === "他人"
        ? (await makeFolder(b.token, TAG + "ほかの利用者のフォルダ")).id
        : testId("420GONEFOLDER");

    const denied = await register(a.token, "channel", room, folderId);
    const missing = await register(a.token, "channel", testId("420OTHERROOM"));
    expect(missing.status).toBe(404);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual(await missing.json());
  },
);

it("#420 2-8 AC-7: 閲覧できる登録を再登録しても元の行とフォルダを保つ", async () => {
  const { a, department } = people;
  const room = await channel("閲覧できる再登録の対象", department);
  const current = await makeFolder(a.token, TAG + "現在の登録先");
  const next = await makeFolder(a.token, TAG + "指定先");
  const item = await makeItem(a.token, "channel", room, current.id);

  for (const folderId of [undefined, null, next.id]) {
    const response = await register(a.token, "channel", room, folderId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      itemId: item.itemId,
      folderId: current.id,
      targetType: "channel",
      targetId: room,
      alreadyRegistered: true,
    });
  }
});

it("#420 2-8 AC-2: 名前は前後空白除去後 1〜50 文字、重複は本人ごとに判定する", async () => {
  const { a, b } = people;
  for (const name of ["", "　 ", "a\nb", "あ".repeat(51)]) {
    const invalid = await apiRequest("POST", FOLDERS, {
      token: a.token,
      body: { name },
    });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      fields: ["name"],
    });
  }
  expect((await makeFolder(a.token, "あ".repeat(50))).name).toHaveLength(50);
  const name = TAG + "Alpha ' -- % _";
  await makeFolder(a.token, name);
  expect((await makeFolder(b.token, name)).name).toBe(name);
  const second = await makeFolder(a.token, TAG + "別の名前");
  for (const [method, path] of [
    ["POST", FOLDERS],
    ["PATCH", `${FOLDERS}/${second.id}`],
  ]) {
    const duplicate = await apiRequest(method, path, {
      token: a.token,
      body: { name: name.toUpperCase() },
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({
      code: "CONFLICT",
      message: "同じ名前のフォルダがあります",
    });
  }
});

it("#420 2-8 AC-2: 自分用フォルダのカーソルには名前の比較キーが必要", async () => {
  const cursor = btoa(JSON.stringify({ v: 2, id: testId("420CURSOR") }));
  const response = await apiRequest(
    "GET",
    `${FOLDERS}?cursor=${encodeURIComponent(cursor)}`,
    { token: people.a.token },
  );
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({
    code: "VALIDATION_ERROR",
    message: "入力内容を確かめてください",
    fields: ["cursor"],
  });
});

it("#420 2-8 AC-2・AC-4: 非公開の一覧に no-store を付け、二ページ目にはフォルダなしの集計を返さない", async () => {
  const { a, department } = people;
  const id = await channel("ページ対象", department);
  await makeItem(a.token, "channel", id);
  for (const name of ["z", "B", "！", "a"])
    await makeFolder(a.token, TAG + name);
  const first = await apiRequest("GET", `${FOLDERS}?limit=2`, {
    token: a.token,
  });
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  const page = (await first.json()) as { nextCursor: string };
  expect(page).toMatchObject({
    items: [
      { name: TAG + "a", itemCount: 0 },
      { name: TAG + "B", itemCount: 0 },
    ],
    unfiledItemCount: 1,
    nextCursor: expect.any(String),
  });
  const second = await apiRequest(
    "GET",
    `${FOLDERS}?limit=2&cursor=${encodeURIComponent(page.nextCursor)}`,
    { token: a.token },
  );
  expect(await second.json()).toMatchObject({
    items: [{ name: TAG + "z" }, { name: TAG + "！" }],
    unfiledItemCount: null,
    nextCursor: null,
  });
  for (const [path, field] of [
    [ITEMS, "folder"],
    [itemList("NONE"), "folder"],
    [itemList("invalid"), "folder"],
    [`${itemList()}&limit=101`, "limit"],
    [`${itemList()}&cursor=broken`, "cursor"],
  ]) {
    const invalid = await apiRequest("GET", path, { token: a.token });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({ fields: [field] });
  }
});
