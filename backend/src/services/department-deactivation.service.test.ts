import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupAuthTestData } from "../../test/auth-fixtures";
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
  it("Service が許可した直後に資格を失ったとき、条件や件数は返さず拒否を監査する", () =>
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
        service.status(operator, department.id),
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
    }));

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
