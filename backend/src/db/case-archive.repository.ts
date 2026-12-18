// 案件のアーカイブ（#151 の 151-b。EP-5-21）の Repository。判定の材料の読み取りと、1つの batch での書き込み。
// 書き込みの文の順・前提は case-archive.sql.ts。前提が崩れていたら CaseStateChangedError で、何も残さない（Service が読み直して理由を決める）。
import { asc, and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { cases, channelMembers, users } from "../../db/schema";
import { canManageSql } from "./case-access.sql";
import {
  caseArchiveStatements,
  type CaseArchiveInput,
} from "./case-archive.sql";
import { CaseStateChangedError, runWriteBatch } from "./case.repository";
import { activeChannelMember } from "./channel-member.sql";
import { channelPurgingSql } from "./channel-purge.sql";
import { withDatabase, type BatchItem, type Database } from "./database";

/** 判定の材料。案件がなければ null */
export type CaseArchiveFacts = {
  caseId: string;
  roomId: string;
  /** 部屋がアーカイブ中（物理削除の最中でないとき） */
  archived: boolean;
  /** 部屋が物理削除の最中（アーカイブ中でもある。この間は復元も閲覧もできない） */
  purging: boolean;
  isParticipant: boolean;
  canManage: boolean;
};

const factsSchema = z.object({
  caseId: z.string(),
  roomId: z.string(),
  deletedAt: z.string().nullable(),
  purging: z.number(),
  isParticipant: z.number(),
  canManage: z.number(),
});

export function createCaseArchiveRepository(db: Database) {
  return {
    /** 案件の行・部屋の状態・操作者の資格を、1つの文（同じ時点）で読む */
    async findArchiveFacts(
      caseId: string,
      actorId: string,
    ): Promise<CaseArchiveFacts | null> {
      const row =
        await db.get(sql`SELECT k.id AS caseId, k.channel_id AS roomId, c.deleted_at AS deletedAt,
        CASE WHEN ${channelPurgingSql(sql`c.room_id`)} THEN 1 ELSE 0 END AS purging,
        CASE WHEN ${activeChannelMember(sql`k.channel_id`, actorId)} THEN 1 ELSE 0 END AS isParticipant,
        CASE WHEN ${canManageSql(actorId, sql`k.id`)} THEN 1 ELSE 0 END AS canManage
        FROM cases k JOIN channels c ON c.room_id = k.channel_id WHERE k.id = ${caseId}`);
      if (row === undefined) return null;
      const facts = factsSchema.parse(row);
      return {
        caseId: facts.caseId,
        roomId: facts.roomId,
        archived: facts.deletedAt !== null,
        purging: facts.purging === 1,
        isParticipant: facts.isParticipant === 1,
        canManage: facts.canManage === 1,
      };
    },

    /** 通知の宛先：有効な参加者で操作者以外（利用者 ID の昇順） */
    async listNotifyRecipients(
      caseId: string,
      actorId: string,
    ): Promise<string[]> {
      const rows = await db
        .select({ id: users.id })
        .from(channelMembers)
        .innerJoin(cases, eq(cases.channelId, channelMembers.channelId))
        .innerJoin(users, eq(users.id, channelMembers.userId))
        .where(
          and(
            eq(cases.id, caseId),
            eq(users.isActive, true),
            sql`${users.id} <> ${actorId}`,
          ),
        )
        .orderBy(asc(users.id));
      return rows.map((row) => row.id);
    },

    /** アーカイブする。前提が崩れていたら CaseStateChangedError（監査・通知・記録・部屋の更新のどれも残らない） */
    async archive(
      input: Omit<CaseArchiveInput, "roomId">,
    ): Promise<{ archivedAt: string }> {
      const room = await db
        .select({ roomId: cases.channelId })
        .from(cases)
        .where(eq(cases.id, input.caseId))
        .get();
      if (room === undefined) throw new CaseStateChangedError();
      const archivedAt = new Date().toISOString();
      const statements = caseArchiveStatements(db, {
        ...input,
        roomId: room.roomId,
        now: archivedAt,
      });
      const results = await runWriteBatch(() =>
        db.batch(statements as unknown as [BatchItem, ...BatchItem[]]),
      );
      // 前提の確認が働いていれば0行にはならない（前提と書き込みの条件がずれたときの二重の守り）
      const updated = results[statements.length - 1] as unknown[];
      if (updated.length === 0) throw new CaseStateChangedError();
      return { archivedAt };
    },
  };
}

export type CaseArchiveRepository = ReturnType<
  typeof createCaseArchiveRepository
>;

export function withCaseArchives<T>(
  env: Env,
  run: (repository: CaseArchiveRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createCaseArchiveRepository(db)));
}
