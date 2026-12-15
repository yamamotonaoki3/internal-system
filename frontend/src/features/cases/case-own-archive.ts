// 本人が送った案件のアーカイブの記録（#151。レビュー2回目 S3）。
// 本人のアーカイブの POST は、サーバーで確定した後、応答が届くより先に、同じ案件の TODO の定期取得や概要が 404 になることがある。
// その 404 を資格の喪失と読むと、戻せない処理（読み込み直しの要求・ほかのタブへの合図・その部屋の下書きの消去）が、本人の成功より先に走ってしまう。
// そこで、本人の操作を利用者・案件ごとに記録し、戻せない処理は、その操作の結果を照合してから行う：
// 成功なら行わない（案件はアーカイブされただけ）。失敗・結果が分からない（時間切れ）なら、通常の喪失の扱いで行う。
// 中身を隠す処理（取り除き）は戻せるので、照合を待たない。記録は QueryClient ごと（利用者が替わるとキャッシュごと作り直される）。
import type { QueryClient } from "@tanstack/react-query";

/** 結果が分からないまま待つ上限。過ぎたら、失敗と同じ（通常の喪失の扱い）にする */
export const OWN_ARCHIVE_VERDICT_TIMEOUT_MS = 30_000;

type Settled = "succeeded" | "failed";
type Entry = {
  outcome: "pending" | Settled;
  waiters: Array<(outcome: Settled) => void>;
};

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
  const entry: Entry = { outcome: "pending", waiters: [] };
  const entries = entriesOf(queryClient);
  const key = entryKey(userId, caseId);
  entries.set(key, entry);
  const settle = (outcome: Settled) => {
    if (entry.outcome !== "pending") return;
    entry.outcome = outcome;
    // 失敗の記録は残さない（その後の喪失は、通常の扱い）。成功は、アーカイブは戻らないので残す
    if (outcome === "failed" && entries.get(key) === entry) entries.delete(key);
    for (const waiter of entry.waiters) waiter(outcome);
    entry.waiters = [];
  };
  return {
    succeeded: () => settle("succeeded"),
    failed: () => settle("failed"),
  };
}

/**
 * 資格の喪失として戻せない処理（run）を行う。本人のアーカイブの結果を待っているときは、結果が出てから：
 * 成功なら行わない。失敗・時間切れなら行う。記録がなければ、すぐ行う
 */
export function afterOwnArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  run: () => void,
): void {
  const entry = entriesOf(queryClient).get(entryKey(userId, caseId));
  if (entry === undefined || entry.outcome === "failed") {
    run();
    return;
  }
  if (entry.outcome === "succeeded") return;
  let done = false;
  const finish = (outcome: Settled) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (outcome === "failed") run();
  };
  const timer = setTimeout(
    () => finish("failed"),
    OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  );
  entry.waiters.push(finish);
}
