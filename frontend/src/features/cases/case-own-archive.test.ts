// #151（レビュー2回目 S3・3回目 T2）：本人のアーカイブの記録。結果を待つ間は戻せない処理を止め、成功なら行わず、失敗・時間切れなら行う。
// 記録は、送った時のセッションと参加の期間のものだけが有効（終わったセッション・期間の記録は、新しい喪失を止めず、遅れて処理も行わない）。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../auth";
import {
  OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  afterOwnArchive,
  beginOwnArchive,
  ownArchiveVerdict,
} from "./case-own-archive";
import { startCaseParticipationPeriod } from "./case-access-loss-monitor";

const USER = "testuser_own_001";
const CASE = "case_own_001";

const session = () => ({
  user: { id: USER, displayName: "testuser_own", loginId: "testuser_own_001" },
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
});

function newClient(): QueryClient {
  // 捨てるまでの時計を作らない（待ちの時計の数を数えるため）
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  client.setQueryData(authKeys.session, session());
  return client;
}

/** 同じ利用者 ID で、ログインし直す（セッションの Query が作り直される） */
function loginAgain(client: QueryClient) {
  client.removeQueries({ queryKey: authKeys.session });
  client.setQueryData(authKeys.session, session());
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("#151 AC-13 S3 本人のアーカイブの記録", () => {
  it("#151 AC-13 S3: 記録がなければ、すぐ行う", () => {
    const run = vi.fn();
    afterOwnArchive(newClient(), USER, CASE, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 S3: 結果を待つ間は行わず、成功なら行わない（その後も行わない）", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
    operation.succeeded();
    vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS * 2);
    expect(run).not.toHaveBeenCalled();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("#151 AC-13 S3: 失敗したら、待っていた処理を行い、その後の喪失はすぐ行う", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    const waiting = vi.fn();
    afterOwnArchive(client, USER, CASE, waiting);
    operation.failed();
    expect(waiting).toHaveBeenCalledTimes(1);
    const later = vi.fn();
    afterOwnArchive(client, USER, CASE, later);
    expect(later).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 S3: 結果が分からないまま上限を過ぎたら、失敗と同じに行う（1回だけ）", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    operation.failed();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 S3: 成功の後に失敗を知らせても、成功のまま（後の喪失は行わず、待ちの時計も残らない）", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    operation.succeeded();
    operation.failed();
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#151 AC-13 S3: 結果が出たら、待ちの時計を残さない", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    afterOwnArchive(client, USER, CASE, vi.fn());
    expect(vi.getTimerCount()).toBe(1);
    operation.succeeded();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#151 AC-13 S3: 送り直した後に前の操作が失敗しても、新しい操作の待ちは残る", () => {
    const client = newClient();
    const first = beginOwnArchive(client, USER, CASE);
    beginOwnArchive(client, USER, CASE);
    first.failed();
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("#151 AC-13 S3: ほかの案件・ほかの利用者の記録は影響しない", () => {
    const client = newClient();
    beginOwnArchive(client, USER, CASE);
    const otherCase = vi.fn();
    const otherUser = vi.fn();
    afterOwnArchive(client, USER, "case_own_002", otherCase);
    afterOwnArchive(client, "testuser_own_002", CASE, otherUser);
    expect(otherCase).toHaveBeenCalledTimes(1);
    expect(otherUser).toHaveBeenCalledTimes(1);
  });
});

describe("#151 AC-13 T2 終わったセッション・参加の期間の記録は使わない", () => {
  it("#151 AC-13 T2: 同じ利用者のログインし直しを挟むと、前の成功は新しい喪失を止めない", () => {
    const client = newClient();
    beginOwnArchive(client, USER, CASE).succeeded();
    loginAgain(client);
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([["失敗"], ["時間切れ"]])(
    "#151 AC-13 T2: ログインし直した後の前の操作の%sは、前に待っていた処理を行わない",
    (how) => {
      const client = newClient();
      const operation = beginOwnArchive(client, USER, CASE);
      const run = vi.fn();
      afterOwnArchive(client, USER, CASE, run);
      loginAgain(client);
      if (how === "失敗") operation.failed();
      else vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each([["失敗"], ["時間切れ"]])(
    "#151 AC-13 T2: 参加し直した後の前の操作の%sは、前に待っていた処理を行わない",
    (how) => {
      const client = newClient();
      const operation = beginOwnArchive(client, USER, CASE);
      const run = vi.fn();
      afterOwnArchive(client, USER, CASE, run);
      startCaseParticipationPeriod(client, USER, CASE);
      if (how === "失敗") operation.failed();
      else vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each([["成功"], ["失敗"], ["時間切れ"]])(
    "#151 AC-13 T2: ログインし直した後に前の操作が%sしても、復元の守りの結果待ちは「破棄」で解ける",
    async (how) => {
      const client = newClient();
      const operation = beginOwnArchive(client, USER, CASE);
      const verdict = ownArchiveVerdict(client, USER, CASE);
      loginAgain(client);
      if (how === "成功") operation.succeeded();
      else if (how === "失敗") operation.failed();
      else vi.advanceTimersByTime(OWN_ARCHIVE_VERDICT_TIMEOUT_MS);
      await expect(verdict).resolves.toBe("dropped");
    },
  );

  it("#151 AC-13 T2: 成功の後に参加の期間が進んだら、次の喪失はすぐ行う", () => {
    const client = newClient();
    beginOwnArchive(client, USER, CASE).succeeded();
    startCaseParticipationPeriod(client, USER, CASE);
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 T2: 参加の期間が進んでも、結果待ちの操作は残り、後から成功すれば、その後の喪失は行わない", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER, CASE);
    startCaseParticipationPeriod(client, USER, CASE);
    operation.succeeded();
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
  });
});
