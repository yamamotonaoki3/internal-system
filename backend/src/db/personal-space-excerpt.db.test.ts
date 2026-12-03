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
import { toStoredBody } from "./message-body";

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
