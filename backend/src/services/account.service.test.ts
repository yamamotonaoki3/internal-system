// #199 AC-1〜AC-3・AC-5: アカウントの Service（account.service.ts）の単体テスト。Repository はスタブにする。
// 認可が先に評価されること、部署の確認、409 への変換、Repository に平文を渡さないことを確かめる。
import { describe, expect, it, vi } from "vitest";
import { SCRYPT_TEST_TIMEOUT_MS } from "../../test/auth-fixtures";
import { newPiiKey } from "../../test/random-secrets";
import {
  AccountConflictError,
  CompanyGeneralChannelMissingError,
  type AccountCreateInput,
  type AccountRepository,
} from "../db/account.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { decryptLegalName } from "../lib/pii-crypto";
import { verifyPassword } from "../lib/password";
import { ROLE_IDS } from "../lib/permissions";
import { createAccountService } from "./account.service";

const DEPT = "01JTESTDEPT000000000000001";
const actor = { userId: "testuser_199_admin", traceId: "unit-auth-199-svc" };
const input = {
  loginId: "testuser_199_new",
  legalName: "テスト太郎",
  // 本名と別の値にし、Repository への入力に本名の平文が含まれないことを確かめる
  displayName: "テスト表示",
  email: "testuser_199_new@example.com",
  emailConfirmed: true as const,
  departmentId: DEPT,
};

function roles(
  roleId: string,
  scopeType: "company" | "department" = "company",
): RoleAssignmentRepository {
  return {
    async findByUserId() {
      return {
        user: { isActive: true },
        assignments: [
          {
            roleId,
            scopeType,
            departmentId: scopeType === "company" ? null : DEPT,
          },
        ],
      };
    },
  };
}

function stub(overrides: Partial<AccountRepository> = {}) {
  const created: AccountCreateInput[] = [];
  const repository = {
    findActiveDepartment: vi.fn(async () => ({ id: DEPT, name: "テスト部" })),
    listActiveDepartments: vi.fn(async () => [{ id: DEPT, name: "テスト部" }]),
    createAccount: vi.fn(async (value: AccountCreateInput) => {
      created.push(value);
    }),
    listAdmin: vi.fn(async () => ({ items: [], nextCursor: null })),
    ...overrides,
  } as unknown as AccountRepository;
  return { repository, created };
}

it("#463 AC-2: 認可を完了してから、一覧の絞り込み条件を変えずにRepositoryに渡す", async () => {
  const permission = roles(ROLE_IDS.globalAdmin);
  const checked = vi.spyOn(permission, "findByUserId");
  const { repository } = stub();
  const list = vi.spyOn(repository, "listAdmin");
  const service = createAccountService(repository, permission);
  const options = {
    limit: 2,
    q: "463",
    departmentId: null,
    state: "inactive",
  } as const;
  expect(await service.listAdmin(actor, options)).toEqual({
    items: [],
    nextCursor: null,
  });
  expect(checked).toHaveBeenCalledExactlyOnceWith(actor.userId);
  expect(list).toHaveBeenCalledExactlyOnceWith(options);
  expect(checked).toHaveBeenCalledBefore(list);
});

describe(
  "#199 アカウントの Service",
  { timeout: SCRYPT_TEST_TIMEOUT_MS },
  () => {
    it.each<[string, string, "company" | "department"]>([
      ["一般社員", ROLE_IDS.member, "company"],
      ["部署オーナー", ROLE_IDS.owner, "department"],
    ])(
      "#199 AC-1: %sは FORBIDDEN で、部署の確認も保存もしない",
      async (_l, roleId, scope) => {
        vi.spyOn(console, "log").mockImplementation(() => {});
        const { repository } = stub();
        const service = createAccountService(repository, roles(roleId, scope));
        await expect(
          service.create(actor, input, { piiKey: newPiiKey() }),
        ).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
        await expect(
          service.listAdmin(actor, { limit: 20 }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(service.departmentOptions(actor)).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(repository.findActiveDepartment).not.toHaveBeenCalled();
        expect(repository.createAccount).not.toHaveBeenCalled();
        expect(repository.listAdmin).not.toHaveBeenCalled();
        expect(repository.listActiveDepartments).not.toHaveBeenCalled();
        vi.restoreAllMocks();
      },
    );

    it("#199 AC-1: 拒否は監査ログに、要求の traceId・操作者・会社範囲（company）で残る", async () => {
      const lines: string[] = [];
      vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      });
      try {
        const { repository } = stub();
        const service = createAccountService(
          repository,
          roles(ROLE_IDS.member),
        );
        await expect(
          service.create(actor, input, { piiKey: newPiiKey() }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        const audits = lines
          .filter((l) => l.startsWith("{"))
          .map(
            (l) =>
              JSON.parse(l) as {
                body: string;
                trace_id?: string;
                user_id?: string;
                attributes: Record<string, unknown>;
              },
          )
          .filter((l) => l.attributes.log_type === "audit");
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
          body: "perm.account.create",
          trace_id: actor.traceId,
          user_id: actor.userId,
          attributes: { target: "company", result: "failure" },
        });
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("#199 AC-1（V-12）: 有効な部署が見つからなければ 422（fields: departmentId）で保存しない", async () => {
      const { repository } = stub({
        findActiveDepartment: vi.fn(async () => null),
      } as Partial<AccountRepository>);
      const service = createAccountService(
        repository,
        roles(ROLE_IDS.globalAdmin),
      );
      await expect(
        service.create(actor, input, { piiKey: newPiiKey() }),
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        status: 422,
        userMessage: "入力内容を確かめてください",
        details: { fields: ["departmentId"] },
      });
      expect(repository.createAccount).not.toHaveBeenCalled();
    });

    it("#199 AC-3: Repository へはハッシュと暗号文だけを渡し、確認者は操作者、応答に初期パスワードを一度だけ含める", async () => {
      const piiKey = newPiiKey();
      const { repository, created } = stub();
      const service = createAccountService(
        repository,
        roles(ROLE_IDS.globalAdmin),
      );
      const result = await service.create(actor, input, { piiKey });
      expect(created).toHaveLength(1);
      const saved = created[0] as AccountCreateInput;
      expect(saved.actorId).toBe(actor.userId);
      expect(saved.traceId).toBe(actor.traceId);
      expect(saved.departmentId).toBe(DEPT);
      expect(JSON.stringify(saved)).not.toContain(result.initialPassword);
      expect(JSON.stringify(saved)).not.toContain("テスト太郎");
      expect(saved.legalNameEncrypted).not.toContain("テスト太郎");
      expect(
        await verifyPassword(result.initialPassword, saved.passwordHash),
      ).toBe(true);
      expect(
        await decryptLegalName(saved.legalNameEncrypted, piiKey, saved.id),
      ).toBe("テスト太郎");
      expect(result).toMatchObject({
        id: saved.id,
        loginId: input.loginId,
        displayName: "テスト表示",
        departmentId: DEPT,
        mustChangePassword: true,
      });
      expect(result).not.toHaveProperty("legalName");
      expect(result).not.toHaveProperty("email");
    });

    it.each([
      ["login_id", "そのユーザーIDはすでに使われています"],
      ["email", "そのメールアドレスはすでに使われています"],
    ] as const)(
      "#199 AC-2: Repository の AccountConflictError(%s) は 409 CONFLICT になり、どの項目かを案内し、入力値を含めず、原因を cause に残す",
      async (reason, message) => {
        const conflict = new AccountConflictError(reason);
        const { repository } = stub({
          createAccount: vi.fn(async () => {
            throw conflict;
          }),
        } as Partial<AccountRepository>);
        const service = createAccountService(
          repository,
          roles(ROLE_IDS.globalAdmin),
        );
        const error = await service
          .create(actor, input, { piiKey: newPiiKey() })
          .catch((e: unknown) => e);
        expect(error).toMatchObject({
          code: "CONFLICT",
          status: 409,
          userMessage: message,
        });
        expect((error as Error).cause).toBe(conflict);
        const text = JSON.stringify(error) + String((error as Error).message);
        expect(text).not.toContain(input.loginId);
        expect(text).not.toContain(input.email);
      },
    );

    it.each([
      ["login_id", "loginId", "そのユーザーIDはすでに使われています"],
      ["email", "email", "そのメールアドレスはすでに使われています"],
    ] as const)(
      "#464 AC-3: %s の競合は欄の名前だけを追加し、文言と原因を保つ",
      async (reason, field, userMessage) => {
        const cause = new AccountConflictError(reason);
        const { repository } = stub({
          createAccount: vi.fn(async () => {
            throw cause;
          }),
        } as Partial<AccountRepository>);
        const service = createAccountService(
          repository,
          roles(ROLE_IDS.globalAdmin),
        );
        const error = await service
          .create(actor, input, { piiKey: newPiiKey() })
          .catch((error: unknown) => error);
        expect(error).toMatchObject({
          code: "CONFLICT",
          status: 409,
          userMessage,
          details: { fields: [field] },
          cause,
        });
        const serialized = JSON.stringify(error);
        expect(serialized).not.toContain(input.loginId);
        expect(serialized).not.toContain(input.email);
      },
    );

    it("#200 AC-1（Q-5・計画レビュー 応答コードの確定）: 全社連絡がないとき（CompanyGeneralChannelMissingError）は 503 SERVICE_UNAVAILABLE と決めた文言になり、原因を cause に残し、入力値を含めず、logger.error に記録する", async () => {
      const lines: string[] = [];
      const capture = (...args: unknown[]) => {
        lines.push(args.map(String).join(" "));
      };
      vi.spyOn(console, "log").mockImplementation(capture);
      vi.spyOn(console, "warn").mockImplementation(capture);
      vi.spyOn(console, "error").mockImplementation(capture);
      try {
        const missing = new CompanyGeneralChannelMissingError();
        const { repository } = stub({
          createAccount: vi.fn(async () => {
            throw missing;
          }),
        } as Partial<AccountRepository>);
        const service = createAccountService(
          repository,
          roles(ROLE_IDS.globalAdmin),
        );
        const error = await service
          .create(actor, input, { piiKey: newPiiKey() })
          .catch((e: unknown) => e);
        expect(error).toMatchObject({
          code: "SERVICE_UNAVAILABLE",
          status: 503,
          userMessage:
            "初期チャンネルが準備されていないため、アカウントを発行できません。システム管理者へ連絡してください。",
        });
        expect((error as Error).cause).toBe(missing);
        const text = JSON.stringify(error) + String((error as Error).message);
        expect(text).not.toContain(input.loginId);
        expect(text).not.toContain(input.email);
        // 運用担当者が気づけるよう、エラーとして記録する（個人情報は出さない）
        const errorLines = lines.filter((l) => l.startsWith("{"));
        expect(errorLines.length).toBeGreaterThan(0);
        expect(
          errorLines.some((l) => /"severity_text":\s*"ERROR"/.test(l)),
        ).toBe(true);
        for (const line of lines) {
          expect(line).not.toContain(input.loginId);
          expect(line).not.toContain(input.email);
          expect(line).not.toContain("テスト太郎");
        }
      } finally {
        vi.restoreAllMocks();
      }
    });

    it("#199 AC-2: 競合以外の Repository の失敗は、そのまま呼び出し元へ伝える（409にしない）", async () => {
      const failure = new Error("unit test failure");
      const { repository } = stub({
        createAccount: vi.fn(async () => {
          throw failure;
        }),
      } as Partial<AccountRepository>);
      const service = createAccountService(
        repository,
        roles(ROLE_IDS.globalAdmin),
      );
      const error = await service
        .create(actor, input, { piiKey: newPiiKey() })
        .catch((e: unknown) => e);
      expect(error).not.toMatchObject({ code: "CONFLICT" });
    });
  },
);
