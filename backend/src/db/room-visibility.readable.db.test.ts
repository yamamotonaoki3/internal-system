import { env } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { afterEach, expect, it } from "vitest";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import { deactivateUser, insertDm } from "../../test/dm-fixtures";
import { createThreadWorld, seedParent } from "../../test/thread-fixtures";
import { withDatabase } from "./database";
import {
  messageReadableBy,
  roomArchivedForViewer,
  roomReadableBy,
  roomViewableBy,
} from "./room-visibility.sql";

const purging = new Set<string>();
afterEach(async () => {
  await cleanupPurgeScenario(purging);
  purging.clear();
});

function access(room: string, message: string, viewer: string) {
  return withDatabase(env, (db) =>
    db.get(sql`SELECT
      ${roomReadableBy(sql`${room}`, viewer)} AS room,
      ${messageReadableBy(sql`${message}`, viewer)} AS message,
      ${roomViewableBy(sql`${room}`, viewer)} AS writable,
      ${roomArchivedForViewer(sql`${room}`, viewer)} AS archived`),
  );
}

it("#499 2-6 AC-6（AC-2）: 部屋と投稿の取得条件は状態・種類・参加の組み合わせに従う", async () => {
  const { dept, alice, bob, carol } = await createThreadWorld("499_access");
  await insertManagedChannel("499 比較用非公開", {
    departmentId: dept.id,
    visibility: "private",
    members: [carol.userId],
  });
  let sequence = 0;
  for (const visibility of ["public", "private"] as const) {
    for (const purpose of ["normal", "case"] as const) {
      for (const state of ["active", "archived", "purging"] as const) {
        sequence += 1;
        const room = await insertManagedChannel(`499 閲覧 ${sequence}`, {
          departmentId: dept.id,
          visibility,
          purpose,
          members: [alice.userId, bob.userId],
        });
        const message = await seedParent(room, alice.userId, sequence);
        if (state !== "active") await markArchived(room, alice.userId);
        if (state === "purging") {
          purging.add(room);
          await markPurging(room, alice.userId);
        }
        for (const viewer of [bob, carol]) {
          const audience = visibility === "public" || viewer === bob;
          const readable = Number(
            audience &&
              (state === "active" ||
                (state === "archived" && purpose === "normal")),
          );
          expect(
            await access(room, message, viewer.userId),
            `${visibility}/${purpose}/${state}/${viewer === bob}`,
          ).toEqual({
            room: readable,
            message: readable,
            writable: Number(audience && state === "active"),
            archived: Number(audience && state !== "active"),
          });
        }
      }
    }
  }
});

it("#499 2-6 AC-6（AC-2）: 有効なDMの当事者だけが読み、無効になった社員は公開チャンネルも読めない", async () => {
  const { channel, alice, bob, carol } = await createThreadWorld("499_viewer");
  const dm = await insertDm(alice.userId, bob.userId);
  const directMessage = await seedParent(dm, bob.userId, 1);
  const message = await seedParent(channel, bob.userId, 2);
  expect(await access(dm, directMessage, alice.userId)).toEqual({
    room: 1,
    message: 1,
    writable: 1,
    archived: 0,
  });
  expect(await access(dm, directMessage, carol.userId)).toEqual({
    room: 0,
    message: 0,
    writable: 0,
    archived: 0,
  });
  await markArchived(channel, bob.userId);
  await deactivateUser(alice.userId);
  for (const [room, post] of [
    [dm, directMessage],
    [channel, message],
  ] as const) {
    expect(await access(room, post, alice.userId)).toEqual({
      room: 0,
      message: 0,
      writable: 0,
      archived: 0,
    });
  }
});
