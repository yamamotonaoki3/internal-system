import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  AT,
  ITEMS,
  TAG,
  cleanupPersonalSpace,
  itemList,
  makeFolder,
  makeItem,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { deletePurgedRow } from "../db/attachment-delete.sql";
import { withDatabase } from "../db/database";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-6: 添付の後始末の前後で、削除の事実は閲覧資格がある人だけに返す", async () => {
  const t = await seedTargets(people);
  const { a, owner } = people;
  await makeItem(a.token, "file", t.file);
  await makeItem(owner.token, "file", t.file);
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(t.privateRoom, owner.userId)
    .run();
  await env.DB.prepare(
    "UPDATE message_attachments SET deleted_at = ? WHERE id = ?",
  )
    .bind(AT, t.file)
    .run();
  const expectStatus = async (token: string, sourceStatus: string) => {
    const response = await apiRequest("GET", itemList(), { token });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      items: [
        { targetId: t.file, sourceStatus, display: null, destination: null },
      ],
    });
    expect(JSON.stringify(data)).not.toContain(t.privateRoom);
  };
  await expectStatus(a.token, "deleted");
  await expectStatus(owner.token, "inaccessible");
  expect(await withDatabase(env, (db) => deletePurgedRow(db, t.file))).toBe(1);
  await expectStatus(a.token, "deleted");
  await expectStatus(owner.token, "inaccessible");
});

it("#420 2-8 AC-4・AC-6: 案件から外された後は案件番号・件名もリンクも返らず、登録を解除できる", async () => {
  const t = await seedTargets(people);
  const { a } = people;
  const item = await makeItem(a.token, "case", t.project.id);
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(t.project.roomId, a.userId)
    .run();
  const response = await apiRequest("GET", itemList(), { token: a.token });
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data).toMatchObject({
    items: [
      {
        itemId: item.itemId,
        sourceStatus: "inaccessible",
        display: null,
        destination: null,
      },
    ],
  });
  expect(JSON.stringify(data)).not.toContain(t.project.caseNumber);
  expect(JSON.stringify(data)).not.toContain(t.project.title);
  expect(
    (await apiRequest("DELETE", `${ITEMS}/${item.itemId}`, { token: a.token }))
      .status,
  ).toBe(204);
  expect(
    await env.DB.prepare("SELECT title FROM cases WHERE id = ?")
      .bind(t.project.id)
      .first(),
  ).toEqual({ title: t.project.title });
});

it("#420 2-8 AC-6・AC-8: アーカイブを復元すると元のフォルダで表示され、資格を失った人にはアーカイブを明かさない", async () => {
  const t = await seedTargets(people);
  const { a, owner } = people;
  const folder = await makeFolder(a.token, TAG + "アーカイブの試験");
  const item = await makeItem(a.token, "channel", t.privateRoom, folder.id);
  await makeItem(owner.token, "channel", t.privateRoom);
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(t.privateRoom, owner.userId)
    .run();
  await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
    .bind(AT, t.privateRoom)
    .run();
  expect(
    await (
      await apiRequest("GET", itemList(folder.id), { token: a.token })
    ).json(),
  ).toMatchObject({
    items: [
      {
        itemId: item.itemId,
        folderId: folder.id,
        sourceStatus: "archived",
        display: null,
        destination: null,
      },
    ],
  });
  expect(
    await (await apiRequest("GET", itemList(), { token: owner.token })).json(),
  ).toMatchObject({
    items: [{ sourceStatus: "inaccessible", display: null, destination: null }],
  });
  await env.DB.prepare(
    "UPDATE channels SET deleted_at = NULL WHERE room_id = ?",
  )
    .bind(t.privateRoom)
    .run();
  expect(
    await (
      await apiRequest("GET", itemList(folder.id), { token: a.token })
    ).json(),
  ).toMatchObject({
    items: [
      {
        itemId: item.itemId,
        folderId: folder.id,
        sourceStatus: "available",
        display: { name: TAG + "非公開" },
      },
    ],
  });
});
