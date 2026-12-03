import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  FOLDERS,
  ITEMS,
  TAG,
  channel,
  cleanupPersonalSpace,
  makeFolder,
  makeItem,
  register,
  seedPeople,
} from "../../test/personal-space-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it("#420 2-8 AC-7: 同じ対象を同時に登録しても一つだけ作り、同じ登録を返す", async () => {
  const { a, department } = people;
  const room = await channel("同時の登録", department);
  const responses = await Promise.all([
    register(a.token, "channel", room),
    register(a.token, "channel", room),
  ]);
  expect(responses.map((response) => response.status).sort()).toEqual([
    200, 201,
  ]);
  const bodies = await Promise.all(
    responses.map(
      async (response) => (await response.json()) as { itemId: string },
    ),
  );
  expect(new Set(bodies.map((body) => body.itemId)).size).toBe(1);
  expect(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM personal_items WHERE user_id = ?",
    )
      .bind(a.userId)
      .first(),
  ).toEqual({ n: 1 });
});

it("#420 2-8 AC-2: 同じ名前の作成は片方だけが成功する", async () => {
  const statuses = await Promise.all(
    ["ALPHA", "alpha"].map(
      async (name) =>
        (
          await apiRequest("POST", FOLDERS, {
            token: people.a.token,
            body: { name: TAG + name },
          })
        ).status,
    ),
  );
  expect(statuses.sort()).toEqual([201, 409]);
});

it.each(["move-first", "delete-first"])(
  "#420 2-8 AC-2: 移動と削除の順が %s でも消えたフォルダへの登録は残らない",
  async (order) => {
    const { a, department } = people;
    const room = await channel("同時の移動", department);
    const folder = await makeFolder(a.token, TAG + "移動対象");
    const item = await makeItem(a.token, "channel", room);
    const move = () =>
      apiRequest("PATCH", `${ITEMS}/${item.itemId}`, {
        token: a.token,
        body: { folderId: folder.id },
      });
    const remove = () =>
      apiRequest("DELETE", `${FOLDERS}/${folder.id}`, { token: a.token });
    if (order === "move-first") {
      expect((await move()).status).toBe(200);
      expect((await remove()).status).toBe(204);
    } else {
      expect((await remove()).status).toBe(204);
      expect((await move()).status).toBe(404);
    }
    expect(
      await env.DB.prepare("SELECT folder_id FROM personal_items WHERE id = ?")
        .bind(item.itemId)
        .first(),
    ).toEqual({ folder_id: null });
  },
);
