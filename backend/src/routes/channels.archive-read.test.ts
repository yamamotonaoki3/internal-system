import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  bytesOf,
  downloadAttachment,
  seedStoredAttachment,
  uploadFile,
} from "../../test/attachment-fixtures";
import {
  ARCHIVED_AT,
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import {
  joinDepartmentChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import {
  deleteMessage,
  editMessage,
  markDeleted,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { register } from "../../test/personal-space-fixtures";
import { readPositionOf } from "../../test/read-position-fixtures";
import {
  deleteReaction,
  insertReactionRow,
  postReaction,
} from "../../test/reaction-fixtures";
import { testId } from "../../test/role-fixtures";
import {
  createThreadWorld,
  getReplies,
  postReply,
  putThreadRead,
  roomItems,
  seedParent,
  seedReply,
  tableCount,
  ZERO,
} from "../../test/thread-fixtures";

let world: Awaited<ReturnType<typeof createThreadWorld>>;
let privateRoom: string;
const purging = new Set<string>();
let messageWithMention: string | undefined;
const bytes = new TextEncoder().encode("[E2E_TEST] #499 添付");
const detail = (roomId: string) => `/api/channels/${roomId}`;
const messages = (roomId: string) => `/api/rooms/${roomId}/messages`;
const marks = (roomId: string) => `/api/rooms/${roomId}/change-request-marks`;
const get = (path: string, token: string) => apiRequest("GET", path, { token });

beforeEach(async () => {
  world = await createThreadWorld("499_routes");
  await makeOwner(world.alice.userId, world.dept.id);
  await makeGlobalAdmin(world.dave.userId);
  privateRoom = await insertManagedChannel("499 非公開", {
    departmentId: world.dept.id,
    visibility: "private",
    members: [world.bob.userId],
  });
});

afterEach(async () => {
  try {
    if (messageWithMention !== undefined) {
      await env.DB.prepare("DELETE FROM message_mentions WHERE message_id = ?")
        .bind(messageWithMention)
        .run();
      messageWithMention = undefined;
    }
  } finally {
    await cleanupPurgeScenario(purging);
    purging.clear();
  }
});

it("#499 2-6 AC-6（AC-2）: 詳細でアーカイブ中と投稿不可を伝え、参加者に名簿を返す", async () => {
  const { alice, bob, carol, dave, channel } = world;
  const active = await get(detail(channel), bob.token);
  expect(active.status).toBe(200);
  expect(await active.json()).toMatchObject({
    archived: false,
    joined: true,
    canPost: true,
  });
  await markArchived(channel, alice.userId);
  await markArchived(privateRoom, alice.userId);
  for (const [room, actor, joined, canManage] of [
    [channel, carol, false, false],
    [privateRoom, bob, true, false],
    [channel, alice, true, true],
    [channel, dave, true, true],
  ] as const) {
    const response = await get(detail(room), actor.token);
    expect(response.status).toBe(200);
    const data: unknown = await response.json();
    expect(data).toMatchObject({
      id: room,
      joined,
      archived: true,
      canPost: false,
      manage: {
        canRename: canManage,
        canEditDescription: canManage,
        canArchive: false,
      },
    });
    if (joined) expect(data).toHaveProperty("members", expect.any(Array));
    else expect(data).not.toHaveProperty("members");
  }
});

it("#499 2-6 AC-6（AC-2）: 未参加の非公開は管理者にも存在しないIDと同じ応答", async () => {
  const { alice, bob, carol, dave } = world;
  const parent = await seedParent(privateRoom, bob.userId, 1);
  const attachment = await seedStoredAttachment(
    { roomId: privateRoom, uploaderId: bob.userId, messageId: parent },
    bytes,
  );
  await markArchived(privateRoom, alice.userId);
  const missing = testId("499MISSING");
  for (const actor of [carol, alice, dave]) {
    const paths = [
      [detail(privateRoom), detail(missing)],
      [messages(privateRoom), messages(missing)],
      [
        `${messages(privateRoom)}?after=${ZERO}`,
        `${messages(missing)}?after=${ZERO}`,
      ],
      [`/api/messages/${parent}/replies`, `/api/messages/${missing}/replies`],
      [`/api/attachments/${attachment}`, `/api/attachments/${missing}`],
      [marks(privateRoom), marks(missing)],
    ] as const;
    for (const [path, absentPath] of paths) {
      const response = await get(path, actor.token);
      const absent = await get(absentPath, actor.token);
      expect(response.status, path).toBe(404);
      expect(absent.status).toBe(404);
      expect(await response.json(), path).toEqual(await absent.json());
    }
  }
});

it("#499 2-6 AC-6（AC-2）: 本文と付随情報、返信、投稿済み添付を読める", async () => {
  const { alice, bob, carol, channel } = world;
  const body = "[E2E_TEST] #499 本文";
  const parent = await seedParent(channel, alice.userId, 1, body);
  const reply = await seedReply(channel, parent, bob.userId, 2);
  const deleted = await seedParent(channel, alice.userId, 3);
  await markDeleted(deleted, alice.userId);
  await insertReactionRow({
    messageId: parent,
    userId: bob.userId,
    kind: "emoji",
    value: "👍",
  });
  await env.DB.prepare(
    "INSERT INTO message_mentions (message_id, user_id, start, end) VALUES (?, ?, ?, ?)",
  )
    .bind(parent, bob.userId, 0, 3)
    .run();
  messageWithMention = parent;
  const attachment = await seedStoredAttachment(
    { roomId: channel, uploaderId: alice.userId, messageId: parent },
    bytes,
  );
  const pending = await seedStoredAttachment(
    { roomId: channel, uploaderId: bob.userId, messageId: null },
    bytes,
  );
  expect((await downloadAttachment(pending, bob.token)).status).toBe(200);
  await markArchived(channel, alice.userId);
  for (const actor of [bob, carol]) {
    for (const query of ["", `?after=${ZERO}`]) {
      const page = await roomItems(channel, query, actor.token);
      expect(page.items).toContainEqual(
        expect.objectContaining({
          id: parent,
          body,
          attachments: [expect.objectContaining({ id: attachment })],
          reactions: [expect.objectContaining({ kind: "emoji", value: "👍" })],
          mentions: [expect.objectContaining({ userId: bob.userId })],
        }),
      );
      const replies = await getReplies(parent, query, actor.token);
      expect(replies.status).toBe(200);
      expect(await replies.json()).toMatchObject({
        parent: { id: parent, body },
        items: [{ id: reply }],
        joined: actor === bob,
        roomWritable: false,
        replyBlockedReason: "read_only",
      });
    }
    const response = await downloadAttachment(attachment, actor.token);
    expect(response.status).toBe(200);
    expect(await bytesOf(response)).toEqual(bytes);
    const deletedThread = await getReplies(deleted, "", actor.token);
    expect(await deletedThread.json()).toMatchObject({
      replyBlockedReason: "deleted_parent",
    });
  }
  expect((await downloadAttachment(pending, bob.token)).status).toBe(404);
  const markResponse = await get(marks(channel), carol.token);
  expect(markResponse.status).toBe(200);
  expect(await markResponse.json()).toEqual({ items: [], nextCursor: null });

  const privateParent = await seedParent(privateRoom, bob.userId, 4);
  const privateReply = await seedReply(
    privateRoom,
    privateParent,
    bob.userId,
    5,
  );
  await markArchived(privateRoom, alice.userId);
  const privateThread = await getReplies(privateParent, "", bob.token);
  expect(privateThread.status).toBe(200);
  expect(await privateThread.json()).toMatchObject({
    joined: true,
    roomWritable: false,
    replyBlockedReason: "read_only",
    items: [{ id: privateReply }],
  });
});

it("#499 2-6 AC-7（AC-2）: 削除中は読めず、公開の閲覧者と非公開の参加者の写しにだけ削除を伝える", async () => {
  const { alice, bob, carol, channel } = world;
  const publicParent = await seedParent(channel, bob.userId, 2);
  const parent = await seedParent(privateRoom, bob.userId, 1);
  const attachment = await seedStoredAttachment(
    { roomId: privateRoom, uploaderId: bob.userId, messageId: parent },
    bytes,
  );
  for (const room of [channel, privateRoom]) {
    await markArchived(room, alice.userId);
    expect((await get(detail(room), bob.token)).status).toBe(200);
    purging.add(room);
    await markPurging(room, alice.userId);
  }
  await env.DB.prepare(
    "INSERT INTO channel_purge_viewers (room_id, user_id) VALUES (?, ?)",
  )
    .bind(privateRoom, bob.userId)
    .run();
  for (const [room, actor, code] of [
    [channel, carol, "CHANNEL_DELETED"],
    [privateRoom, bob, "CHANNEL_DELETED"],
    [privateRoom, carol, "NOT_FOUND"],
  ] as const) {
    for (const path of [detail(room), messages(room)]) {
      const response = await get(path, actor.token);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code });
    }
  }
  expect((await getReplies(parent, "", bob.token)).status).toBe(404);
  expect((await downloadAttachment(attachment, bob.token)).status).toBe(404);
  const changeRequest = await get(
    `/api/messages/${publicParent}/change-requests`,
    bob.token,
  );
  expect(changeRequest.status).toBe(404);
  expect(await changeRequest.json()).toMatchObject({ code: "NOT_FOUND" });
});

it("#499 2-6 AC-6（AC-2）: アーカイブ中のお知らせの依頼と緊急削除の申請は書き込まれない", async () => {
  const { dept, alice, bob } = world;
  const room = dept.announcementChannelId;
  await joinDepartmentChannels(dept, bob.userId);
  const parent = await seedParent(room, bob.userId, 1);
  await markArchived(room, alice.userId);
  const tables = [
    "message_change_requests",
    "emergency_deletion_requests",
    "audit_logs",
    "notifications",
  ];
  const sizes = await Promise.all(tables.map(tableCount));
  for (const [suffix, body] of [
    ["change-requests", { kind: "edit" }],
    ["emergency-deletion-requests", { reason: "[E2E_TEST] #499 理由" }],
  ] as const) {
    const response = await apiRequest(
      "POST",
      `/api/messages/${parent}/${suffix}`,
      { token: bob.token, body },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  }
  expect(await Promise.all(tables.map(tableCount))).toEqual(sizes);
});

it("#499 2-6 AC-6（AC-2）: 読める人からの投稿・参加・既読などは404で、行も監査も変わらない", async () => {
  const { alice, bob, carol, channel } = world;
  const parent = await seedParent(channel, bob.userId, 1);
  const reply = await seedReply(channel, parent, alice.userId, 2);
  await insertReactionRow({
    messageId: parent,
    userId: bob.userId,
    kind: "emoji",
    value: "👍",
  });
  const attachment = await seedStoredAttachment(
    { roomId: channel, uploaderId: bob.userId, messageId: parent },
    bytes,
  );
  await markArchived(channel, alice.userId);
  const tables = [
    "messages",
    "message_attachments",
    "message_reactions",
    "channel_members",
    "read_positions",
    "thread_read_positions",
    "audit_logs",
    "notifications",
    "personal_items",
  ];
  const sizes = await Promise.all(tables.map(tableCount));
  const attempts = [
    () =>
      apiRequest("POST", messages(channel), {
        token: bob.token,
        body: { body: "[E2E_TEST] #499" },
      }),
    () => postReply(parent, { body: "[E2E_TEST] #499" }, bob.token),
    () => editMessage(parent, { body: "[E2E_TEST] #499" }, bob.token),
    () => deleteMessage(parent, bob.token),
    () => postReaction(parent, { kind: "emoji", value: "❤️" }, bob.token),
    () => deleteReaction(parent, "emoji", "👍", bob.token),
    () =>
      uploadFile(
        { kind: "room", roomId: channel },
        "test-499.txt",
        bytes,
        bob.token,
      ),
    () =>
      apiRequest("DELETE", `/api/attachments/${attachment}`, {
        token: bob.token,
      }),
    () => apiRequest("POST", `${detail(channel)}/join`, { token: carol.token }),
    () => apiRequest("POST", `${detail(channel)}/join`, { token: bob.token }),
    () =>
      apiRequest("POST", `${detail(channel)}/invitations`, {
        token: bob.token,
        body: { userId: carol.userId },
      }),
    () => get(`/api/rooms/${channel}/mention-candidates`, bob.token),
    () =>
      apiRequest("PUT", `/api/rooms/${channel}/read-position`, {
        token: bob.token,
        body: { lastReadMessageId: parent },
      }),
    () => putThreadRead(parent, { lastReadMessageId: reply }, bob.token),
    () => register(bob.token, "channel", channel),
  ];
  for (const [index, attempt] of attempts.entries()) {
    const response = await attempt();
    expect(response.status, `操作 ${index + 1}`).toBe(404);
    expect(await response.json()).toMatchObject({ code: "NOT_FOUND" });
  }
  expect(await Promise.all(tables.map(tableCount))).toEqual(sizes);
  const stored = await env.DB.prepare(
    "SELECT body, deleted_at FROM messages WHERE id = ?",
  )
    .bind(parent)
    .first();
  expect(stored).toEqual({ body: "[UNIT_TEST]親1", deleted_at: null });
  expect(
    await env.DB.prepare("SELECT deleted_at FROM channels WHERE room_id = ?")
      .bind(channel)
      .first(),
  ).toEqual({ deleted_at: ARCHIVED_AT });
});

it("#499 2-6 AC-6（AC-2）: アーカイブ中は未読から外れ、一括既読で位置を変えず、復元で未読が戻る", async () => {
  const { alice, bob, channel } = world;
  const parent = await seedParent(channel, bob.userId, 1);
  await seedReply(channel, parent, alice.userId, 2);
  const latest = await seedParent(channel, alice.userId, 3);
  const counts = async (path: string) => {
    const response = await get(path, bob.token);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      items: { roomId?: string; room?: { id: string } }[];
    };
  };
  const routes = ["/api/me/unread", "/api/me/unread/rooms", "/api/me/threads"];
  const checkListed = async (expected: boolean) => {
    for (const path of routes) {
      const { items } = await counts(path);
      expect(
        items.some((item) => (item.roomId ?? item.room?.id) === channel),
        path,
      ).toBe(expected);
    }
  };
  await checkListed(true);
  await markArchived(channel, alice.userId);
  await checkListed(false);
  const readAll = await apiRequest("POST", "/api/me/read-all", {
    token: bob.token,
    body: { rooms: [{ roomId: channel, lastReadMessageId: latest }] },
  });
  expect(readAll.status).toBe(204);
  expect(await readPositionOf(bob.userId, channel)).toBeNull();
  const restored = await apiRequest("POST", `${detail(channel)}/restore`, {
    token: await newSessionFor(alice.userId, 0),
    body: { version: 2 },
  });
  expect(restored.status).toBe(200);
  await checkListed(true);
});
