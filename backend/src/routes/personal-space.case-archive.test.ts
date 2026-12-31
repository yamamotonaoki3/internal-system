// #151（151-b）B-13：アーカイブ中の案件の部屋は、個人スペースで「アーカイブ」と表示され（参加者の本人にだけ）、新しく登録できない。
// 登録（W20）は状態が available でなければ 404。登録済みの項目は残り、案件番号・件名は返さない。
// データは架空（testuser_420_・[UNIT_TEST]）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import {
  cleanupPersonalSpace,
  itemList,
  makeItem,
  register,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(async () => {
  // アーカイブの記録は、部屋（チャンネル）より先に消す（外部キーの順）
  await env.DB.prepare(
    "DELETE FROM channel_archive_events WHERE reason IS NULL AND archived_by IN (SELECT id FROM users WHERE login_id LIKE 'testuser_420_%')",
  ).run();
  await cleanupPersonalSpace();
});

it("#151 AC-5 B-13: アーカイブ後、登録済みの案件は sourceStatus archived で案件番号・件名を返さず、新規の登録は 404", async () => {
  const t = await seedTargets(people);
  const { a, owner } = people;
  await makeItem(a.token, "case", t.project.id);
  await archiveCaseRoom(t.project.roomId, owner.userId);

  const list = await apiRequest("GET", itemList(), { token: a.token });
  expect(list.status).toBe(200);
  const items = ((await list.json()) as { items: Record<string, unknown>[] })
    .items;
  const item = items.find((i) => i.targetType === "case");
  expect(item).toMatchObject({
    sourceStatus: "archived",
    display: null,
    destination: null,
  });

  // まだ登録していない人は、同じ案件を新しく登録できない
  const again = await register(owner.token, "case", t.project.id);
  expect(again.status).toBe(404);
});
