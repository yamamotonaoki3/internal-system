import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupPurgeScenario,
  seedPurgeView,
  seedPurgeViewers,
} from "../../test/channel-purge-fixtures";
import {
  ITEMS,
  itemList,
  personalItemStatement,
} from "../../test/personal-space-fixtures";
import { testId } from "../../test/role-fixtures";

const rooms = new Set<string>();
const itemId = testId("498ITEM");
afterEach(async () => {
  await env.DB.prepare("DELETE FROM personal_items WHERE id = ?")
    .bind(itemId)
    .run();
  await cleanupPurgeScenario(rooms);
  rooms.clear();
});

it("#498 2-6 AC-7（AC-5）: 削除済みの登録を外せるのは登録した本人だけ", async () => {
  const { member, outsider } = await seedPurgeViewers();
  const roomId = await seedPurgeView(rooms, {
    actor: member.userId,
    visibility: "public",
    state: "deleted",
  });
  await personalItemStatement({
    id: itemId,
    userId: member.userId,
    type: "channel",
    roomId,
    targetId: roomId,
  }).run();
  const path = `${ITEMS}/${itemId}`;
  expect(
    (await apiRequest("DELETE", path, { token: outsider.token })).status,
  ).toBe(404);
  const before = await apiRequest("GET", itemList(), { token: member.token });
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({
    items: [{ itemId, sourceStatus: "deleted" }],
  });
  expect(
    (await apiRequest("DELETE", path, { token: member.token })).status,
  ).toBe(204);
  const after = await apiRequest("GET", itemList(), { token: member.token });
  expect(after.status).toBe(200);
  expect(await after.json()).toMatchObject({ items: [] });
});
