import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupAuthTestData } from "../../test/auth-fixtures";
import {
  insertCaseRequest,
  insertClient,
} from "../../test/case-request-fixtures";
import { seedCase } from "../../test/case-fixtures";
import {
  cleanupDepartmentTestData,
  departmentAudits,
  departmentRow,
  deptTraceId,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
  ownersOf,
} from "../../test/department-fixtures";
import { insertMessage, insertReply } from "../../test/message-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import { ROLE_IDS } from "../lib/permissions";
import { withDatabase } from "./database";
import { createDepartmentDeactivationRepository } from "./department-deactivation.repository";

const now = "2026-12-12T00:00:00.000Z";
const historical = "2026-12-11T00:00:00.000Z";
let target: Awaited<ReturnType<typeof insertDepartmentWithChannels>>;
let other: typeof target;
let admin: string;
let member: string;
let clientId: string;
let caseNumber: number;
let testRooms: string[];

function run<T>(
  work: (
    repository: ReturnType<typeof createDepartmentDeactivationRepository>,
  ) => Promise<T>,
) {
  return withDatabase(env, (db) =>
    work(createDepartmentDeactivationRepository(db)),
  );
}

const deactivate = (version = 3) =>
  run((repository) =>
    repository.deactivate({
      id: target.id,
      actorId: admin,
      version,
      traceId: deptTraceId(),
      now,
    }),
  );

async function seedTarget(
  kind:
    | "active"
    | "closed"
    | "pending"
    | "rejected"
    | "approved"
    | "withdrawn"
    | "auto_cancelled",
  departmentId = target.id,
) {
  const title = "[UNIT_TEST]部署154の案件・申請";
  if (kind === "active" || kind === "closed") {
    const result = await seedCase({
      n: ++caseNumber,
      clientId,
      code: "QZA",
      title,
      createdBy: admin,
      departmentIds: [departmentId],
      status: kind,
    });
    testRooms.push(result.roomId);
    return;
  }
  await insertCaseRequest({
    clientId,
    title,
    requestedBy: admin,
    departmentIds: [departmentId],
    status: kind,
  });
}

function revokeAdmin() {
  return env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
  )
    .bind(admin, ROLE_IDS.globalAdmin)
    .run();
}

async function addMember(): Promise<void> {
  await env.DB.prepare("UPDATE users SET department_id = ? WHERE id = ?")
    .bind(target.id, member)
    .run();
}

async function leaveNonAdminOwner() {
  await env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE department_id = ? AND role_id = ?",
  )
    .bind(target.id, ROLE_IDS.owner)
    .run();
  await makeOwner(member, target.id);
}

async function seedModeration() {
  const post = await insertMessage({
    roomId: target.announcementChannelId,
    senderId: member,
  });
  const reply = await insertReply({
    roomId: target.announcementChannelId,
    senderId: member,
    parentMessageId: post,
  });
  const otherPost = await insertMessage({
    roomId: other.announcementChannelId,
    senderId: member,
  });
  const normalPost = await insertMessage({
    roomId: target.dedicatedChannelId,
    senderId: member,
  });
  const pending: string[] = [];
  const unaffected: string[] = [];
  for (const message of [post, reply, otherPost, normalPost]) {
    const ids = [testId("REQ"), testId("REQ"), testId("REQ")];
    await env.DB.batch([
      ...ids
        .slice(0, 2)
        .map((id, index) =>
          env.DB.prepare(
            "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)",
          ).bind(
            id,
            message,
            admin,
            index === 0 ? "edit" : "delete",
            historical,
          ),
        ),
      env.DB.prepare(
        "INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at) VALUES (?, ?, ?, 'テスト154', 'pending', ?)",
      ).bind(ids[2], message, admin, historical),
    ]);
    (message === post || message === reply ? pending : unaffected).push(...ids);
  }
  await env.DB.batch([
    ...(["resolved", "void"] as const).map((status) =>
      env.DB.prepare(
        "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at, resolved_at, closed_at) VALUES (?, ?, ?, 'edit', ?, ?, ?, ?)",
      ).bind(
        testId("REQ"),
        post,
        admin,
        status,
        historical,
        status === "resolved" ? historical : null,
        status === "void" ? historical : null,
      ),
    ),
    ...(["approved", "rejected", "cancelled", "void"] as const).map(
      (status) => {
        const decided = status === "approved" || status === "rejected";
        return env.DB.prepare(
          "INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at, decided_by, decided_at, closed_at) VALUES (?, ?, ?, 'テスト154', ?, ?, ?, ?, ?)",
        ).bind(
          testId("REQ"),
          post,
          admin,
          status,
          historical,
          decided ? admin : null,
          decided ? historical : null,
          decided ? null : historical,
        );
      },
    ),
  ]);
  return { pending, unaffected };
}

async function states() {
  return (
    await env.DB.prepare(
      "SELECT id, status, closed_at FROM emergency_deletion_requests UNION ALL SELECT id, status, closed_at FROM message_change_requests ORDER BY id",
    ).all<{ id: string; status: string; closed_at: string | null }>()
  ).results;
}

beforeEach(async () => {
  target = await insertDepartmentWithChannels("対象154", { version: 3 });
  other = await insertDepartmentWithChannels("別部署154");
  admin = await insertUser("testuser_154_admin", other.id);
  member = await insertUser("testuser_154_member", other.id);
  await makeGlobalAdmin(admin);
  await makeOwner(admin, target.id);
  await makeOwner(admin, other.id);
  clientId = (await insertClient("取引先154", { code: "QZA" })).id;
  caseNumber = 154;
  testRooms = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM emergency_deletion_requests WHERE requested_by = ?",
    ).bind(admin),
    env.DB.prepare(
      "DELETE FROM message_change_requests WHERE requested_by = ?",
    ).bind(admin),
    env.DB.prepare(
      "DELETE FROM messages WHERE sender_id = ? AND parent_message_id IS NOT NULL",
    ).bind(member),
    env.DB.prepare("DELETE FROM messages WHERE sender_id = ?").bind(member),
    env.DB.prepare(
      "DELETE FROM case_creation_request_departments WHERE request_id IN (SELECT id FROM case_creation_requests WHERE client_id = ?)",
    ).bind(clientId),
    env.DB.prepare(
      "DELETE FROM case_creation_requests WHERE client_id = ?",
    ).bind(clientId),
    env.DB.prepare(
      "DELETE FROM case_departments WHERE case_id IN (SELECT id FROM cases WHERE client_id = ?)",
    ).bind(clientId),
    env.DB.prepare("DELETE FROM cases WHERE client_id = ?").bind(clientId),
    ...testRooms.flatMap((id) => [
      env.DB.prepare("DELETE FROM channels WHERE room_id = ?").bind(id),
      env.DB.prepare("DELETE FROM rooms WHERE id = ?").bind(id),
    ]),
    env.DB.prepare("DELETE FROM clients WHERE id = ?").bind(clientId),
  ]);
  await cleanupDepartmentTestData();
});

describe("#154 部署の無効化の DB 条件", () => {
  it("2-1 AC-14 の条件に進行中・終了の案件と審査中の申請だけを数える", async () => {
    await seedTarget("active");
    await seedTarget("closed");
    await seedTarget("pending");
    await seedTarget("withdrawn");
    await seedTarget("active", other.id);
    await seedTarget("pending", other.id);
    await addMember();
    expect(
      await run((repository) => repository.status(target.id, admin)),
    ).toEqual({
      kind: "found",
      status: {
        id: target.id,
        name: target.name,
        isActive: true,
        version: 3,
        memberCount: 1,
        ownerHandedOver: true,
        caseCount: 2,
        requestCount: 1,
        canDeactivate: false,
      },
    });
  });
  it("2-1 AC-14・7-2 AC-6⑤・AC-7⑦ の条件を満たし、同じ操作でお知らせの投稿と返信に対する未処理の行を閉じる", async () => {
    const { pending } = await seedModeration();
    const original = await states();
    const notifications = await env.DB.prepare(
      "SELECT count(*) AS n FROM notifications",
    ).first();
    await seedTarget("active", other.id);
    await seedTarget("pending", other.id);
    for (const kind of [
      "approved",
      "rejected",
      "withdrawn",
      "auto_cancelled",
    ] as const)
      await seedTarget(kind);
    expect(await deactivate()).toEqual({
      id: target.id,
      isActive: false,
      version: 4,
      updatedAt: now,
    });
    expect(await departmentRow(target.id)).toMatchObject({
      is_active: 0,
      version: 4,
    });
    expect(await ownersOf(target.id)).toEqual([admin]);
    expect(await states()).toEqual(
      original.map((row) =>
        pending.includes(row.id)
          ? { ...row, status: "void", closed_at: now }
          : row,
      ),
    );
    expect(
      await env.DB.prepare("SELECT count(*) AS n FROM notifications").first(),
    ).toEqual(notifications);
    const audits = await departmentAudits();
    expect(audits).toEqual([
      expect.objectContaining({
        actor_id: admin,
        action: "department.deactivate",
        result: "success",
        target_type: "department",
        target_id: target.id,
      }),
    ]);
    expect(JSON.parse(audits[0]?.detail ?? "{}")).toEqual({
      previousVersion: 3,
      nextVersion: 4,
      voidedChangeRequestCount: 4,
      voidedEmergencyDeletionCount: 2,
    });
  });

  it("2-1 AC-14 の条件取得は、現在の資格がなければ部署の情報を返さない", async () => {
    await revokeAdmin();
    expect(
      await run((repository) => repository.status(target.id, admin)),
    ).toEqual({ kind: "forbidden" });
  });

  it.each<[string, string, (() => Promise<void>) | null, number]>([
    ["社員が所属している", "members_remain", addMember, 3],
    [
      "全体管理者以外のオーナーが残っている",
      "owner_not_handed_over",
      leaveNonAdminOwner,
      3,
    ],
    [
      "進行中の案件を担当している",
      "targets_remain",
      () => seedTarget("active"),
      3,
    ],
    [
      "終了した案件を担当している",
      "targets_remain",
      () => seedTarget("closed"),
      3,
    ],
    [
      "審査中の申請を担当している",
      "targets_remain",
      () => seedTarget("pending"),
      3,
    ],
    ["版が違う", "version", null, 2],
    [
      "すでに無効",
      "inactive_department",
      async () => {
        await deactivate();
      },
      3,
    ],
  ])(
    "2-1 AC-14 の条件を満たさない（%s）",
    async (_label, reason, prepare, version) => {
      await seedModeration();
      await prepare?.();
      const before = await departmentRow(target.id);
      const moderation = await states();
      const audits = await departmentAudits();
      await expect(deactivate(version)).rejects.toMatchObject({ reason });
      expect(await departmentRow(target.id)).toEqual(before);
      expect(await states()).toEqual(moderation);
      expect(await departmentAudits()).toEqual(audits);
    },
  );

  it.each<[string, () => Promise<unknown>]>([
    ["所属社員が増えた", addMember],
    ["非管理者がオーナーになった", leaveNonAdminOwner],
    ["案件の担当部署に追加された", () => seedTarget("closed")],
    ["審査中の申請の担当部署に追加された", () => seedTarget("pending")],
    [
      "版が進んだ",
      () =>
        env.DB.prepare("UPDATE departments SET version = 4 WHERE id = ?")
          .bind(target.id)
          .run(),
    ],
    ["全体管理者の資格を失った", revokeAdmin],
  ])(
    "2-1 AC-14 の条件を読んだ後の変更を検知する（%s）",
    async (_label, interleave) => {
      await seedModeration();
      const priorStates = await states();
      const batch = env.DB.batch.bind(env.DB);
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        await interleave();
        return batch(statements);
      });
      await expect(deactivate()).rejects.toMatchObject({
        reason: "state_changed",
      });
      expect(await departmentRow(target.id)).toMatchObject({ is_active: 1 });
      expect(await states()).toEqual(priorStates);
      expect(await departmentAudits()).toEqual([]);
    },
  );
});
