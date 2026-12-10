import {
  createExecutionContext,
  createScheduledController,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import { createScheduledHandler } from "../scheduled";
import { attachmentCleanupJob, attachmentPurgeJob } from "./attachment.service";

afterEach(() => vi.restoreAllMocks());

it("#498 2-6 AC-8（AC-2）: 既存の掃除が失敗しても同じ式の既存ジョブと削除ジョブを実行し、失敗を返す", async () => {
  const cleanupFailure = new Error("[UNIT_TEST]#498 未投稿の掃除が失敗");
  const purgeFailure = new Error("[UNIT_TEST]#498 チャンネルの削除が失敗");
  const errors: string[] = [];
  const logs: string[] = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
  vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  const cleanup = attachmentCleanupJob();
  const prior = attachmentPurgeJob();
  const run = vi.fn(async () => {
    throw purgeFailure;
  });
  const listener = createScheduledHandler([
    {
      ...cleanup,
      run: async () => {
        throw cleanupFailure;
      },
    },
    prior,
    { cron: cleanup.cron, name: "channel-purge", run },
  ]);
  const execution = Promise.resolve().then(() =>
    listener(
      createScheduledController({ cron: cleanup.cron }),
      env,
      createExecutionContext(),
    ),
  );
  await expect(execution).rejects.toMatchObject({
    errors: [cleanupFailure, purgeFailure],
  });
  expect(
    logs.some((entry) => entry.includes("attachment-purge：後始末を終了")),
  ).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  expect(errors).toEqual([
    expect.stringContaining(cleanup.name),
    expect.stringContaining("channel-purge"),
  ]);
});
