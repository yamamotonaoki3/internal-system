import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import cleanupSql from "../../db/seeds/cleanup.sql?raw";
import {
  cleanupPersonalSpace,
  insertPersonalFolder,
  personalItemStatement,
  seedPeople,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";

afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-4: 共通の後始末は登録とフォルダを利用者より先に消し、残数を報告する", async () => {
  const { a } = await seedPeople();
  const folderId = await insertPersonalFolder(
    a.userId,
    "[UNIT_TEST]後始末",
    "[unit_test]後始末",
  );
  const id = testId("420ITEM");
  const roomId = testId("420ROOM");
  await personalItemStatement({
    id,
    userId: a.userId,
    type: "channel",
    targetId: roomId,
    roomId,
    folderId,
  }).run();
  const statements = cleanupSql
    .replaceAll(/^\s*--.*$/gm, "")
    .split(/;\s*\n/)
    .map((text) => text.trim())
    .filter(Boolean);
  const results = await env.DB.batch(
    statements.map((statement) => env.DB.prepare(statement)),
  );
  expect(results.flatMap((result) => result.results)).toContainEqual(
    expect.objectContaining({
      remaining_personal_items: 0,
      remaining_personal_folders: 0,
    }),
  );
  expect(
    await env.DB.prepare("SELECT id FROM personal_items WHERE id = ?")
      .bind(id)
      .first(),
  ).toBeNull();
  expect(
    await env.DB.prepare("SELECT id FROM personal_folders WHERE id = ?")
      .bind(folderId)
      .first(),
  ).toBeNull();
});
