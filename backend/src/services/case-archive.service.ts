// 案件のアーカイブの Service（#151 の 151-b。EP-5-21 POST /api/cases/:caseId/delete）。
// 判定の順（変えない）：案件がない・見えない（404。存在を明かさない）→ 権限（perm.case.delete。403）→ 管理の資格がない（403）
//   → 再認証（403 REAUTH_REQUIRED）→ 本文の形（422 fields ["reason"]）→ すでにアーカイブ済み（409 reason "archived"）→ 書き込み。
// 見える人：進行中のあいだは参加者と管理の資格を持つ人。アーカイブ中は管理の資格を持つ人だけ（それ以外には 404）。
// 書き込みは、宛先を読んでから1つの batch で行う。前提が崩れたら読み直して理由を決め、宛先だけが変わったときは1回だけやり直す。
import { z } from "zod";
import {
  withCaseArchives,
  type CaseArchiveFacts,
  type CaseArchiveRepository,
} from "../db/case-archive.repository";
import { CaseStateChangedError } from "../db/case.repository";
import {
  withRoleAssignments,
  type RoleAssignmentRepository,
} from "../db/role-assignment.repository";
import { ARCHIVE_REASON_MAX_LENGTH } from "../../../shared/channel-name-rules";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { newUlid } from "../lib/ulid";
import { canInAnyScope } from "./authorizer";
import { RETRY_CONFLICT_MESSAGE } from "./channel-manage.service";
import { assertRecentReauth } from "./credentials.service";

export type CaseArchiveActor = {
  userId: string;
  traceId: string;
  reauthenticatedAt: string | null;
};

const NOT_FOUND_MESSAGE = "案件が見つかりません";
const MANAGERS_ONLY_MESSAGE =
  "案件をアーカイブできるのは、担当部署のオーナーと全体管理者だけです";
const ALREADY_ARCHIVED_MESSAGE = "この案件はすでにアーカイブされています";
const VALIDATION_MESSAGE = "入力内容を確認してください";

/** 理由は任意。あれば前後の空白を除いた 1〜500 文字（空の文字列・空白だけは受け付けない） */
const bodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(1)
      .max(ARCHIVE_REASON_MAX_LENGTH)
      .nullable()
      .optional(),
  })
  .strict();

export function withCaseArchiveService<T>(
  env: Env,
  run: (service: ReturnType<typeof createCaseArchiveService>) => Promise<T>,
): Promise<T> {
  return withCaseArchives(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(createCaseArchiveService(repository, roles)),
    ),
  );
}

export function createCaseArchiveService(
  repository: CaseArchiveRepository,
  roles: RoleAssignmentRepository,
) {
  function deny(
    actor: CaseArchiveActor,
    caseId: string,
    reason: string,
    error: AppError,
  ): never {
    createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
      "case.archive",
      caseId,
      "failure",
      { reason },
    );
    throw error;
  }

  /** 見える人でなければ 404（存在を明かさない）。アーカイブ中は管理の資格を持つ人だけが見える */
  function assertVisible(
    actor: CaseArchiveActor,
    caseId: string,
    facts: CaseArchiveFacts | null,
  ): CaseArchiveFacts {
    const gone =
      facts === null ||
      (facts.archived || facts.purging
        ? !facts.canManage
        : !facts.isParticipant && !facts.canManage);
    if (gone)
      return deny(
        actor,
        caseId,
        "not_found",
        new AppError("NOT_FOUND", NOT_FOUND_MESSAGE),
      );
    return facts;
  }

  function assertCanManage(
    actor: CaseArchiveActor,
    caseId: string,
    facts: CaseArchiveFacts,
  ): void {
    if (!facts.canManage)
      deny(
        actor,
        caseId,
        "not_manager",
        new AppError("FORBIDDEN", MANAGERS_ONLY_MESSAGE),
      );
  }

  function assertNotArchived(facts: CaseArchiveFacts): void {
    if (facts.archived || facts.purging)
      throw new AppError("CONFLICT", ALREADY_ARCHIVED_MESSAGE, {
        reason: "archived",
      });
  }

  return {
    async archive(
      actor: CaseArchiveActor,
      caseId: string,
      body: unknown,
    ): Promise<{ id: string; archivedAt: string }> {
      const first = assertVisible(
        actor,
        caseId,
        await repository.findArchiveFacts(caseId, actor.userId),
      );
      // オーナーの権限は部署の範囲なので、会社の範囲だけでなく、どこかの範囲で持つかを見る（案件ごとの資格は assertCanManage が決める）
      if (!(await canInAnyScope(roles, actor.userId, "perm.case.delete")))
        deny(
          actor,
          caseId,
          "forbidden",
          new AppError("FORBIDDEN", MANAGERS_ONLY_MESSAGE),
        );
      assertCanManage(actor, caseId, first);
      assertRecentReauth(actor.reauthenticatedAt);
      const parsed = bodySchema.safeParse(body);
      if (!parsed.success)
        throw new AppError("VALIDATION_ERROR", VALIDATION_MESSAGE, {
          fields: ["reason"],
        });
      assertNotArchived(first);
      const reason = parsed.data.reason ?? null;

      for (let attempt = 0; ; attempt += 1) {
        const recipientIds = await repository.listNotifyRecipients(
          caseId,
          actor.userId,
        );
        try {
          const { archivedAt } = await repository.archive({
            caseId,
            actorId: actor.userId,
            reason,
            eventId: newUlid(),
            recipientIds,
            traceId: actor.traceId,
          });
          return { id: caseId, archivedAt };
        } catch (error) {
          if (!(error instanceof CaseStateChangedError)) throw error;
          const again = assertVisible(
            actor,
            caseId,
            await repository.findArchiveFacts(caseId, actor.userId),
          );
          assertCanManage(actor, caseId, again);
          assertNotArchived(again);
          if (attempt >= 1)
            throw new AppError("CONFLICT", RETRY_CONFLICT_MESSAGE);
        }
      }
    },
  };
}
