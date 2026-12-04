import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupPersonalSpace,
  itemList,
  makeItem,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { withDatabase } from "./database";
import { toStoredBody } from "./message-body";
import { personalItemsSelect } from "./personal-item.sql";

afterEach(cleanupPersonalSpace);

it("#436 2-8 AC-3・AC-5・AC-6 SH-03: 閲覧できる投稿だけ本文を文字で抜粋する", async () => {
  const people = await seedPeople();
  const { a } = people;
  const { message, privateRoom } = await seedTargets(people);
  const item = await makeItem(a.token, "message", message);
  const samples = [
    [toStoredBody(""), ""],
    ["\n\r\n", ""],
    ["字", "字"],
    ["**要点**\n\t次の   行", "要点 次の 行"],
    ["字".repeat(80), "字".repeat(80)],
    ["字".repeat(81), "字".repeat(80) + "…"],
    ["😀".repeat(79) + "字", "😀".repeat(79) + "字"],
    ["字".repeat(79) + "😀追", "字".repeat(79) + "😀…"],
  ];
  for (const [body, excerpt] of samples) {
    await env.DB.prepare("UPDATE messages SET body = ? WHERE id = ?")
      .bind(body, message)
      .run();
    const response = await apiRequest("GET", itemList(), { token: a.token });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ itemId: item.itemId, display: { excerpt } }],
    });
  }

  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(privateRoom, a.userId)
    .run();
  const response = await apiRequest("GET", itemList(), { token: a.token });
  expect(await response.json()).toMatchObject({
    items: [
      {
        itemId: item.itemId,
        sourceStatus: "inaccessible",
        display: null,
        destination: null,
      },
    ],
  });
});

it("#436 2-8 AC-3・AC-5: 抜粋が空でも書式だけの本文と添付を区別する", async () => {
  const people = await seedPeople();
  const { a } = people;
  const { file, message } = await seedTargets(people);
  const item = await makeItem(a.token, "message", message);
  const samples = [
    { body: ">", hasBody: true, hasAttachments: true },
    { body: toStoredBody(""), hasBody: false, hasAttachments: true },
    { body: "\n\t", hasBody: false, hasAttachments: true },
    { body: ">", hasBody: true, hasAttachments: false },
    { body: toStoredBody(""), hasBody: false, hasAttachments: false },
  ];
  for (const { body, hasBody, hasAttachments } of samples) {
    await env.DB.batch([
      env.DB.prepare("UPDATE messages SET body = ? WHERE id = ?").bind(
        body,
        message,
      ),
      env.DB.prepare(
        "UPDATE message_attachments SET deleted_at = ? WHERE id = ?",
      ).bind(hasAttachments ? null : "2026-12-04T00:00:00.000Z", file),
    ]);
    const response = await apiRequest("GET", itemList(), { token: a.token });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [
        {
          itemId: item.itemId,
          display: { excerpt: "", hasBody, hasAttachments },
        },
      ],
    });
  }
});

it("#436 2-8 AC-5・AC-6: 一覧の SQL は閲覧できる投稿の登録にだけ本文を返す", async () => {
  const people = await seedPeople();
  const { a } = people;
  const { message, file, privateRoom } = await seedTargets(people);
  const text = "[UNIT_TEST]436 登録した投稿の本文";
  await env.DB.prepare("UPDATE messages SET body = ? WHERE id = ?")
    .bind(text, message)
    .run();
  const savedMessage = await makeItem(a.token, "message", message);
  const savedFile = await makeItem(a.token, "file", file);
  const read = () =>
    withDatabase(env, (db) =>
      db.all<{ itemId: string; storedBody: string | null }>(
        personalItemsSelect(a.userId, {
          folder: "none",
          limit: 20,
          includeCase: true,
          includeDirect: true,
        }),
      ),
    );

  const visible = await read();
  expect(visible).toHaveLength(2);
  expect(visible).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        itemId: savedMessage.itemId,
        storedBody: text,
      }),
      expect.objectContaining({ itemId: savedFile.itemId, storedBody: null }),
    ]),
  );
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(privateRoom, a.userId)
    .run();
  const hidden = await read();
  expect(hidden).toHaveLength(2);
  expect(hidden.map(({ storedBody }) => storedBody)).toEqual([null, null]);
});
