import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AccountConflictError,
  AccountStateChangedError,
  withAccounts,
  type AccountInfoState,
} from "../db/account.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { ROLE_IDS } from "../lib/permissions";
import { createAccountService } from "./account.service";

const target = {
  id: "testuser_info_target",
  isActive: false,
  email: "testuser_info_target@example.com",
  jobTitle: "最初の役職",
  extension: null,
};
const active = { ...target, isActive: true };
const actor = () => ({
  userId: "testuser_info_admin",
  traceId: "unit-221-info",
  reauthenticatedAt: new Date().toISOString(),
});

function setup(states: (AccountInfoState | null)[], authorized = true) {
  const findInfoState = vi.fn(async () => states.shift() ?? null);
  const updateInfo = vi.fn(async () => undefined);
  const roleRepository: RoleAssignmentRepository = {
    async findByUserId() {
      return {
        user: { isActive: true },
        assignments: authorized
          ? [
              {
                roleId: ROLE_IDS.globalAdmin,
                scopeType: "company",
                departmentId: null,
              },
            ]
          : [],
      };
    },
  };
  return withAccounts(env, async (repo) => ({
    service: createAccountService(
      { ...repo, findInfoState, updateInfo },
      roleRepository,
    ),
    findInfoState,
    updateInfo,
  }));
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("#221 社員情報の保存の判定", () => {
  it.each([
    [
      null,
      false,
      false,
      { jobTitle: target.jobTitle },
      { code: "NOT_FOUND", status: 404 },
    ],
    [
      target,
      false,
      false,
      { jobTitle: target.jobTitle },
      { code: "FORBIDDEN", status: 403 },
    ],
    [
      target,
      true,
      false,
      { jobTitle: target.jobTitle },
      {
        code: "VALIDATION_ERROR",
        status: 422,
        details: { fields: ["jobTitle"] },
      },
    ],
    [
      target,
      true,
      false,
      { extension: "123" },
      { code: "REAUTH_REQUIRED", status: 403 },
    ],
    [
      target,
      true,
      true,
      { extension: "123" },
      { code: "CONFLICT", status: 409, details: { reason: "inactive" } },
    ],
  ] as const)(
    "#221 AC-1 T-19: 対象・権限・差分・再認証・有効性を順に判定する (%4j)",
    async (state, authorized, reauthenticated, change, expected) => {
      const { service, updateInfo } = await setup([state], authorized);
      const context = actor();
      await expect(
        service.updateInfo(
          {
            ...context,
            reauthenticatedAt: reauthenticated
              ? context.reauthenticatedAt
              : null,
          },
          target.id,
          change,
        ),
      ).rejects.toMatchObject(expected);
      expect(updateInfo).not.toHaveBeenCalled();
    },
  );

  it("#221 AC-1e T-20: 無効化と重なったら読み直して 409 を返す", async () => {
    const { service, updateInfo, findInfoState } = await setup([
      active,
      target,
    ]);
    updateInfo.mockRejectedValueOnce(new AccountStateChangedError());
    await expect(
      service.updateInfo(actor(), target.id, { extension: "123" }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      details: { reason: "inactive" },
    });
    expect(findInfoState).toHaveBeenCalledTimes(2);
    expect(updateInfo).toHaveBeenCalledTimes(1);
  });

  it("#221 AC-1 T-20: 読み直しても原因が分からなければ元のエラーを伝える", async () => {
    const { service, updateInfo } = await setup([active, active]);
    const original = new AccountStateChangedError();
    updateInfo.mockRejectedValueOnce(original);
    await expect(
      service.updateInfo(actor(), target.id, { extension: "123" }),
    ).rejects.toBe(original);
    expect(updateInfo).toHaveBeenCalledTimes(1);
  });

  it("#221 AC-1b T-22: 要求の項目と読み取りで差があった項目は別々に渡す", async () => {
    const { service, updateInfo } = await setup([active]);
    const principal = actor();
    const input = { email: active.email, extension: "123", jobTitle: null };
    await service.updateInfo(principal, target.id, input);
    expect(updateInfo).toHaveBeenCalledExactlyOnceWith({
      targetId: target.id,
      actorId: principal.userId,
      traceId: principal.traceId,
      now: expect.any(String),
      changes: input,
      changedFields: ["extension", "jobTitle"],
    });
  });

  it("#221 AC-1b T-11: 他の一意制約のエラーや未知のエラーをメールの重複に変えずに伝える", async () => {
    const { service, updateInfo } = await setup([active, active]);
    for (const error of [
      new AccountConflictError("login_id"),
      new Error("テスト用の保存エラー"),
    ]) {
      updateInfo.mockRejectedValueOnce(error);
      await expect(
        service.updateInfo(actor(), target.id, { extension: "123" }),
      ).rejects.toBe(error);
    }
  });
});
