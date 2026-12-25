// #564 決定共有の1操作1件：同じ共有の操作（同じ操作キー）が再び届いても、案件のやり取りに保存される投稿は1件にする。
// 実サーバー・テスト用 DB を通して、保存の結果を API の層で確かめる（画面の押下・待ち・再送しないことは frontend の単体テストで確かめ、ここでは重ねない）。
// 確かめること：
//   ① AC-1：同じ操作キーで2回届く → 2回とも成功し、同じ投稿の ID が返り、保存は1件
//   ② AC-2：本文が同じでも、手動でやり直した共有（別の操作キー）は別の投稿として2件になる
//   ③ AC-1：保存の後に非公開の案件の参加者から外れた担当は、キーのない通常の投稿も同じ操作キーの再到着も 404（NOT_FOUND）で、
//      本文が同じ拒否になり、投稿の ID・操作キーを返さない
// 通信を途中で切る試験（初回の保存の後に応答だけが届かない）は、この E2E では扱わない（同じ操作キーの再到着として ① で代える）。
// 前提：e2e/seeds/case-decision-share-once.sql（[E2E_TEST]部署564・e2euser_case564_sharer（案件の参加者）・
//   取引先 テスト商事一操作一件 [E2E_TEST]（QDU）・進行中の案件 QDU-261223-0001）。
//   途中の状態の変更は case-decision-share-once-remove.sql（担当を参加者から外す）。
//   後始末は e2e/seeds/case-decision-share-once-cleanup.sql（シードの固定の ID を参照する行だけ）。開始前と後始末の両方で、
//   最後の SELECT の残数（この E2E の架空の送信者の受付を含む）が、全部の項目について出力にそろい、すべて 0 であることを確かめる
//   （出力が欠けた・項目が足りない・0 以外の値のときは通さない）。この E2E の利用者は、ほかの spec と共有しない。
// ログインの試行制限に当たらないよう、ログインは1回だけにし、前の確かめの結果に頼る確かめは1つの試験にまとめる。
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "./console-guard";
import { allowSessionCheck401 } from "./session-console";

const PASSWORD = "TestPass123!";
const LOGIN_ID = "e2euser_case564_sharer";
const ROOM = "01JTE2E00000000000S0010564";
const SAME_OPERATION_BODY =
  "【決定事項】[E2E_TEST]564 B案（取り外しと搬出を含む）で進めます";
const MANUAL_BODY = "【決定事項】[E2E_TEST]564 照明は省電力型にします";
const AFTER_REMOVAL_BODY = "【決定事項】[E2E_TEST]564 外れた後の再到着";

type Seed =
  | "case-decision-share-once.sql"
  | "case-decision-share-once-cleanup.sql"
  | "case-decision-share-once-remove.sql";

function seedFile(file: Seed) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function login(page: Page) {
  allowSessionCheck401(page);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(LOGIN_ID);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** 画面の決定共有と同じ形の要求（本文・指名なし・操作キー）。key を省くと通常の投稿 */
function post(page: Page, body: string, key?: string) {
  const origin = new URL(page.url()).origin;
  return page.request.post(`/api/rooms/${ROOM}/messages`, {
    headers: { Origin: origin },
    data: {
      body,
      mentions: [],
      ...(key === undefined ? {} : { decisionShareKey: key }),
    },
  });
}

/** 案件のやり取りに保存された、本文が一致する投稿の ID（返信は一覧に含まれない） */
async function postIdsWithBody(page: Page, body: string) {
  const response = await page.request.get(`/api/rooms/${ROOM}/messages`);
  expect(response.status()).toBe(200);
  const { items } = (await response.json()) as {
    items: { id: string; body: string }[];
  };
  return items.filter((item) => item.body === body).map((item) => item.id);
}

/** 後始末の最後の SELECT の項目（case-decision-share-once-cleanup.sql と同じ並び） */
const REMAINING = [
  "remaining_users",
  "remaining_departments",
  "remaining_clients",
  "remaining_cases",
  "remaining_case_channels",
  "remaining_rooms",
  "remaining_messages",
  "remaining_case_members",
  "remaining_sessions",
  "remaining_search_documents",
  "remaining_decision_share_receipts",
];

/**
 * 後始末の出力（端末でない実行の wrangler は、前置きの行の後に結果を JSON で出す）から残数の項目を読み、
 * 全部の項目がちょうど1回ずつあり、値がすべて 0 であることを確かめる
 */
function expectNothingRemains(output: string) {
  const found = [
    ...output.matchAll(/"(remaining_\w+)":\s*([^,\r\n}\]]+)/g),
  ].map(([, name, value]) => [name, (value ?? "").trim()] as const);
  expect(found.map(([name]) => name).sort()).toEqual([...REMAINING].sort());
  expect(found.filter(([, value]) => value !== "0")).toEqual([]);
}

/** 拒否の本文から、要求ごとに変わりうる識別子を除く（同じ拒否かを中身で比べるため） */
function comparable(text: string) {
  const body = JSON.parse(text) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(body).filter(
      ([key]) => key !== "traceId" && key !== "requestId",
    ),
  );
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  expectNothingRemains(await seedFile("case-decision-share-once-cleanup.sql"));
  await seedFile("case-decision-share-once.sql");
});
test.afterAll(async () => {
  expectNothingRemains(await seedFile("case-decision-share-once-cleanup.sql"));
});

test("#564 AC-1・AC-2: 同じ共有の操作の再到着は保存1件、手動のやり直しは2件、非公開の案件から外れた後は通常の投稿も再到着も 404", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);

  await test.step("① AC-1：同じ操作キーで2回届いても、同じ投稿の ID が返り、保存は1件", async () => {
    expect(await postIdsWithBody(page, SAME_OPERATION_BODY)).toEqual([]);
    const key = randomUUID();
    const first = await post(page, SAME_OPERATION_BODY, key);
    expect(first.status()).toBe(201);
    const firstId = ((await first.json()) as { id: string }).id;
    const again = await post(page, SAME_OPERATION_BODY, key);
    expect(again.status()).toBe(201);
    expect(((await again.json()) as { id: string }).id).toBe(firstId);
    expect(await postIdsWithBody(page, SAME_OPERATION_BODY)).toEqual([firstId]);
  });

  await test.step("② AC-2：本文が同じでも、別の操作キー（手動のやり直し）は別の投稿として2件", async () => {
    expect(await postIdsWithBody(page, MANUAL_BODY)).toEqual([]);
    const first = await post(page, MANUAL_BODY, randomUUID());
    expect(first.status()).toBe(201);
    const second = await post(page, MANUAL_BODY, randomUUID());
    expect(second.status()).toBe(201);
    const ids = [
      ((await first.json()) as { id: string }).id,
      ((await second.json()) as { id: string }).id,
    ];
    expect(ids[0]).not.toBe(ids[1]);
    expect((await postIdsWithBody(page, MANUAL_BODY)).sort()).toEqual(
      [...ids].sort(),
    );
  });

  await test.step("③ AC-1：保存の後に非公開の案件の参加者から外れると、通常の投稿も同じ操作キーの再到着も 404（NOT_FOUND）", async () => {
    const key = randomUUID();
    const saved = await post(page, AFTER_REMOVAL_BODY, key);
    expect(saved.status()).toBe(201);
    const savedId = ((await saved.json()) as { id: string }).id;

    await seedFile("case-decision-share-once-remove.sql");

    const normal = await post(page, AFTER_REMOVAL_BODY);
    const again = await post(page, AFTER_REMOVAL_BODY, key);
    // 非公開の案件の部屋は、参加していない人には「無い」ものとして扱う（既定の 404）
    expect(normal.status()).toBe(404);
    expect(again.status()).toBe(404);
    const againText = await again.text();
    expect(JSON.parse(againText)).toMatchObject({ code: "NOT_FOUND" });
    expect(comparable(againText)).toEqual(comparable(await normal.text()));
    expect(againText).not.toContain(savedId);
    expect(againText).not.toContain(key);
  });
});
