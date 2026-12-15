// #151（レビュー2回目 S3）：本人のアーカイブの記録。結果を待つ間は戻せない処理を止め、成功なら行わず、失敗・時間切れなら行う。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OWN_ARCHIVE_VERDICT_TIMEOUT_MS,
  afterOwnArchive,
  beginOwnArchive,
} from "./case-own-archive";

const USER = "testuser_own_001";
const CASE = "case_own_001";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("#151 AC-13 S3 本人のアーカイブの記録", () => {
  it("#151 AC-13 S3: 記録がなければ、すぐ行う", () => {
    const run = vi.fn();
    afterOwnArchive(new QueryClient(), USER, CASE, run);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("#151 AC-13 S3: 結果を待つ間は行わず、成功なら行わない（その後も行わない）", () => {
    const client = new QueryClient();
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
    const client = new QueryClient();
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
    const client = new QueryClient();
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
    const client = new QueryClient();
    const operation = beginOwnArchive(client, USER, CASE);
    operation.succeeded();
    operation.failed();
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#151 AC-13 S3: 結果が出たら、待ちの時計を残さない", () => {
    const client = new QueryClient();
    const operation = beginOwnArchive(client, USER, CASE);
    afterOwnArchive(client, USER, CASE, vi.fn());
    expect(vi.getTimerCount()).toBe(1);
    operation.succeeded();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#151 AC-13 S3: 送り直した後に前の操作が失敗しても、新しい操作の待ちは残る", () => {
    const client = new QueryClient();
    const first = beginOwnArchive(client, USER, CASE);
    beginOwnArchive(client, USER, CASE);
    first.failed();
    const run = vi.fn();
    afterOwnArchive(client, USER, CASE, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("#151 AC-13 S3: ほかの案件・ほかの利用者の記録は影響しない", () => {
    const client = new QueryClient();
    beginOwnArchive(client, USER, CASE);
    const otherCase = vi.fn();
    const otherUser = vi.fn();
    afterOwnArchive(client, USER, "case_own_002", otherCase);
    afterOwnArchive(client, "testuser_own_002", CASE, otherUser);
    expect(otherCase).toHaveBeenCalledTimes(1);
    expect(otherUser).toHaveBeenCalledTimes(1);
  });
});
