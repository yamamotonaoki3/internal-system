// 書き込み中の報告と人数の Repository（#501。C-249・ADR-0052）。文は channel-composer.sql.ts。
// 時刻と下限は Service から受け取る（ここで Date.now() を呼ばない）。エラーは受け止めず、そのまま伝える。
import { z } from "zod";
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
