import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  cleanupPersonalSpace,
  insertPersonalFolder,
  personalItemStatement,
  seedPeople,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-4・AC-7: 対象は本人の中で一意で、種類の制約を持つ", async () => {
  const targetId = testId("420TARGET");
  const input = {
    userId: people.a.userId,
    targetId,
    roomId: targetId,
    type: "channel",
  };
  await personalItemStatement({ ...input, id: testId("420ITEM") }).run();
  await expect(
    personalItemStatement({ ...input, id: testId("420ITEM") }).run(),
  ).rejects.toThrow(/UNIQUE/);
  await personalItemStatement({
    ...input,
    id: testId("420ITEM"),
    userId: people.b.userId,
  }).run();
  await expect(
    personalItemStatement({
      ...input,
      id: testId("420ITEM"),
      type: "unsupported",
    }).run(),
  ).rejects.toThrow(/CHECK/);
});

it("#420 2-8 AC-2・AC-4: フォルダ名の一意性と登録先の外部キーは利用者を含む", async () => {
  const { a, b } = people;
  await insertPersonalFolder(a.userId, "[UNIT_TEST]Alpha", "[unit_test]alpha");
  await expect(
    insertPersonalFolder(a.userId, "[UNIT_TEST]ALPHA", "[unit_test]alpha"),
  ).rejects.toThrow(/UNIQUE/);
  const folderId = await insertPersonalFolder(
    b.userId,
    "[UNIT_TEST]Alpha",
    "[unit_test]alpha",
  );
  const roomId = testId("420ROOM");
  const row = {
    id: testId("420ITEM"),
    userId: a.userId,
    type: "channel",
    targetId: roomId,
    roomId,
  };
  await expect(
    personalItemStatement({ ...row, folderId }).run(),
  ).rejects.toThrow(/FOREIGN KEY/);
  await personalItemStatement(row).run();
  const info = await env.DB.prepare("PRAGMA table_info(personal_folders)").all<{
    name: string;
  }>();
  expect(info.results.map((column) => column.name)).toEqual([
    "id",
    "user_id",
    "name",
    "name_key",
    "created_at",
    "updated_at",
  ]);
});
