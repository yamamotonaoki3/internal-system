import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import { companyGeneralRoomId } from "../../test/company-general-fixtures";
import {
  insertChannel,
  insertDepartmentWithChannels,
  insertMember,
  makeGlobalAdmin,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { cleanupDmScenario, insertDm } from "../../test/dm-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import { deactivateDepartment } from "../../test/message-modify-fixtures";
import { cleanupNotificationTestData } from "../../test/notification-fixtures";
import { cleanupSearchIndex } from "../../test/search-fixtures";

type User = Awaited<ReturnType<typeof insertReadyUser>>;
let dept: SeededDepartment;
let member: User;
let other: User;

const messagesPath = (roomId: string) => `/api/rooms/${roomId}/messages`;

function post(
  roomId: string,
  actor: User,
  body: unknown = { body: "[UNIT_TEST] 投稿" },
) {
  return apiRequest("POST", messagesPath(roomId), { token: actor.token, body });
}

async function postCounts(roomId: string) {
  return env.DB.prepare(
    `SELECT
    (SELECT COUNT(*) FROM messages WHERE room_id = ?1) AS messages,
    (SELECT COUNT(*) FROM message_mentions mm JOIN messages m ON m.id = mm.message_id WHERE m.room_id = ?1) AS mentions,
    (SELECT COUNT(*) FROM notifications WHERE room_id = ?1) AS notifications,
    (SELECT COUNT(*) FROM search_documents WHERE room_id = ?1) AS search_documents`,
  )
    .bind(roomId)
    .first();
}

beforeEach(async () => {
  dept = await insertDepartmentWithChannels("154a 投稿先");
  const otherDept = await insertDepartmentWithChannels("154a 別部署");
  member = await insertReadyUser("testuser_154a_post_member", otherDept.id);
  other = await insertReadyUser("testuser_154a_post_other", otherDept.id);
  await insertMember(dept.dedicatedChannelId, member.userId);
});

afterEach(async () => {
  try {
    await env.DB.prepare("DELETE FROM message_mentions WHERE user_id = ?")
      .bind(other.userId)
      .run();
    await cleanupNotificationTestData();
    await cleanupSearchIndex();
  } finally {
    await cleanupDmScenario();
  }
});

it.each(["専用", "お知らせ専用", "申請で作った部署のチャンネル"] as const)(
  "#154 AC-1 A-1: 無効な部署の%sへの投稿は409で、投稿・指名・通知・検索の行を作らない",
  async (kind) => {
    let roomId = dept.dedicatedChannelId;
    if (kind === "お知らせ専用") {
      roomId = dept.announcementChannelId;
      await makeGlobalAdmin(member.userId);
      await insertMember(roomId, member.userId);
    }
    if (kind === "申請で作った部署のチャンネル") {
      roomId = await insertChannel({
        name: "[UNIT_TEST] 154a 申請で作った部屋",
        purpose: "normal",
        departmentId: dept.id,
      });
      await insertMember(roomId, member.userId);
    }
    await insertMember(roomId, other.userId);
    await env.DB.prepare("UPDATE users SET display_name = '試験' WHERE id = ?")
      .bind(other.userId)
      .run();
    await deactivateDepartment(dept.id);
    const before = await postCounts(roomId);
    const response = await post(roomId, member, {
      body: "@試験 [UNIT_TEST] 投稿",
      mentions: [{ userId: other.userId, start: 0, end: 3 }],
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      message: "部署が無効になっているため、投稿できません",
    });
    expect(await postCounts(roomId)).toEqual(before);
  },
);

it("#154 AC-1 A-2: 部署なしの全社連絡・会社直属チャンネルと DM への投稿は201", async () => {
  await deactivateDepartment(dept.id);
  const general = await companyGeneralRoomId();
  if (general === null) throw new Error("全社連絡がありません");
  const companyRoom = await insertChannel({
    name: "[UNIT_TEST] 154a 会社直属",
    purpose: "normal",
    departmentId: null,
  });
  await insertMember(general, member.userId);
  await insertMember(companyRoom, member.userId);
  const directRoom = await insertDm(member.userId, other.userId);
  for (const roomId of [general, companyRoom, directRoom])
    expect((await post(roomId, member)).status).toBe(201);
});

it("#154 AC-1 A-3: 部署が無効でも、非公開・未参加・お知らせ専用の権限の確認を先に行う", async () => {
  const hidden = await insertChannel({
    name: "[UNIT_TEST] 154a 非公開",
    purpose: "normal",
    departmentId: dept.id,
    visibility: "private",
  });
  await insertMember(dept.announcementChannelId, member.userId);
  await deactivateDepartment(dept.id);
  for (const [roomId, actor, status, code] of [
    [hidden, member, 404, "NOT_FOUND"],
    [dept.dedicatedChannelId, other, 403, "FORBIDDEN"],
    [dept.announcementChannelId, member, 403, "FORBIDDEN"],
  ] as const) {
    const response = await post(roomId, actor);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code });
  }
});

it("#154 AC-1 A-11（C-138(4)）: 無効な部署の公開チャンネルを未参加の社員が読めて、参加者は既読を更新できる", async () => {
  const roomId = dept.dedicatedChannelId;
  const messageId = await insertMessage({ roomId, senderId: member.userId });
  await deactivateDepartment(dept.id);
  const response = await apiRequest("GET", messagesPath(roomId), {
    token: other.token,
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ items: [{ id: messageId }] });
  const read = await apiRequest("PUT", `/api/rooms/${roomId}/read-position`, {
    token: member.token,
    body: { lastReadMessageId: messageId },
  });
  expect(read.status).toBe(204);
});
