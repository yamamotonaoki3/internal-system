import {
  withChannelPurges,
  type ChannelPurgeRepository,
} from "../db/channel-purge.repository";
import { createLogger, type Logger } from "../lib/logger/logger";
import type { CronJob } from "../scheduled";
import {
  attachmentDatabaseErrorForLog,
  attachmentStorageErrorDetails,
} from "./attachment.service";

const LEASE_MS = 120_000;
const CHUNK = { indexes: 500, attachments: 100, messages: 100 } as const;
const OBJECTS_PER_CALL = 1000;
// 既存ジョブの最大 912 問い合わせに加算して、D1 の 1,000 問い合わせ以内に収める。
const CRON_ROOM_LIMIT = 3;
const CRON_TIME_MS = 30_000;
const CRON_ROOM_BUDGET = { steps: 8, timeMs: 10_000 };
export const REQUEST_PURGE_BUDGET = { steps: 12, timeMs: 20_000 };

type Budget = { steps: number; timeMs: number };
type Counts = {
  steps: number;
  deletedMessages: number;
  deletedAttachments: number;
  failedObjects: number;
  completed: boolean;
};
type ChunkResult = "empty" | "more" | "lost";
type PurgeChunk = { step: string; run: () => Promise<ChunkResult> };

function purgeChunks(
  env: Env,
  repository: ChannelPurgeRepository,
  roomId: string,
  token: string,
  counts: Counts,
  logger: Logger,
): PurgeChunk[] {
  async function deleteObjects(keys: string[]) {
    for (let start = 0; start < keys.length; start += OBJECTS_PER_CALL) {
      const group = keys.slice(start, start + OBJECTS_PER_CALL);
      try {
        await env.ATTACHMENTS.delete(group);
      } catch (error) {
        counts.failedObjects += group.length;
        logger.error("channel-purge：保存物の削除に失敗した", {
          roomId,
          failedObjects: group.length,
          error: attachmentStorageErrorDetails(error),
        });
        throw new Error("保存物の削除に失敗しました", { cause: error });
      }
    }
  }

  async function deleteMessages(replies: boolean): Promise<ChunkResult> {
    const ids = await repository.nextMessageChunk(
      roomId,
      replies,
      CHUNK.messages,
    );
    if (ids.length === 0) return "empty";
    const attachments = await repository.attachmentsOf(roomId, ids);
    await deleteObjects(attachments.map(({ storageKey }) => storageKey));
    if (
      !(await repository.deleteMessageChunk(
        roomId,
        token,
        ids,
        attachments.map(({ id }) => id),
      ))
    )
      return "lost";
    counts.deletedMessages += ids.length;
    counts.deletedAttachments += attachments.length;
    return "more";
  }

  return [
    {
      step: "index",
      async run() {
        const ids = await repository.nextIndexIds(roomId, CHUNK.indexes);
        if (ids.length === 0) return "empty";
        return (await repository.deleteIndexChunk(roomId, token, ids))
          ? "more"
          : "lost";
      },
    },
    {
      step: "pending-attachments",
      async run() {
        const rows = await repository.nextPendingAttachments(
          roomId,
          CHUNK.attachments,
        );
        if (rows.length === 0) return "empty";
        await deleteObjects(rows.map(({ storageKey }) => storageKey));
        if (
          !(await repository.deletePendingAttachments(
            roomId,
            token,
            rows.map(({ id }) => id),
          ))
        )
          return "lost";
        counts.deletedAttachments += rows.length;
        return "more";
      },
    },
    { step: "replies", run: () => deleteMessages(true) },
    { step: "messages", run: () => deleteMessages(false) },
    {
      step: "storage-cleanup",
      async run() {
        const keys = await repository.nextStorageCleanup(
          roomId,
          CHUNK.attachments,
        );
        if (keys.length === 0) return "empty";
        await deleteObjects(keys);
        return (await repository.deleteStorageCleanup(roomId, token, keys))
          ? "more"
          : "lost";
      },
    },
  ];
}

async function releaseLease(
  repository: ChannelPurgeRepository,
  roomId: string,
  token: string,
  logger: Logger,
) {
  try {
    await repository.releaseLease(roomId, token);
  } catch (error) {
    logger.error("channel-purge：リースを解放できなかった", {
      roomId,
      error: attachmentDatabaseErrorForLog(error),
    });
  }
}

export function runChannelPurge(
  env: Env,
  roomId: string,
  budget: Budget,
  logger: Logger,
) {
  return withChannelPurges(env, async (repository) => {
    const deadline = Date.now() + budget.timeMs;
    const counts: Counts = {
      steps: 0,
      deletedMessages: 0,
      deletedAttachments: 0,
      failedObjects: 0,
      completed: false,
    };
    let step = "lease";
    let token: string | null = null;
    const canContinue = () =>
      counts.steps < budget.steps && Date.now() < deadline;
    try {
      token = await repository.acquireLease(roomId, LEASE_MS);
      if (token === null) return;
      logger.info("channel-purge：実行を開始", { roomId });
      for (const chunk of purgeChunks(
        env,
        repository,
        roomId,
        token,
        counts,
        logger,
      )) {
        step = chunk.step;
        for (;;) {
          if (!canContinue()) return;
          counts.steps += 1;
          const result = await chunk.run();
          if (result === "empty") break;
          if (result === "lost") return;
        }
      }
      step = "finalize";
      if (!canContinue()) return;
      const remaining = await repository.countStorageOperations(roomId);
      if (remaining > 0) {
        logger.warn(
          "channel-purge：添付の保存記録が残っているため完了を保留した",
          { roomId, remaining },
        );
        return;
      }
      if (!canContinue()) return;
      counts.steps += 1;
      counts.completed = await repository.finalize(roomId, token);
    } catch (error) {
      const classification = counts.failedObjects > 0 ? "storage" : "database";
      logger.error("channel-purge：裏の削除が途中で止まった", {
        roomId,
        step,
        classification,
        ...(classification === "database"
          ? { error: attachmentDatabaseErrorForLog(error) }
          : {}),
      });
      throw new Error(
        `チャンネルの削除に失敗しました (${step}, ${classification})`,
        { cause: error },
      );
    } finally {
      if (token !== null) {
        if (!counts.completed)
          await releaseLease(repository, roomId, token, logger);
        logger.info("channel-purge：実行を終了", { roomId, ...counts });
      }
    }
  });
}

export function channelPurgeJob(): CronJob {
  return {
    cron: "17 18 * * *", // UTC 18:17、日本時間 03:17
    name: "channel-purge",
    async run(env) {
      const logger = createLogger();
      const deadline = Date.now() + CRON_TIME_MS;
      const roomIds = await withChannelPurges(env, (repository) =>
        repository.listUnfinished(CRON_ROOM_LIMIT),
      );
      const failures: unknown[] = [];
      for (const roomId of roomIds) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          await runChannelPurge(
            env,
            roomId,
            {
              ...CRON_ROOM_BUDGET,
              timeMs: Math.min(CRON_ROOM_BUDGET.timeMs, remaining),
            },
            logger,
          );
        } catch (error) {
          logger.error("channel-purge：削除を再開できなかった", { roomId });
          failures.push(error);
        }
      }
      if (failures.length > 0)
        throw new AggregateError(
          failures,
          "一部のチャンネルの削除が失敗しました",
        );
    },
  };
}
