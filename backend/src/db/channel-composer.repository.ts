// 書き込み中の報告と人数（#501。C-249・ADR-0052）、アーカイブ前の呼びかけ（#501 PR-B2。ADR-0054）の Repository。文は channel-composer.sql.ts・channel-close-call.sql.ts。
// 時刻と下限は Service から受け取る（ここで Date.now() を呼ばない）。エラーは受け止めず、そのまま伝える。
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { channelCloseCalls } from "../../db/schema";
import {
  closeCallStartStatements,
  closeCallStopStatements,
  type CloseCallStartInput,
  type CloseCallStopInput,
} from "./channel-close-call.sql";
import {
  composerCountQuery,
  composerEligibleQuery,
  composerReportStatements,
  type ComposerReportInput,
} from "./channel-composer.sql";
import { withDatabase, type Database } from "./database";

// 1文の結果はちょうど1行（SELECT に FROM がないため）。型の宣言に頼らず検証する
const countRowsSchema = z.tuple([
  z.object({ count: z.number().int().min(0).nullable() }),
]);
const eligibleRowsSchema = z.tuple([
  z.object({ eligible: z.union([z.literal(0), z.literal(1)]) }),
]);

export function createChannelComposerRepository(db: Database) {
  return {
    /** 報告を書き、2文目（挿入・更新）の変更行数（1 か 0）を返す。掃除で消した数は足さない */
    async report(input: ComposerReportInput): Promise<number> {
      const [, written] = await db.batch(composerReportStatements(db, input));
      return written.meta.changes;
    },
    /** 今、報告の資格があるか */
    async isEligible(channelId: string, userId: string): Promise<boolean> {
      const rows = eligibleRowsSchema.parse(
        await db.all(composerEligibleQuery(channelId, userId)),
      );
      return rows[0].eligible === 1;
    },
    /** 人数。管理の資格がない・通常以外・アーカイブ済み・削除中・存在しないなら null */
    async count(input: {
      channelId: string;
      actorId: string;
      countedAfterMs: number;
    }): Promise<number | null> {
      const rows = countRowsSchema.parse(
        await db.all(composerCountQuery(input)),
      );
      return rows[0].count;
    },
    /** アーカイブ前の呼びかけの開始・延長（#501 PR-B2）。3文目（書き込み）が行を返したか。掃除で消した数は見ない */
    async startCloseCall(input: CloseCallStartInput): Promise<boolean> {
      const [, , written] = await db.batch(closeCallStartStatements(db, input));
      return written.length === 1;
    },
    /** 呼びかけの停止。2文目（書き込み）が行を返したか。停止済みの回・資格がない時は偽 */
    async stopCloseCall(input: CloseCallStopInput): Promise<boolean> {
      const [, written] = await db.batch(closeCallStopStatements(db, input));
      return written.length === 1;
    },
    /**
     * 本人のその部屋のその回の行があり、停止済みか（書き込みが0行で資格の読み直しを通った後にだけ読む）。
     * 管理の条件は付けない（本人の回の行だけを主キーで引くので、ほかの人の情報は返らない）
     */
    async isCloseCallStopped(input: {
      channelId: string;
      actorId: string;
      waitId: string;
    }): Promise<boolean> {
      const rows = await db
        .select({ stopped: channelCloseCalls.stopped })
        .from(channelCloseCalls)
        .where(
          and(
            eq(channelCloseCalls.channelId, input.channelId),
            eq(channelCloseCalls.calledBy, input.actorId),
            eq(channelCloseCalls.waitId, input.waitId),
          ),
        );
      return rows[0]?.stopped === 1;
    },
  };
}

export type ChannelComposerRepository = ReturnType<
  typeof createChannelComposerRepository
>;

/** Repository を使う間だけ DB につなぐ */
export function withChannelComposers<T>(
  env: Env,
  run: (repository: ChannelComposerRepository) => Promise<T>,
): Promise<T> {
  return withDatabase(env, (db) => run(createChannelComposerRepository(db)));
}
