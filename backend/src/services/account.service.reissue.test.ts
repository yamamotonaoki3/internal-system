import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AccountStateChangedError,
  withAccounts,
} from "../db/account.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import * as password from "../lib/password";
import * as policy from "../lib/password-policy";
import { ROLE_IDS } from "../lib/permissions";
import { createAccountService } from "./account.service";

const now = new Date("2026-12-08T01:00:00.000Z");
const target = {
  isActive: true,
  loginId: "testuser_127_svc_target",
  displayName: "[UNIT_TEST]127 target",
  credentialStamp: "unit-127-previous-hash",
};
const targetId = "01JTEST127SVCTARGET0000001";
const actor = {
  userId: "01JTEST127SVCADMIN00000001",
  sessionId: "unit-127-session",
  reauthenticatedAt: "2026-12-08T00:59:00.000Z",
  traceId: "unit-auth-127-service",
};
function generatedPassword() {
  return vi
    .spyOn(policy, "generateAllowedPassword")
    .mockReturnValue("FAKE_SECRET_FOR_TEST_127_GENERATED");
}

function hashedPassword() {
  return vi
    .spyOn(password, "hashPassword")
    .mockResolvedValue("unit-127-new-hash");
}

function setup(
  options: { state?: typeof target | null; admin?: boolean } = {},
) {
  return withAccounts(env, async (repository) => {
    const findReissueState = vi.fn(async () =>
      options.state === undefined ? target : options.state,
    );
    const reissuePassword = vi.fn<typeof repository.reissuePassword>(
      async () => undefined,
    );
    const isSessionActive = vi.fn(async () => true);
    const roles: RoleAssignmentRepository = {
      async findByUserId() {
        return {
          user: { isActive: true },
          assignments:
            options.admin === false
              ? []
              : [
                  {
                    roleId: ROLE_IDS.globalAdmin,
                    scopeType: "company",
                    departmentId: null,
                  },
                ],
        };
      },
    };
    const service = createAccountService(
      { ...repository, findReissueState, reissuePassword, isSessionActive },
      roles,
    );
    return { service, findReissueState, reissuePassword, isSessionActive };
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  generatedPassword();
  hashedPassword();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([
  {
    state: null,
    admin: false,
    own: true,
    at: null,
    status: 404,
    code: "NOT_FOUND",
  },
  {
    state: { ...target, isActive: false },
    admin: false,
    own: true,
    at: null,
    status: 403,
    code: "FORBIDDEN",
  },
  {
    state: { ...target, isActive: false },
    admin: true,
    own: true,
    at: null,
    status: 422,
    code: "VALIDATION_ERROR",
  },
  {
    state: { ...target, isActive: false },
    admin: true,
    own: false,
    at: null,
    status: 403,
    code: "REAUTH_REQUIRED",
  },
  {
    state: { ...target, isActive: false },
    admin: true,
    own: false,
    at: actor.reauthenticatedAt,
    status: 409,
    code: "CONFLICT",
  },
])(
  "#127 AC-1b・1c: 判定が重なる場合は先の $code ($status) を返す",
  async ({ state, admin, own, at, status, code }) => {
    const generated = generatedPassword();
    const hashed = hashedPassword();
    const { service, reissuePassword } = await setup({ state, admin });
    await expect(
      service.reissuePassword(
        {
          ...actor,
          userId: own ? targetId : actor.userId,
          reauthenticatedAt: at,
        },
        targetId,
      ),
    ).rejects.toMatchObject({
      status,
      code,
      ...(status === 409 && { details: { reason: "inactive" } }),
    });
    expect(generated).not.toHaveBeenCalled();
    expect(hashed).not.toHaveBeenCalled();
    expect(reissuePassword).not.toHaveBeenCalled();
  },
);

it("#127 AC-1e: 判定で読んだ社員IDと表示名を使い、生成の上限で503を返す", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const generated = generatedPassword();
  const hashed = hashedPassword();
  generated.mockImplementationOnce(() => {
    throw new policy.PasswordGenerationExhaustedError();
  });
  const { service, reissuePassword } = await setup();
  await expect(service.reissuePassword(actor, targetId)).rejects.toMatchObject({
    status: 503,
    code: "SERVICE_UNAVAILABLE",
  });
  expect(generated.mock.calls[0]?.[0]).toMatchObject({
    loginId: target.loginId,
    displayName: target.displayName,
  });
  expect(hashed).not.toHaveBeenCalled();
  expect(reissuePassword).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(log.mock.calls).includes(target.loginId)).toBe(false);
  expect(JSON.stringify(log.mock.calls).includes("FAKE_SECRET_FOR_TEST")).toBe(
    false,
  );
});

it("#127 AC-1g: 生成前の照合値とハッシュ計算後の時刻を確定に使う", async () => {
  const completed = new Date(now.getTime() + 5_000);
  const generated = generatedPassword();
  hashedPassword().mockImplementationOnce(async () => {
    vi.setSystemTime(completed);
    return "unit-127-new-hash";
  });
  const { service, reissuePassword, findReissueState } = await setup();
  const result = await service.reissuePassword(actor, targetId);
  expect(result.id).toBe(targetId);
  expect(result.initialPassword === "FAKE_SECRET_FOR_TEST_127_GENERATED").toBe(
    true,
  );
  expect(findReissueState.mock.invocationCallOrder[0]).toBeLessThan(
    generated.mock.invocationCallOrder[0] ?? 0,
  );
  expect(reissuePassword).toHaveBeenCalledWith({
    targetId,
    actorId: actor.userId,
    actorSessionId: actor.sessionId,
    expectedCredentialStamp: target.credentialStamp,
    expectedDisplayName: target.displayName,
    passwordHash: "unit-127-new-hash",
    now: completed,
    traceId: actor.traceId,
  });
});

it.each([
  { session: false, next: null, status: 401, code: "UNAUTHENTICATED" },
  { session: true, next: null, status: 404, code: "NOT_FOUND" },
  {
    session: true,
    next: { ...target, isActive: false },
    status: 409,
    code: "CONFLICT",
    reason: "inactive",
  },
  {
    session: true,
    next: target,
    status: 409,
    code: "CONFLICT",
    reason: "target_changed",
  },
])(
  "#127 AC-1g: 確定に失敗した後の読み直しで $code ($reason) を返す",
  async ({ session, next, status, code, reason }) => {
    const { service, reissuePassword, isSessionActive, findReissueState } =
      await setup();
    const rechecked = new Date(now.getTime() + 10_000);
    reissuePassword.mockImplementationOnce(async () => {
      vi.setSystemTime(rechecked);
      throw new AccountStateChangedError();
    });
    isSessionActive.mockResolvedValue(session);
    findReissueState.mockResolvedValueOnce(target).mockResolvedValueOnce(next);
    await expect(
      service.reissuePassword(actor, targetId),
    ).rejects.toMatchObject({
      status,
      code,
      ...(reason !== undefined && { details: { reason } }),
    });
    expect(isSessionActive).toHaveBeenCalledWith({
      sessionId: actor.sessionId,
      userId: actor.userId,
      now: rechecked,
    });
    expect(findReissueState).toHaveBeenCalledTimes(session ? 2 : 1);
  },
);

it("#127 AC-1g: 知らない保存エラーは呼び出し元へ伝える", async () => {
  const { service, reissuePassword, isSessionActive } = await setup();
  const error = new Error("unit-127-db-unavailable");
  reissuePassword.mockRejectedValueOnce(error);
  await expect(service.reissuePassword(actor, targetId)).rejects.toBe(error);
  expect(isSessionActive).not.toHaveBeenCalled();
});
