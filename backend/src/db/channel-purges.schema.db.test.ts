import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("#498 2-6 AC-8（AC-2）: 削除の記録・閲覧者・保存先を保持する表と処理に使う索引がある", async () => {
  const { results } = await env.DB.prepare(
    `SELECT name, sql FROM sqlite_master WHERE name IN (
      'channel_purges', 'channel_purge_viewers', 'attachment_storage_operations',
      'channel_purges_unfinished_idx', 'channels_archive_guard_unique', 'thread_read_positions_parent_message_id_idx'
    )`,
  ).all<{ name: string; sql: string }>();
  const schema = new Map(results.map(({ name, sql }) => [name, sql]));
  expect(schema.size).toBe(6);
  expect(schema.get("channel_purges")).toMatch(
    /FOREIGN KEY\s*\([`"]guard_room_id[`"],\s*[`"]guard_archived_at[`"]\)/i,
  );
  expect(schema.get("channel_purges")).toMatch(/ON DELETE SET NULL/i);
  expect(schema.get("channel_purges")).toMatch(/lease_token/i);
  expect(schema.get("channel_purge_viewers")).toMatch(
    /PRIMARY KEY\s*\([`"]room_id[`"],\s*[`"]user_id[`"]\)/i,
  );
  expect(schema.get("attachment_storage_operations")).toMatch(
    /CHECK.*uploading.*cleanup/is,
  );
  expect(schema.get("channel_purges_unfinished_idx")).toMatch(
    /WHERE .*completed_at.*IS NULL/i,
  );
  expect(schema.get("thread_read_positions_parent_message_id_idx")).toMatch(
    /parent_message_id/i,
  );
});
