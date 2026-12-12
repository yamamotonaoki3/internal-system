import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import {
  channelVersion,
  manageAudits,
  managedChannelRow,
  manageTraceId,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import { makeOwner } from "../../test/department-fixtures";
import { createThreadWorld } from "../../test/thread-fixtures";
import { ChannelManageConflictError, withChannels } from "./channel.repository";

const purging = new Set<string>();
afterEach(async () => {
  await cleanupPurgeScenario(purging);
  purging.clear();
});

it.each(["削除中", "アーカイブ中の部署専用"] as const)(
  "#499 AC-3: %s の説明を変えるSQLは前提の確認で取り消す",
  async (state) => {
    const { alice, dept, channel } = await createThreadWorld("499_manage_sql");
    await makeOwner(alice.userId, dept.id);
    const room = state === "削除中" ? channel : dept.dedicatedChannelId;
    await markArchived(room, alice.userId);
    if (state === "削除中") {
      purging.add(room);
      await markPurging(room, alice.userId);
    }
    const version = await channelVersion(room);
    const before = await managedChannelRow(room);
    await expect(
      withChannels(env, (repository) =>
        repository.update({
          roomId: room,
          actorId: alice.userId,
          version,
          description: "[E2E_TEST] #499 説明",
          traceId: manageTraceId(),
        }),
      ),
    ).rejects.toBeInstanceOf(ChannelManageConflictError);
    expect(await managedChannelRow(room)).toEqual(before);
    expect(await manageAudits(room)).toEqual([]);
  },
);
