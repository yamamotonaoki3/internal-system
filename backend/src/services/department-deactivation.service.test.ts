import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupAuthTestData } from "../../test/auth-fixtures";
import { cleanupCaseTestData, seedCase } from "../../test/case-fixtures";
import {
  insertCaseRequest,
  insertClient,
  requestDepartments,
} from "../../test/case-request-fixtures";
import {
  cleanupDepartmentTestData,
  departmentRow,
  deptTraceId,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
  membersOf,
} from "../../test/department-fixtures";
import { newPiiKey } from "../../test/random-secrets";
import { insertMessage } from "../../test/message-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import { createAccountRepository } from "../db/account.repository";
import { withDatabase } from "../db/database";
import { createDepartmentDeactivationRepository } from "../db/department-deactivation.repository";
import { DepartmentConflictError } from "../db/department.repository";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import { ROLE_IDS } from "../lib/permissions";
import { createAccountService } from "./account.service";
import { createDepartmentDeactivationService } from "./department-deactivation.service";

let department: Awaited<ReturnType<typeof insertDepartmentWithChannels>>;
let admin: string;
let member: string;
let auditLines: string[];

const actor = (
  userId = admin,
  reauthenticatedAt = new Date().toISOString(),
) => ({ userId, reauthenticatedAt, traceId: deptTraceId() });

beforeEach(async () => {
  department = await insertDepartmentWithChannels("テスト対象154");
  const home = await insertDepartmentWithChannels("テスト本部154");
  admin = await insertUser("testuser_154_admin", home.id);
  member = await insertUser("testuser_154_member", home.id);
  await makeGlobalAdmin(admin);
  await makeOwner(admin, department.id);
  await makeOwner(member, home.id);
  auditLines = [];
  vi.spyOn(console, "log").mockImplementation((line) => {
    auditLines.push(String(line));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM emergency_deletion_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
    ).bind(department.announcementChannelId),
    env.DB.prepare(
      "DELETE FROM message_change_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = ?)",
    ).bind(department.announcementChannelId),
    env.DB.prepare("DELETE FROM messages WHERE room_id = ?").bind(
      department.announcementChannelId,
    ),
  ]);
  await env.DB.prepare(
    "DELETE FROM audit_logs WHERE action = 'account.create' AND actor_id = ?",
  )
    .bind(admin)
    .run();
  await cleanupDepartmentTestData();
});

const request = () => ({
  departmentId: department.id,
  loginId: "testuser_154_new",
  displayName: "テスト社員154",
  legalName: "テスト本名154",
  email: "testuser_154_new@example.com",
});

describe("#154 2-1 AC-14・認可と競合", () => {
  it("#154 レビュー重大2: バッチ直前の資格喪失を403で拒否し、拒否監査だけを1件残す", () =>
    withDatabase(env, async (db) => {
      const messageId = await insertMessage({
        roomId: department.announcementChannelId,
        senderId: member,
      });
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES (?, ?, ?, 'edit', 'pending', ?)",
        ).bind(testId("CHG"), messageId, admin, new Date().toISOString()),
        env.DB.prepare(
          "INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at) VALUES (?, ?, ?, 'テスト154', 'pending', ?)",
        ).bind(testId("REQ"), messageId, member, new Date().toISOString()),
      ]);
      const service = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        createRoleAssignmentRepository(db),
      );
      const operator = actor();
      const before = await departmentRow(department.id);
      const batch = env.DB.batch.bind(env.DB);
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        await env.DB.prepare(
          "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
        )
          .bind(admin, ROLE_IDS.globalAdmin)
          .run();
        return batch(statements);
      });
      const outcome = await service
        .deactivate(operator, department.id, 1)
        .catch((error: unknown) => error);
      expect(await departmentRow(department.id)).toEqual(before);
      for (const table of [
        "message_change_requests",
        "emergency_deletion_requests",
      ] as const) {
        expect(
          await env.DB.prepare(
            `SELECT status, closed_at FROM ${table} WHERE message_id = ?`,
          )
            .bind(messageId)
            .first(),
        ).toEqual({ status: "pending", closed_at: null });
      }
      expect(
        await env.DB.prepare(
          "SELECT id FROM audit_logs WHERE action = 'department.deactivate' AND target_id = ?",
        )
          .bind(department.id)
          .first(),
      ).toBeNull();
      expect(outcome).toMatchObject({ code: "FORBIDDEN", status: 403 });
      const audits = auditLines.map((line) => JSON.parse(line) as unknown);
      expect(audits).toEqual([
        expect.objectContaining({
          body: "perm.workspace.create",
          trace_id: operator.traceId,
          user_id: operator.userId,
          attributes: expect.objectContaining({
            log_type: "audit",
            result: "failure",
          }),
        }),
      ]);
    }));

  it("#154 レビュー重大2: バッチ直前の版の変更は409になり、認可の拒否として監査しない", () =>
    withDatabase(env, async (db) => {
      const service = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        createRoleAssignmentRepository(db),
      );
      const batch = env.DB.batch.bind(env.DB);
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        await env.DB.prepare("UPDATE departments SET version = 2 WHERE id = ?")
          .bind(department.id)
          .run();
        return batch(statements);
      });
      await expect(
        service.deactivate(actor(), department.id, 1),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
      });
      expect(await departmentRow(department.id)).toMatchObject({
        is_active: 1,
        version: 2,
      });
      expect(auditLines).toEqual([]);
    }));

  it.each([
    "テスト154の想定外の DB エラー",
    "NOT NULL constraint failed: audit_logs.trace_id",
    "UNIQUE constraint failed: departments.is_active",
  ])(
    "#154 レビュー重大2: バッチの別の失敗 %s を認可の拒否に変えない",
    (message) =>
      withDatabase(env, async (db) => {
        const service = createDepartmentDeactivationService(
          createDepartmentDeactivationRepository(db),
          createRoleAssignmentRepository(db),
        );
        const error = new Error(message);
        vi.spyOn(env.DB, "batch").mockRejectedValueOnce(error);
        await expect(
          service.deactivate(actor(), department.id, 1),
        ).rejects.toBe(error);
        expect(auditLines).toEqual([]);
      }),
  );

  it.each(["status", "reassignmentTargets"] as const)(
    "#154 AC-1: %s で Service が許可した直後に資格を失うと閲覧を拒否し、監査する",
    (operation) =>
      withDatabase(env, async (db) => {
        const roles = createRoleAssignmentRepository(db);
        const find = roles.findByUserId.bind(roles);
        vi.spyOn(roles, "findByUserId").mockImplementationOnce(async (id) => {
          const before = await find(id);
          await env.DB.prepare(
            "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
          )
            .bind(id, ROLE_IDS.globalAdmin)
            .run();
          return before;
        });
        const service = createDepartmentDeactivationService(
          createDepartmentDeactivationRepository(db),
          roles,
        );
        const operator = actor();
        await expect(
          operation === "status"
            ? service.status(operator, department.id)
            : service.reassignmentTargets(operator, department.id, {
                limit: 20,
              }),
        ).rejects.toMatchObject({
          code: "FORBIDDEN",
          status: 403,
          details: {},
        });
        expect(auditLines.map((line) => JSON.parse(line))).toContainEqual(
          expect.objectContaining({
            body: "perm.workspace.create",
            trace_id: operator.traceId,
            user_id: operator.userId,
            attributes: expect.objectContaining({
              log_type: "audit",
              result: "failure",
            }),
          }),
        );
      }),
  );

  it("存在しない部署は 404 の説明を返し、未知の DB エラーはそのまま伝える", () =>
    withDatabase(env, async (db) => {
      const repository = createDepartmentDeactivationRepository(db);
      const service = createDepartmentDeactivationService(
        repository,
        createRoleAssignmentRepository(db),
      );
      await expect(
        service.status(actor(), testId("MISS")),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        status: 404,
        userMessage: "部署が見つかりません",
      });
      const unexpected = new Error("テスト154 DBの失敗");
      vi.spyOn(repository, "deactivate").mockRejectedValueOnce(unexpected);
      await expect(service.deactivate(actor(), department.id, 1)).rejects.toBe(
        unexpected,
      );
    }));

  it("非全体管理者のオーナーには条件も操作も許可せず、書き込みは再認証より前に拒否する", () =>
    withDatabase(env, async (db) => {
      const repository = createDepartmentDeactivationRepository(db);
      const service = createDepartmentDeactivationService(
        repository,
        createRoleAssignmentRepository(db),
      );
      const owner = { ...actor(member), reauthenticatedAt: null };
      await expect(service.status(owner, department.id)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      await expect(
        service.deactivate(owner, department.id, 1),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(await departmentRow(department.id)).toMatchObject({
        is_active: 1,
        version: 1,
      });
    }));

  it.each([
    [
      "members_remain",
      "所属している社員がいるため、無効にできません。先に全員を異動してください",
    ],
    [
      "owner_not_handed_over",
      "オーナーを引き継いでいないため、無効にできません。先にオーナーを交代してください",
    ],
    [
      "targets_remain",
      "担当部署の付け替えが済んでいない案件・申請があるため、無効にできません",
    ],
    ["inactive_department", "無効な部署は変更できません"],
    ["version", "他の人が先に更新しました。読み込み直してください"],
    ["state_changed", "他の人が先に更新しました。読み込み直してください"],
  ] as const)("前提の失敗 %s は 409 の説明を返す", (reason, message) =>
    withDatabase(env, async (db) => {
      const repository = createDepartmentDeactivationRepository(db);
      const error = new DepartmentConflictError(reason);
      vi.spyOn(repository, "deactivate").mockRejectedValueOnce(error);
      const service = createDepartmentDeactivationService(
        repository,
        createRoleAssignmentRepository(db),
      );
      await expect(
        service.deactivate(actor(), department.id, 1),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        userMessage: message,
        cause: error,
      });
    }),
  );

  it("アカウントの所属部署を確認した直後に無効化が先に確定すると、社員・初期参加・発行監査を残さない", () =>
    withDatabase(env, async (db) => {
      const roles = createRoleAssignmentRepository(db);
      const repository = createAccountRepository(db);
      const deactivate = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        roles,
      );
      const findDepartment = repository.findActiveDepartment.bind(repository);
      const initialMembers = await membersOf(department.dedicatedChannelId);
      const find = vi
        .spyOn(repository, "findActiveDepartment")
        .mockImplementationOnce(async (id) => {
          const known = await findDepartment(id);
          expect(known?.id).toBe(id);
          await deactivate.deactivate(actor(), id, 1);
          return known;
        });
      const create = createAccountService(repository, roles);
      await expect(
        create.create(actor(), request(), { piiKey: newPiiKey() }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        details: { fields: ["departmentId"] },
      });
      expect(find).toHaveBeenCalledOnce();
      expect(await departmentRow(department.id)).toMatchObject({
        is_active: 0,
      });
      expect(
        await env.DB.prepare("SELECT id FROM users WHERE login_id = ?")
          .bind(request().loginId)
          .first(),
      ).toBeNull();
      expect(await membersOf(department.dedicatedChannelId)).toEqual(
        initialMembers,
      );
      expect(
        await env.DB.prepare(
          "SELECT id FROM audit_logs WHERE action = 'account.create' AND actor_id = ?",
        )
          .bind(admin)
          .first(),
      ).toBeNull();
    }));

  it("アカウントの発行が先に確定すると、所属と初期参加を保ち、無効化は 409 になる", () =>
    withDatabase(env, async (db) => {
      const roles = createRoleAssignmentRepository(db);
      const account = createAccountService(createAccountRepository(db), roles);
      const deactivate = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        roles,
      );
      const created = await account.create(actor(), request(), {
        piiKey: newPiiKey(),
      });
      await expect(
        deactivate.deactivate(actor(), department.id, 1),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(await departmentRow(department.id)).toMatchObject({
        is_active: 1,
      });
      expect(await membersOf(department.dedicatedChannelId)).toContain(
        created.id,
      );
      expect(await membersOf(department.announcementChannelId)).toContain(
        created.id,
      );
    }));
});

describe("#154 AC-1 付け替えの認可と競合", () => {
  afterEach(async () => {
    await cleanupCaseTestData();
  });

  it.each([
    {
      change: "資格を失う",
      error: { code: "FORBIDDEN", status: 403 },
      denied: 1,
    },
    {
      change: "版が変わる",
      error: { code: "CONFLICT", status: 409 },
      denied: 0,
    },
  ])(
    "事前の確認の後、書き込みの前に$changeと、$error.statusで何も付け替えず、認可の拒否の監査は$denied件",
    async ({ change, error, denied }) => {
      const destination = await insertDepartmentWithChannels("行き先154c");
      const client = await insertClient("認可の競合154c", { code: "QZE" });
      const requestId = await insertCaseRequest({
        departmentIds: [department.id],
        requestedBy: member,
        clientId: client.id,
        title: "[UNIT_TEST]申請154c",
      });
      const batch = env.DB.batch.bind(env.DB);
      let before: Awaited<ReturnType<typeof requestDepartments>> | undefined;
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        const mutation =
          change === "資格を失う"
            ? env.DB.prepare(
                "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
              ).bind(admin, ROLE_IDS.globalAdmin)
            : env.DB.prepare(
                "UPDATE departments SET version = 4 WHERE id = ?",
              ).bind(department.id);
        await mutation.run();
        before = await requestDepartments(requestId);
        return batch(statements);
      });
      const operator = actor();
      await withDatabase(env, async (db) => {
        const service = createDepartmentDeactivationService(
          createDepartmentDeactivationRepository(db),
          createRoleAssignmentRepository(db),
        );
        const page = await service.reassignmentTargets(
          operator,
          department.id,
          { limit: 20 },
        );
        await expect(
          service.reassign(operator, department.id, {
            toDepartmentId: destination.id,
            version: 1,
            expectedCaseCount: 0,
            expectedRequestCount: 1,
            targetToken: page.targetToken,
            overrides: [],
          }),
        ).rejects.toMatchObject(error);
      });
      expect(await requestDepartments(requestId)).toEqual(before);
      expect(await departmentRow(department.id)).toMatchObject({
        is_active: 1,
      });
      const denials = auditLines
        .map((line) => JSON.parse(line) as { trace_id?: string })
        .filter((line) => line.trace_id === operator.traceId);
      expect(denials).toHaveLength(denied);
      if (denied > 0)
        expect(denials[0]).toMatchObject({
          body: "perm.workspace.create",
          user_id: operator.userId,
          attributes: { log_type: "audit", result: "failure" },
        });
      expect(
        await env.DB.prepare(
          "SELECT id FROM audit_logs WHERE action = 'department.reassign' AND target_id = ?",
        )
          .bind(department.id)
          .first(),
      ).toBeNull();
    },
  );
});

describe("#154 AC-1 付け替えの対象が上限を超える部署", () => {
  afterEach(async () => {
    await cleanupCaseTestData();
  });

  const tooMany = {
    code: "CONFLICT",
    status: 409,
    message:
      "付け替える案件・申請が4000件を超えるため、この部署は付け替えできません",
  };

  /** 案件1件と審査中の申請1件（対象は2件）の部署と、付け替え先を用意する */
  async function prepare() {
    const destination = await insertDepartmentWithChannels("行き先上限154c");
    await makeOwner(
      await insertUser("testuser_154_next", destination.id),
      destination.id,
    );
    const client = await insertClient("上限154c", { code: "QZL" });
    await seedCase({
      n: 1,
      clientId: client.id,
      code: client.code,
      title: "[UNIT_TEST]案件上限154c",
      createdBy: admin,
      departmentIds: [department.id],
    });
    await insertCaseRequest({
      departmentIds: [department.id],
      requestedBy: member,
      clientId: client.id,
      title: "[UNIT_TEST]申請上限154c",
    });
    return destination;
  }

  const written = async () => {
    const tables = [
      "case_departments",
      "case_creation_request_departments",
      "channel_members",
      "notifications",
      "audit_logs",
      "departments",
    ];
    const results = await env.DB.batch(
      tables.map((table) =>
        env.DB.prepare(`SELECT * FROM ${table} ORDER BY rowid`),
      ),
    );
    return results.map((result) => result.results);
  };

  const reassignInput = (toDepartmentId: string, targetToken: string) => ({
    toDepartmentId,
    version: 1,
    expectedCaseCount: 1,
    expectedRequestCount: 1,
    targetToken,
    overrides: [],
  });

  it("上限を超えると、対象の表示も付け替えも理由の分かる409になり、何も書き込まない", async () => {
    const destination = await prepare();
    await withDatabase(env, async (db) => {
      const roles = createRoleAssignmentRepository(db);
      // 照合値が合っていても止まることを確かめるため、照合値は上限内の判定で取る
      const { targetToken } = await createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        roles,
      ).reassignmentTargets(actor(), department.id, { limit: 20 });
      const service = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db, { targetLimit: 1 }),
        roles,
      );
      const before = await written();

      await expect(
        service.reassignmentTargets(actor(), department.id, { limit: 20 }),
      ).rejects.toMatchObject(tooMany);
      await expect(
        service.reassign(
          actor(),
          department.id,
          reassignInput(destination.id, targetToken),
        ),
      ).rejects.toMatchObject(tooMany);

      expect(await written()).toEqual(before);
    });
  });

  it("事前の確認の後、書き込みの直前に対象が上限を超えると、上限を示す409になり、何も書き込まない", async () => {
    const destination = await prepare();
    await withDatabase(env, async (db) => {
      const service = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db, { targetLimit: 2 }),
        createRoleAssignmentRepository(db),
      );
      const page = await service.reassignmentTargets(actor(), department.id, {
        limit: 20,
      });
      const client = await insertClient("上限の直前154c", { code: "QZM" });
      const batch = env.DB.batch.bind(env.DB);
      let before: unknown;
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        await insertCaseRequest({
          departmentIds: [department.id],
          requestedBy: member,
          clientId: client.id,
          title: "[UNIT_TEST]直前の申請154c",
        });
        before = await written();
        return batch(statements);
      });

      await expect(
        service.reassign(
          actor(),
          department.id,
          reassignInput(destination.id, page.targetToken),
        ),
      ).rejects.toMatchObject(tooMany);

      expect(before).toBeDefined();
      expect(await written()).toEqual(before);
    });
  });

  it("上限ちょうどの件数は、対象を表示して付け替えられる", async () => {
    const destination = await prepare();
    await withDatabase(env, async (db) => {
      const service = createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db, { targetLimit: 2 }),
        createRoleAssignmentRepository(db),
      );
      const page = await service.reassignmentTargets(actor(), department.id, {
        limit: 20,
      });
      expect(page.items).toHaveLength(2);
      await expect(
        service.reassign(
          actor(),
          department.id,
          reassignInput(destination.id, page.targetToken),
        ),
      ).resolves.toMatchObject({ caseCount: 1, requestCount: 1 });
    });
  });
});

describe("#154 AC-1 付け替えの対象一覧の大きさ", () => {
  afterEach(async () => {
    await cleanupCaseTestData();
  });

  // 1件ずつの値は正しいが、1ページ分を1つの値にまとめると D1 の 2MB を超える量
  const DEPARTMENTS = 150;
  const REQUESTS = 101;

  async function seedLargePage() {
    await env.DB.batch(
      Array.from({ length: DEPARTMENTS }, (_, index) => {
        const name = `[UNIT_TEST]大量${"部".repeat(34)}${String(index).padStart(3, "0")}`;
        return env.DB.prepare(
          "INSERT INTO departments (id, name, name_normalized, is_active, created_at) VALUES (?, ?, ?, 1, ?)",
        ).bind(testId(`D154${index}`), name, name.toLowerCase(), "2026-12-14");
      }),
    );
    const client = await insertClient("大量154c", { code: "QZN" });
    for (let index = 0; index < REQUESTS; index += 1)
      await insertCaseRequest({
        departmentIds: [department.id],
        requestedBy: member,
        clientId: client.id,
        title: "[UNIT_TEST]大量の申請154c",
      });
    await env.DB.prepare(
      `INSERT INTO case_creation_request_departments (request_id, department_id)
       SELECT r.id, d.id FROM case_creation_requests r, departments d
       WHERE r.title = '[UNIT_TEST]大量の申請154c' AND d.name LIKE '[UNIT_TEST]大量%'`,
    ).run();
  }

  it("上限の内側では担当部署を欠かさず返し、上限を超えると理由の分かる409になる", async () => {
    await seedLargePage();
    await withDatabase(env, async (db) => {
      const roles = createRoleAssignmentRepository(db);
      const page = await createDepartmentDeactivationService(
        createDepartmentDeactivationRepository(db),
        roles,
      ).reassignmentTargets(actor(), department.id, { limit: 100 });
      expect(page.items).toHaveLength(100);
      expect(page.nextCursor).not.toBeNull();
      for (const item of page.items)
        expect(item.departments).toHaveLength(DEPARTMENTS + 1);
      expect(
        new TextEncoder().encode(JSON.stringify(page.items)).length,
      ).toBeGreaterThan(2_000_000);

      await expect(
        createDepartmentDeactivationService(
          createDepartmentDeactivationRepository(db, { targetLimit: 1 }),
          roles,
        ).reassignmentTargets(actor(), department.id, { limit: 100 }),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        message:
          "付け替える案件・申請が4000件を超えるため、この部署は付け替えできません",
      });
    });
  }, 60_000);
});
