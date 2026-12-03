import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  TAG,
  channel,
  cleanupPersonalSpace,
  itemList,
  makeFolder,
  makeItem,
  register,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-4・AC-5: 登録の部屋は元から求め、他人のフォルダへの登録を拒否する", async () => {
  const { a, b } = people;
  const t = await seedTargets(people);
  const foreignFolder = await makeFolder(b.token, TAG + "他人の登録先");
  expect(
    (await register(a.token, "channel", t.publicRoom, foreignFolder.id)).status,
  ).toBe(404);
  for (const [type, id, roomId] of [
    ["message", t.message, t.privateRoom],
    ["file", t.file, t.privateRoom],
    ["case", t.project.id, t.project.roomId],
  ] as const) {
    const item = await makeItem(a.token, type, id);
    expect(
      await env.DB.prepare(
        "SELECT access_room_id, user_id FROM personal_items WHERE id = ?",
      )
        .bind(item.itemId)
        .first(),
    ).toEqual({ access_room_id: roomId, user_id: a.userId });
  }
});

it("#420 2-8 AC-2・AC-4: 登録のページ送りに重複や欠落がなく、カーソルを別のフォルダへ流用できない", async () => {
  const { a, department } = people;
  const folder = await makeFolder(a.token, TAG + "範囲");
  const seen: string[] = [];
  for (let n = 1; n <= 21; n++) {
    const room = await channel(`ページ ${n}`, department);
    seen.push((await makeItem(a.token, "channel", room, folder.id)).itemId);
  }
  const first = await apiRequest("GET", itemList(folder.id), {
    token: a.token,
  });
  const page = (await first.json()) as {
    items: { itemId: string }[];
    nextCursor: string;
  };
  expect(page.items.map((item) => item.itemId)).toEqual(
    seen.slice(1).reverse(),
  );
  const query = `&cursor=${encodeURIComponent(page.nextCursor)}`;
  const second = await apiRequest("GET", itemList(folder.id) + query, {
    token: a.token,
  });
  expect(await second.json()).toMatchObject({
    items: [{ itemId: seen[0] }],
    nextCursor: null,
  });
  const wrong = await apiRequest("GET", itemList() + query, { token: a.token });
  expect(wrong.status).toBe(422);
  expect(await wrong.json()).toMatchObject({ fields: ["cursor"] });
});
