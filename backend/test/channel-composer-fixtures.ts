// #501 PR-B1（書き込み中の報告と人数）の試験で使う、書き込み中の行（channel_composers）の直接の読み書き・時刻の補助・後始末。
// 表の形は計画（claude-501-PR-Bサーバーの計画-第2版 第3.2節(1)）：
//   channel_composers(channel_id → channels.room_id CASCADE, user_id → users.id CASCADE, tab_id, seq >= 1,
//     state in ('composing','ended'), reported_at_ms)。主キー（channel_id, user_id, tab_id）。
// このファイルは、まだない本番のコード（書き込み中の Repository・Service・ルート）を読み込まない。読み込むと、これを使う試験がすべて読み込みで止まり、
// 補助そのものの後始末も確かめられなくなるため。表がまだない（実装前）ときは、D1 の誤り（no such table）がそのまま上がる。
// データは架空（testuser_・[UNIT_TEST]・@example.com）。接続先は vitest-pool-workers の一時 D1 だけ。
import { env } from "cloudflare:workers";
import { TEST_TAG } from "./role-fixtures";

export const COMPOSER_TABLE = "channel_composers";

/** 最後に採用した報告から数え続ける時間（本人の決定：通信が切れた人は最後の確認から30秒は数える）。本番の定数から作らない */
export const HOLD_MS = 30_000;
/** 古い行を残す時間（計画 第2.3節：10分）。本番の定数から作らない */
export const RETENTION_MS = 600_000;

/** 試験の基準の時刻（アプリの時計のミリ秒。どの値でも結果が変わらないことを前提に、切りの悪い値にする） */
export const BASE_MS = 1_798_000_000_123;

export const TEST_USERS =
  "SELECT id FROM users WHERE login_id LIKE 'testuser!_%' ESCAPE '!' OR login_id LIKE 'e2euser!_%' ESCAPE '!'";

/** 端末がページを開くたびに作る識別子（UUID） */
export const newTabId = () => crypto.randomUUID();

export type ComposerState = "composing" | "ended";

export type ComposerRow = {
  channel_id: string;
  user_id: string;
  tab_id: string;
  seq: number;
  state: ComposerState;
  reported_at_ms: number;
};

/** Repository に渡す報告の入力（時刻は試験が決める）。staleBeforeMs を省くと nowMs − 10分 */
export function reportInput(input: {
  channelId: string;
  userId: string;
  tabId: string;
  seq: number;
  state?: ComposerState;
  nowMs: number;
  staleBeforeMs?: number;
}) {
  return {
    channelId: input.channelId,
    userId: input.userId,
    tabId: input.tabId,
    seq: input.seq,
    state: input.state ?? "composing",
    nowMs: input.nowMs,
    staleBeforeMs: input.staleBeforeMs ?? input.nowMs - RETENTION_MS,
  };
}

/** Repository に渡す人数の入力（下限は now − 30秒） */
export const countInput = (
  channelId: string,
  actorId: string,
  nowMs: number,
) => ({
  channelId,
  actorId,
  countedAfterMs: nowMs - HOLD_MS,
});

// ---- 直接の読み書き ----

/** 行を直接入れる（古い行・掃除の対象の行を作る） */
export async function insertComposerRow(row: ComposerRow) {
  await env.DB.prepare(
    `INSERT INTO ${COMPOSER_TABLE} (channel_id, user_id, tab_id, seq, state, reported_at_ms) VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      row.channel_id,
      row.user_id,
      row.tab_id,
      row.seq,
      row.state,
      row.reported_at_ms,
    )
    .run();
}

/** そのチャンネルの行（利用者・タブの順） */
export async function composerRowsOf(
  channelId: string,
): Promise<ComposerRow[]> {
  const { results } = await env.DB.prepare(
    `SELECT channel_id, user_id, tab_id, seq, state, reported_at_ms FROM ${COMPOSER_TABLE} WHERE channel_id = ? ORDER BY user_id, tab_id`,
  )
    .bind(channelId)
    .all<ComposerRow>();
  return results;
}

/** 1つのタブの行（なければ null） */
export async function composerRow(
  channelId: string,
  userId: string,
  tabId: string,
): Promise<ComposerRow | null> {
  return env.DB.prepare(
    `SELECT channel_id, user_id, tab_id, seq, state, reported_at_ms FROM ${COMPOSER_TABLE} WHERE channel_id = ? AND user_id = ? AND tab_id = ?`,
  )
    .bind(channelId, userId, tabId)
    .first<ComposerRow>();
}

/** 表の全体の行数 */
export async function composerTotal(): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ${COMPOSER_TABLE}`,
  ).first<{ n: number }>();
  if (row === null) throw new Error("書き込み中の行の件数を読めませんでした");
  return row.n;
}

/** 監査ログの全体の行数（取得で監査が増えないことの比較に使う） */
export async function auditTotal(): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM audit_logs",
  ).first<{ n: number }>();
  if (row === null) throw new Error("監査ログの件数を読めませんでした");
  return row.n;
}

/** 外部キーの違反の一覧（表の名前を指定しない全体の確認。前例 conversations.schema.db.test.ts と同じ書き方） */
export async function foreignKeyViolations(): Promise<unknown[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM pragma_foreign_key_check",
  ).all();
  return results;
}

// ---- 状態を直接作る ----

/** 部署のオーナーの割り当てを外す（オーナーを外された状態を作る） */
export async function removeOwner(userId: string, departmentId: string) {
  await env.DB.prepare(
    "DELETE FROM user_role_assignments WHERE user_id = ? AND department_id = ? AND scope_type = 'department'",
  )
    .bind(userId, departmentId)
    .run();
}

/**
 * アーカイブしていないチャンネルに、終わっていない削除の記録だけを入れる（削除中の条件だけを、ほかの条件から切り離して確かめる）。
 * 実際の流れでは削除中はアーカイブの後だけに起きるが、条件の片方だけが効いていることを見分けるために作る。
 * guard の列は NULL（アーカイブの時刻への外部キーを使わない）。後始末は cleanupPurgeScenario（room_id で消す）に部屋を渡す。
 */
export async function markPurgingOnly(roomId: string, actorId: string) {
  await env.DB.prepare(
    `INSERT INTO channel_purges (room_id, request_id, visibility, requested_by, requested_at)
     SELECT room_id, ?, visibility, ?, '2026-12-10T00:00:00.000Z' FROM channels WHERE room_id = ?`,
  )
    .bind(`${roomId}-501`, actorId, roomId)
    .run();
}

// ---- 後始末 ----

/**
 * 書き込み中の行のうち、試験のチャンネル（試験の部署のもの、または名前が [UNIT_TEST] で始まるもの）か試験の利用者のものを消し、
 * 残りの件数を返す（0 を確かめる）。チャンネル・利用者の削除（CASCADE）に頼らず、識別子で消す。
 */
export async function cleanupComposerRows(): Promise<number> {
  const tagged = `${TEST_TAG}%`;
  const where = `channel_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name LIKE ?1) OR name LIKE ?1)
    OR user_id IN (${TEST_USERS})`;
  await env.DB.prepare(`DELETE FROM ${COMPOSER_TABLE} WHERE ${where}`)
    .bind(tagged)
    .run();
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ${COMPOSER_TABLE} WHERE ${where}`,
  )
    .bind(tagged)
    .first<{ n: number }>();
  if (row === null) throw new Error("書き込み中の行の残りを読めませんでした");
  return row.n;
}
