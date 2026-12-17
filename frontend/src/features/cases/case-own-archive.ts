// 本人が送った案件のアーカイブの記録（#151。レビュー2回目 S3・3回目 T2・T3）。
// 本人のアーカイブの POST は、サーバーで確定した後、応答が届くより先に、同じ案件の TODO の定期取得や概要が 404 になることがある。
// その 404 を資格の喪失と読むと、戻せない処理（読み込み直しの要求・ほかのタブへの合図・その部屋の下書きの消去）が、本人の成功より先に走ってしまう。
// そこで、本人の操作を利用者・案件ごとに記録し、戻せない処理は、その操作の結果を照合してから行う：
// 成功なら行わない（案件はアーカイブされただけ）。失敗・結果が分からない（時間切れ）なら、通常の喪失の扱いで行う。
// 中身を隠す処理（取り除き）は戻せるので、照合を待たない。
// 記録は、送った時のセッションのものだけが有効（再ログインしても QueryClient は使い回されるので、記録の側でセッションを照らす）。
// セッションは、Query 本体・利用者 ID で照らす。別のタブで同じ利用者がログインし直した（このタブの Query・利用者 ID は変わらない）ことは、
// 待っていた戻せない処理の中でログインの世代を照らして見分け、いまのログインで確かめ直す（#151 レビュー4回目 R3・静的レビュー 重大3）。
// 成功の記録は、別のログインと見分けたら捨てる。
// 参加者に戻った（参加の期間が進んだ）ときは、待っている処理と成功の記録を捨てる（その後の喪失は、通常の扱い）。
import type { QueryClient } from "@tanstack/react-query";
import {
  captureLoginGeneration,
  captureSession,
  isSameSession,
  matchLoginGeneration,
  type SessionSnapshot,
} from "../auth";

/** 結果が分からないまま待つ上限。過ぎたら、失敗と同じ（通常の喪失の扱い）にする */
export const OWN_ARCHIVE_VERDICT_TIMEOUT_MS = 30_000;

type Settled = "succeeded" | "failed";
/** dropped：参加し直した・セッションが終わった（別のタブでのログインし直しを含む）。待っていた処理は行わない */
type Waiter = (outcome: Settled | "dropped") => void;
type Entry = {
  session: SessionSnapshot;
  /** 送った時のログインの世代 */
  loginGeneration: string | null;
  outcome: "pending" | Settled;
  waiters: Set<Waiter>;
};

/**
 * 記録がまだ有効か。送った時のセッション（Query 本体・利用者 ID）が替わったら無効（ログアウト・別の利用者・このタブのログインし直し）。
 * 結果待ちの記録は、ログインの世代では捨てない（#151 静的レビュー 重大3）：世代の読み出しが一時的に拒まれただけで捨てると、
 * 記録なしとして戻せない処理が先に走る。別のタブでのログインし直しの後の失敗・時間切れは、待っていた処理の中で世代を照らし、
 * いまのログインで確かめ直す（confirmCaseAccessLossOnce）。成功の記録は、別のログインと見分けたときだけ捨てる（その後の喪失は通常の扱い）
 */
function isEntrySession(queryClient: QueryClient, entry: Entry): boolean {
  if (!isSameSession(queryClient, entry.session)) return false;
  return (
    entry.outcome !== "succeeded" ||
    matchLoginGeneration(entry.loginGeneration) !== "changed"
  );
}

const entriesByClient = new WeakMap<QueryClient, Map<string, Entry>>();

const entryKey = (userId: string, caseId: string) => `${userId}:${caseId}`;

function entriesOf(queryClient: QueryClient): Map<string, Entry> {
  let entries = entriesByClient.get(queryClient);
  if (entries === undefined) {
    entries = new Map();
    entriesByClient.set(queryClient, entries);
  }
  return entries;
}

function release(entry: Entry, outcome: Settled | "dropped"): void {
  const waiters = [...entry.waiters];
  entry.waiters.clear();
  for (const waiter of waiters) waiter(outcome);
}

/** いまのセッションの記録。終わったセッションの記録は、待ちごと捨てる */
function currentEntry(
  queryClient: QueryClient,
  key: string,
): Entry | undefined {
  const entries = entriesOf(queryClient);
  const entry = entries.get(key);
  if (entry === undefined || isEntrySession(queryClient, entry)) return entry;
  entries.delete(key);
  release(entry, "dropped");
  return undefined;
}

/** 本人の記録の結果を知らせる側。POST を出す直前に begin し、結果が分かったらどちらかを1回呼ぶ */
export type OwnArchiveOperation = {
  succeeded(): void;
  failed(): void;
};

export function beginOwnArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): OwnArchiveOperation {
  const entry: Entry = {
    session: captureSession(queryClient),
    // 記録なしのまま控えない（別のタブのログインで世代の書き込みだけが失敗したとき、記録なし同士を同じと見ないため。レビュー5回目 重大1）
    loginGeneration: captureLoginGeneration(),
    outcome: "pending",
    waiters: new Set(),
  };
  const entries = entriesOf(queryClient);
  const key = entryKey(userId, caseId);
  entries.set(key, entry);
  const settle = (outcome: Settled) => {
    if (entry.outcome !== "pending") return;
    entry.outcome = outcome;
    // 失敗の記録は残さない（その後の喪失は、通常の扱い）。成功は残す：応答の後に届く 404（自分の取り直し・遅れた取得）を喪失と読まないため
    if (outcome === "failed" && entries.get(key) === entry) entries.delete(key);
    // 待っている処理は、それぞれ行う直前にセッションを確かめる
    release(entry, outcome);
  };
  return {
    succeeded: () => settle("succeeded"),
    failed: () => settle("failed"),
  };
}

/**
 * 結果待ちの記録の結果で解ける Promise：成功・失敗（時間切れも failed）。待つ間に参加し直した・セッションが替わった（解けた時点で照らす）なら dropped
 */
function waitFor(
  queryClient: QueryClient,
  entry: Entry,
): Promise<Settled | "dropped"> {
  return new Promise((resolve) => {
    const waiter: Waiter = (outcome) => {
      clearTimeout(timer);
      entry.waiters.delete(waiter);
      // 行う直前にも、同じセッションのままかを確かめる
      // 結果が出た時点の扱いは、セッションだけで照らす（別のタブでのログインし直しの後の成功も、アーカイブされた事実として使う）
      resolve(isSameSession(queryClient, entry.session) ? outcome : "dropped");
    };
    const timer = setTimeout(
      () => waiter("failed"),
      OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
    );
    entry.waiters.add(waiter);
  });
}

/**
 * 資格の喪失として戻せない処理（run）を行う。本人のアーカイブの結果を待っているときは、結果が出てから：
 * 成功なら行わない。失敗・時間切れなら行う。待つ間にセッションが終わった・参加し直したなら行わない。記録がなければ、すぐ行う
 */
export function afterOwnArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  run: () => void,
): void {
  const entry = currentEntry(queryClient, entryKey(userId, caseId));
  if (entry === undefined) {
    run();
    return;
  }
  if (entry.outcome === "succeeded") return;
  // 結果が出た知らせの中で、そのまま行う（Promise を挟むと、結果の直後の順序が崩れる）
  const waiter: Waiter = (outcome) => {
    clearTimeout(timer);
    entry.waiters.delete(waiter);
    if (outcome === "failed" && isSameSession(queryClient, entry.session))
      run();
  };
  const timer = setTimeout(
    () => waiter("failed"),
    OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  );
  entry.waiters.add(waiter);
}

/** 本人のアーカイブの記録がある（結果待ち・成功済み）。この後に読み込み直しを行わないことがある */
export function hasOwnArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): boolean {
  return currentEntry(queryClient, entryKey(userId, caseId)) !== undefined;
}

/**
 * 本人のアーカイブの結果（復元の守り用。T3）。記録がなければ null（本人の操作は関係ない）。
 * 成功済みなら "succeeded"、結果待ちなら、結果（時間切れは "failed"。参加し直した・セッションが替わったなら "dropped"）で解ける Promise
 */
export function ownArchiveVerdict(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): "succeeded" | Promise<Settled | "dropped"> | null {
  const entry = currentEntry(queryClient, entryKey(userId, caseId));
  if (entry === undefined) return null;
  return entry.outcome === "succeeded"
    ? "succeeded"
    : waitFor(queryClient, entry);
}

/** 参加し直した（参加の期間が進んだ）とき：待っている処理と、成功の記録を捨てる。結果待ちの操作そのものは残す */
export function resetOwnArchiveForNewParticipation(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): void {
  const key = entryKey(userId, caseId);
  const entry = currentEntry(queryClient, key);
  if (entry === undefined) return;
  if (entry.outcome === "succeeded") entriesOf(queryClient).delete(key);
  release(entry, "dropped");
}

/** 成功の後に、参加者としての概要が取得で届いた（復元された）：成功の記録を捨てる（その後の喪失は通常の扱い） */
export function forgetSucceededOwnArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): void {
  const key = entryKey(userId, caseId);
  if (currentEntry(queryClient, key)?.outcome === "succeeded")
    entriesOf(queryClient).delete(key);
}
