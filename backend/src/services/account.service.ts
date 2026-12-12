// Service：アカウントの個別発行と管理者用の一覧。HTTP（Hono）も DB のライブラリも知らない。
// 処理の順序：認可（全体管理者だけ）→ 部署の確認（422）→ 初期パスワードと本名の保護 → 保存 → 重複は 409。
// 初期パスワードは、ハッシュにしたものだけを保存する。平文は呼び出し元への戻り値にだけ入れ、ログ・監査・エラーには入れない。
// 無効化・再有効化・部署異動（#128）の判定の順：404 → 403 → 422 → 再認証 → 409。書き込みの前提が崩れたら、同じ判定を読み直して理由を決める。
import {
  ACCOUNT_INFO_FIELDS,
  AccountConflictError,
  AccountDepartmentUnavailableError,
  AccountStateChangedError,
  CompanyGeneralChannelMissingError,
  withAccounts,
  type AccountConflictReason,
  type AccountInfoChanges,
  type AccountListOptions,
  type AccountRepository,
} from "../db/account.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { generateInitialPassword, hashPassword } from "../lib/password";
import {
  generateAllowedPassword,
  PasswordGenerationExhaustedError,
} from "../lib/password-policy";
import type { Permission } from "../lib/permissions";
import { encryptLegalName } from "../lib/pii-crypto";
import { newUlid } from "../lib/ulid";
import { createAppAuthorizer } from "./authorizer";
import { BUSY_MESSAGE, MAX_ID_RETRIES } from "./case-todo.service";
import { assertRecentReauth } from "./credentials.service";

export type AccountActor = { userId: string; traceId: string };

function invalidAccountDepartment(cause?: unknown): AppError {
  return new AppError(
    "VALIDATION_ERROR",
    "入力内容を確かめてください",
    { fields: ["departmentId"] },
    { cause },
  );
}

/** 無効化・再有効化の操作者。再認証の時刻をセッションから受け取る */
export type AccountLifecycleActor = AccountActor & {
  reauthenticatedAt: string | null;
};

export type AccountReactivated = {
  id: string;
  /** 一度だけ画面に表示する。保存しない */
  initialPassword: string;
};

export type AccountReissueActor = AccountLifecycleActor & { sessionId: string };

export type AccountPasswordReissued = {
  id: string;
  /** 一度だけ画面に表示する。保存しない */
  initialPassword: string;
};

const REISSUE_CONFLICT_MESSAGES = {
  inactive:
    "無効なアカウントのパスワードは再発行できません。再有効化すると一時パスワードが発行されます",
  target_changed:
    "この社員の情報が、操作の途中で変わりました。一覧を読み込み直して、もう一度お試しください",
} as const;

function reissueConflict(
  reason: keyof typeof REISSUE_CONFLICT_MESSAGES,
): AppError {
  return new AppError("CONFLICT", REISSUE_CONFLICT_MESSAGES[reason], {
    reason,
  });
}

type LifecycleConflictReason =
  | "already_inactive"
  | "global_admin"
  | "department_owner"
  | "case_handover_required"
  | "already_active";

type TransferConflictReason = "inactive" | "department_owner";

const TRANSFER_CONFLICT_MESSAGES: Record<TransferConflictReason, string> = {
  inactive: "無効な社員は異動できません",
  department_owner:
    "この社員は部署のオーナーです。先にオーナーを交代してください",
};

function transferConflict(reason: TransferConflictReason): AppError {
  return new AppError("CONFLICT", TRANSFER_CONFLICT_MESSAGES[reason], {
    reason,
  });
}

const LIFECYCLE_CONFLICT_MESSAGES: Record<LifecycleConflictReason, string> = {
  already_inactive: "このアカウントはすでに無効です",
  global_admin: "全体管理者は、後任へ引き継ぐまで無効化できません",
  department_owner:
    "部署のオーナーは、先にオーナーを交代してから無効化してください",
  case_handover_required:
    "この社員が唯一の有効な参加者になっている進行中の案件があるため、無効化できません",
  already_active: "このアカウントはすでに有効です",
};

function lifecycleConflict(reason: LifecycleConflictReason): AppError {
  return new AppError("CONFLICT", LIFECYCLE_CONFLICT_MESSAGES[reason], {
    reason,
  });
}

/**
 * 書き込む。前提が崩れていたら（AccountStateChangedError）、最初と同じ判定で事実を読み直して理由を返す。
 * どの理由にも当たらなければ、成功にせず元のエラーを投げる。それ以外のエラーは、そのまま伝える。
 */
async function writeWithRecheck(
  decide: () => Promise<unknown>,
  write: () => Promise<void>,
): Promise<void> {
  try {
    await write();
  } catch (error) {
    if (!(error instanceof AccountStateChangedError)) throw error;
    await decide();
    throw error;
  }
}

export type AccountCreateRequest = {
  loginId: string;
  legalName: string;
  displayName: string;
  email: string;
  extension?: string | undefined;
  jobTitle?: string | undefined;
  departmentId: string;
};

export type AccountCreated = {
  id: string;
  loginId: string;
  displayName: string;
  departmentId: string;
  mustChangePassword: true;
  createdAt: string;
  /** 一度だけ画面に表示する。保存しない */
  initialPassword: string;
};

// 重複した値は書かない（どの項目かだけを伝える）
const CONFLICT_MESSAGES: Record<AccountConflictReason, string> = {
  login_id: "そのユーザーIDはすでに使われています",
  email: "そのメールアドレスはすでに使われています",
};
const CONFLICT_FIELDS = {
  login_id: "loginId",
  email: "email",
} as const satisfies Record<AccountConflictReason, "loginId" | "email">;

const COMPANY_GENERAL_MISSING_MESSAGE =
  "初期チャンネルが準備されていないため、アカウントを発行できません。システム管理者へ連絡してください。";

export function withAccountService<T>(
  env: Env,
  run: (service: ReturnType<typeof createAccountService>) => Promise<T>,
): Promise<T> {
  return withAccounts(env, (repository, roles) =>
    run(createAccountService(repository, roles)),
  );
}

export function createAccountService(
  repository: AccountRepository,
  roles: RoleAssignmentRepository,
) {
  async function authorizeFor(
    actor: AccountActor,
    permission: Permission,
  ): Promise<void> {
    const logger = createLogger({
      traceId: actor.traceId,
      userId: actor.userId,
    });
    await createAppAuthorizer(roles, { logger }).authorize(
      { userId: actor.userId },
      permission,
      { type: "company" },
    );
  }

  const authorize = (actor: AccountActor) =>
    authorizeFor(actor, "perm.account.create");

  async function findTarget(targetId: string) {
    const target = await repository.findAccountState(targetId);
    if (target === null) {
      throw new AppError("NOT_FOUND", "アカウントが見つかりません");
    }
    return target;
  }

  /** 無効化の判定（最初と、前提が崩れた後の読み直しで同じものを使う） */
  async function decideDeactivation(
    actor: AccountLifecycleActor,
    targetId: string,
  ): Promise<void> {
    const target = await findTarget(targetId);
    await authorizeFor(actor, "perm.account.deactivate");
    if (target.id === actor.userId) {
      throw new AppError(
        "VALIDATION_ERROR",
        "自分のアカウントは無効化できません",
      );
    }
    assertRecentReauth(actor.reauthenticatedAt);
    if (!target.isActive) throw lifecycleConflict("already_inactive");
    if (target.isGlobalAdmin) throw lifecycleConflict("global_admin");
    if (target.isDepartmentOwner) throw lifecycleConflict("department_owner");
    if (target.isSoleActiveCaseParticipant)
      throw lifecycleConflict("case_handover_required");
  }

  /** 再有効化の判定（最初と、前提が崩れた後の読み直しで同じものを使う） */
  async function decideReactivation(
    actor: AccountLifecycleActor,
    targetId: string,
    departmentId: string,
  ): Promise<void> {
    const target = await findTarget(targetId);
    await authorizeFor(actor, "perm.account.reactivate");
    const department = await repository.findActiveDepartment(departmentId);
    if (department === null) {
      throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
        fields: ["departmentId"],
      });
    }
    assertRecentReauth(actor.reauthenticatedAt);
    if (target.isActive) throw lifecycleConflict("already_active");
  }

  /** 生成の前と確定できなかったときに、同じ順で対象の状態を確かめる。 */
  async function decidePasswordReissue(
    actor: AccountReissueActor,
    targetId: string,
  ) {
    const target = await repository.findReissueState(targetId);
    if (target === null) {
      throw new AppError("NOT_FOUND", "アカウントが見つかりません");
    }
    await authorizeFor(actor, "perm.password.reissue");
    if (targetId === actor.userId) {
      throw new AppError(
        "VALIDATION_ERROR",
        "自分のパスワードは、ここでは再発行できません。プロフィールから変更してください",
      );
    }
    assertRecentReauth(actor.reauthenticatedAt);
    if (!target.isActive) throw reissueConflict("inactive");
    return target;
  }

  /** 異動の判定（最初と、前提が崩れた後の読み直しで同じものを使う）。異動元の部署を返す */
  async function decideTransfer(
    actor: AccountLifecycleActor,
    targetId: string,
    toDepartmentId: string,
  ): Promise<string> {
    const target = await repository.findTransferState(targetId);
    if (target === null) {
      throw new AppError("NOT_FOUND", "アカウントが見つかりません");
    }
    await authorizeFor(actor, "perm.employee.info.edit");
    const department = await repository.findActiveDepartment(toDepartmentId);
    if (department === null) {
      throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
        fields: ["departmentId"],
      });
    }
    if (target.departmentId === toDepartmentId) {
      throw new AppError("VALIDATION_ERROR", "今と同じ部署には異動できません", {
        fields: ["departmentId"],
      });
    }
    assertRecentReauth(actor.reauthenticatedAt);
    if (!target.isActive || target.departmentId === null) {
      throw transferConflict("inactive");
    }
    if (target.ownedDepartmentIds.includes(target.departmentId)) {
      throw transferConflict("department_owner");
    }
    return target.departmentId;
  }

  async function decideInfoChange(
    actor: AccountLifecycleActor,
    targetId: string,
    changes: AccountInfoChanges,
  ) {
    const target = await repository.findInfoState(targetId);
    if (target === null) {
      throw new AppError("NOT_FOUND", "アカウントが見つかりません");
    }
    await authorizeFor(actor, "perm.employee.info.edit");
    const requested = ACCOUNT_INFO_FIELDS.filter(
      (field) => changes[field] !== undefined,
    );
    const changedFields = requested.filter(
      (field) => changes[field] !== target[field],
    );
    if (changedFields.length === 0) {
      throw new AppError("VALIDATION_ERROR", "変更された項目がありません", {
        fields: requested,
      });
    }
    assertRecentReauth(actor.reauthenticatedAt);
    if (!target.isActive) {
      throw new AppError("CONFLICT", "無効な社員の情報は変更できません", {
        reason: "inactive",
      });
    }
    return changedFields;
  }

  return {
    /** 管理者かどうかだけを確かめる（入力の検証より前に、Controller が呼ぶ） */
    authorize,
    async create(
      actor: AccountActor,
      input: AccountCreateRequest,
      secrets: { piiKey: string },
    ): Promise<AccountCreated> {
      await authorize(actor);
      const department = await repository.findActiveDepartment(
        input.departmentId,
      );
      if (department === null) throw invalidAccountDepartment();

      const id = newUlid();
      const initialPassword = generateInitialPassword();
      const now = new Date().toISOString();
      const [passwordHash, legalNameEncrypted] = await Promise.all([
        hashPassword(initialPassword),
        encryptLegalName(input.legalName, secrets.piiKey, id),
      ]);

      try {
        await repository.createAccount({
          id,
          loginId: input.loginId,
          displayName: input.displayName,
          legalNameEncrypted,
          email: input.email,
          departmentId: department.id,
          extension: input.extension ?? null,
          jobTitle: input.jobTitle ?? null,
          passwordHash,
          actorId: actor.userId,
          now,
          traceId: actor.traceId,
        });
      } catch (error) {
        if (error instanceof AccountDepartmentUnavailableError)
          throw invalidAccountDepartment(error);
        if (error instanceof AccountConflictError) {
          throw new AppError(
            "CONFLICT",
            CONFLICT_MESSAGES[error.reason],
            { fields: [CONFLICT_FIELDS[error.reason]] },
            { cause: error },
          );
        }
        if (error instanceof CompanyGeneralChannelMissingError) {
          // 運用担当者が気づけるよう記録する（個人情報は出さない）
          createLogger({
            traceId: actor.traceId,
            userId: actor.userId,
          }).error(
            "全社連絡のチャンネルがないため、アカウントを発行できません",
          );
          throw new AppError(
            "SERVICE_UNAVAILABLE",
            COMPANY_GENERAL_MISSING_MESSAGE,
            {},
            { cause: error },
          );
        }
        throw error;
      }
      return {
        id,
        loginId: input.loginId,
        displayName: input.displayName,
        departmentId: department.id,
        mustChangePassword: true,
        createdAt: now,
        initialPassword,
      };
    },
    async listAdmin(actor: AccountActor, options: AccountListOptions) {
      await authorize(actor);
      return repository.listAdmin(options);
    },
    async departmentOptions(actor: AccountActor) {
      await authorize(actor);
      return { items: await repository.listActiveDepartments() };
    },
    async deactivate(
      actor: AccountLifecycleActor,
      targetId: string,
    ): Promise<void> {
      const decide = () => decideDeactivation(actor, targetId);
      await decide();
      // 担当の TODO の件数・記録の ID が読み取りの後に変わっても、理由に当たらなければ呼び直す（Repository が読み直す。149-D 計画 6.3.7）
      for (let retry = 0; ; retry += 1) {
        try {
          await repository.deactivate({
            targetId,
            actorId: actor.userId,
            now: new Date().toISOString(),
            traceId: actor.traceId,
          });
          return;
        } catch (error) {
          if (!(error instanceof AccountStateChangedError)) throw error;
          await decide();
          if (retry >= MAX_ID_RETRIES) break;
        }
      }
      createLogger({ traceId: actor.traceId, userId: actor.userId }).warn(
        "無効化のやり直しが上限を超えた",
        { targetId },
      );
      throw new AppError("SERVICE_UNAVAILABLE", BUSY_MESSAGE);
    },
    async reactivate(
      actor: AccountLifecycleActor,
      targetId: string,
      input: { departmentId: string },
    ): Promise<AccountReactivated> {
      const decide = () =>
        decideReactivation(actor, targetId, input.departmentId);
      await decide();
      const initialPassword = generateInitialPassword();
      const passwordHash = await hashPassword(initialPassword);
      await writeWithRecheck(decide, () =>
        repository.reactivate({
          targetId,
          departmentId: input.departmentId,
          passwordHash,
          actorId: actor.userId,
          now: new Date().toISOString(),
          traceId: actor.traceId,
        }),
      );
      return { id: targetId, initialPassword };
    },
    async reissuePassword(
      actor: AccountReissueActor,
      targetId: string,
    ): Promise<AccountPasswordReissued> {
      const { loginId, displayName, credentialStamp } =
        await decidePasswordReissue(actor, targetId);
      let initialPassword: string;
      try {
        initialPassword = generateAllowedPassword({ loginId, displayName });
      } catch (error) {
        if (!(error instanceof PasswordGenerationExhaustedError)) throw error;
        createLogger({ traceId: actor.traceId }).warn(
          "一時パスワードの生成の上限に達しました",
        );
        throw new AppError(
          "SERVICE_UNAVAILABLE",
          "一時パスワードを作れませんでした。もう一度お試しください",
          {},
          { cause: error },
        );
      }
      const passwordHash = await hashPassword(initialPassword);
      try {
        await repository.reissuePassword({
          targetId,
          actorId: actor.userId,
          actorSessionId: actor.sessionId,
          expectedCredentialStamp: credentialStamp,
          expectedDisplayName: displayName,
          passwordHash,
          now: new Date(),
          traceId: actor.traceId,
        });
      } catch (error) {
        if (!(error instanceof AccountStateChangedError)) throw error;
        const sessionActive = await repository.isSessionActive({
          sessionId: actor.sessionId,
          userId: actor.userId,
          now: new Date(),
        });
        if (!sessionActive)
          throw new AppError("UNAUTHENTICATED", "ログインしてください");
        await decidePasswordReissue(actor, targetId);
        throw reissueConflict("target_changed");
      }
      return { id: targetId, initialPassword };
    },
    async transfer(
      actor: AccountLifecycleActor,
      targetId: string,
      input: { departmentId: string },
    ): Promise<void> {
      const decide = () => decideTransfer(actor, targetId, input.departmentId);
      const fromDepartmentId = await decide();
      await writeWithRecheck(decide, () =>
        repository.transfer({
          targetId,
          fromDepartmentId,
          toDepartmentId: input.departmentId,
          actorId: actor.userId,
          now: new Date().toISOString(),
          traceId: actor.traceId,
        }),
      );
    },
    async updateInfo(
      actor: AccountLifecycleActor,
      targetId: string,
      changes: AccountInfoChanges,
    ): Promise<void> {
      const decide = () => decideInfoChange(actor, targetId, changes);
      const changedFields = await decide();
      try {
        await writeWithRecheck(decide, () =>
          repository.updateInfo({
            targetId,
            actorId: actor.userId,
            now: new Date().toISOString(),
            traceId: actor.traceId,
            changes,
            changedFields,
          }),
        );
      } catch (error) {
        if (error instanceof AccountConflictError && error.reason === "email") {
          throw new AppError("CONFLICT", CONFLICT_MESSAGES.email, {
            reason: "email_taken",
            fields: ["email"],
          });
        }
        throw error;
      }
    },
  };
}
