// #561 5-2 AC-10〜AC-15（Issue の AC-1〜AC-6）、画面 S-07（S-17・S-35 から開く）：案件のスレッドの決定事項を、案件全体へ共有する流れを、
// 画面からバックエンドまで通して確かめる（実ブラウザ・実サーバー・テスト用 DB）。
// 流れ：担当 sharer が S-17 でスレッドを開き、確認画面を開いたまま戻る（送らない）→ キャンセル（送らない）
//   → 1つの連続した試験で：同僚の返信（reader を指名）を共有（決定文を編集・二重押下で1件）→ スレッドに加わっていない確認者 reader の未読が 0 → 1 になり、
//     開くと消える。指名・通知は引き継がれない。リンクで元のスレッド（対象の返信）を開く。返信の件数は変わらない → 非参加者 outsider には見えない
//   → 同僚 replier が S-35 から自分の返信を共有する → 別の案件で確認画面を開いている間に案件が終了すると、その時点で送れなくなる
//   → reader が確認画面を開いている間に参加者から外されると、喪失が確定した時点で画面を読み込み直して中身を隠す（送らない）。
// 前の試験の結果に頼る確かめは、同じ試験の中にまとめる。ほかの試験は、件数を開いた時点からの差で見るか、始めに前提（未読 0・共有 0 など）を確かめる。
// 画面の分岐の網羅は frontend の case-decision-share.test.tsx ほか、投稿の認可は backend の既存のテストで確かめ、ここでは重ねない。
// 前提：e2e/seeds/case-decision-share.sql（[E2E_TEST]部署561・e2euser_case561_sharer／_replier（両方の案件の参加者）／_reader（案件 A だけ）／
//   _outsider（非参加者）・取引先 テスト商事決定共有 [E2E_TEST]（QDS）・進行中の案件 QDS-261222-0001（A）・QDS-261222-0002（B））。
//   途中の状態の変更は case-decision-share-close.sql（B の終了）・case-decision-share-remove.sql（A から reader を外す）。
//   後始末は e2e/seeds/case-decision-share-cleanup.sql（シードの固定の ID を参照する行だけ。残数 0 を確かめる）。この E2E の利用者は、ほかの spec と共有しない。
// ログインの試行制限に当たらないよう、ログインは利用者ごとに1回だけにする（それぞれ別のブラウザのコンテキスト）。
// 自分で作ったページには console-guard の監視が付かないため、各ページに同じ監視を付け、最後に照合する（e2e/case-activity.spec.ts の型）。
import { execFile } from "node:child_process";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./console-guard";

const PASSWORD = "TestPass123!";
const CASE_A = "01JTE2E00000000000S0011561";
const CASE_B = "01JTE2E00000000000S0021561";
const PARENT_A = "01JTE2E00000000000S0030561";
const REPLY_A = "01JTE2E00000000000S0031561";
const PARENT_B = "01JTE2E00000000000S0040561";
const PARENT_A_TEXT = "[E2E_TEST]561空調の見積もりはどちらにしますか";
const REPLY_A_TEXT = "[E2E_TEST]561取り外しと搬出を含むB案にします";
/** 返信 A は reader を指名している（シードの message_mentions と既読の通知） */
const READER_MENTION = "@E2E決定共有の確認者";
const REPLY_A_BODY = `${READER_MENTION} ${REPLY_A_TEXT}`;
const REPLY_B_TEXT = "[E2E_TEST]561照明は省電力型にします";
const TITLE_A = "[E2E_TEST]561空調更新の案件";
const DESTINATION_A = `QDS-261222-0001　${TITLE_A}`;
const DESTINATION_B = "QDS-261222-0002　[E2E_TEST]561照明交換の案件";
// 指名の文字は残したまま直す（共有の投稿では指名にならないことを確かめる）
const DECISION = `${READER_MENTION} [E2E_TEST]561 B案（取り外しと搬出を含む）で進めます`;
const SHARER_NAME = "E2E決定共有の担当";
const REPLIER_NAME = "E2E決定共有の同僚";
const DIALOG = "決定事項を案件全体に共有";
const SHARED = "案件全体に共有しました";
const NOT_WRITABLE = "この案件のやり取りに今は投稿できないため、共有できません";
const CLOSED = "終了した案件のため、共有できません";
const PARTICIPANTS_ONLY = "参加者だけが見られます（非公開）";
const LOST_NOTICE =
  "この案件を表示できなくなったため、画面を読み込み直しました";
const REJECTION_TEXT =
  /Failed to load resource: the server responded with a status of (\d+)/;

type Seed =
  | "case-decision-share.sql"
  | "case-decision-share-cleanup.sql"
  | "case-decision-share-close.sql"
  | "case-decision-share-remove.sql";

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

type Rejection = { status: number; url: RegExp };

type Signed = {
  context: BrowserContext;
  page: Page;
  /** 仕様どおりの拒否として許す応答（場面ごとに足す） */
  allow: (rule: Rejection) => void;
  expectNoErrors: () => void;
};

async function signIn(
  browser: Browser,
  baseURL: string | undefined,
  loginId: string,
): Promise<Signed> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  // ログインの前のセッションの確認は、仕様どおり 401
  const rules: Rejection[] = [{ status: 401, url: /\/api\/auth\/session$/ }];
  const errors: string[] = [];
  const watch = (target: Page) => {
    target.on("console", (m) => {
      if (m.type() !== "error") return;
      const status = Number(REJECTION_TEXT.exec(m.text())?.[1]);
      const url = m.location().url;
      if (rules.some((rule) => rule.status === status && rule.url.test(url)))
        return;
      errors.push(`${m.text()} (${url})`);
    });
    target.on("pageerror", (e) => errors.push(String(e)));
  };
  watch(page);
  // リンクで開いた新しいタブにも、同じ監視を付ける
  context.on("page", watch);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  return {
    context,
    page,
    allow: (rule) => rules.push(rule),
    expectNoErrors: () =>
      expect(
        errors,
        `${loginId} のコンソールのエラー・処理されなかった例外`,
      ).toEqual([]),
  };
}

const roomLog = (page: Page) =>
  page.getByRole("log", { name: "メッセージ一覧" });
const pane = (page: Page) => page.getByRole("region", { name: "スレッド" });
const replyLog = (page: Page) =>
  pane(page).getByRole("log", { name: "返信一覧" });
const shareButton = (page: Page, author: string) =>
  pane(page).getByRole("button", { name: `${author}の返信を案件全体に共有` });
const dialog = (page: Page) => page.getByRole("dialog", { name: DIALOG });
const decisionPosts = (page: Page) =>
  roomLog(page).getByRole("listitem").filter({ hasText: "【決定事項】" });
const menu = (page: Page) =>
  page.getByRole("navigation", { name: "メインメニュー" });
const caseLinkA = (page: Page) =>
  menu(page).getByRole("link", { name: new RegExp(`^${escape(TITLE_A)}`) });
const bell = (page: Page) =>
  page.getByRole("banner").getByRole("link", { name: /^通知/ });

/** やり取りが出てから、決定事項の投稿の数を数える（前の試験の結果に頼らず、差で確かめるため） */
async function countDecisionPosts(page: Page, loaded: string) {
  await expect(roomLog(page)).toContainText(loaded);
  return decisionPosts(page).count();
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

let sharer: Signed | undefined;
let replier: Signed | undefined;
let reader: Signed | undefined;
let outsider: Signed | undefined;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser, baseURL }) => {
  await seedFile("case-decision-share-cleanup.sql");
  await seedFile("case-decision-share.sql");
  sharer = await signIn(browser, baseURL, "e2euser_case561_sharer");
  replier = await signIn(browser, baseURL, "e2euser_case561_replier");
  reader = await signIn(browser, baseURL, "e2euser_case561_reader");
  outsider = await signIn(browser, baseURL, "e2euser_case561_outsider");
});

test.afterAll(async () => {
  for (const opened of [sharer, replier, reader, outsider])
    await opened?.context.close();
  const output = await seedFile("case-decision-share-cleanup.sql");
  expect(output).toContain("remaining_users");
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
});

test("#561 AC-6: 確認画面を開いたまま、ブラウザで戻ってスレッドを閉じると、確認画面も閉じて何も投稿しない", async () => {
  const { page, expectNoErrors } = sharer as Signed;
  await page.goto(`/cases/${CASE_A}`);
  const before = await countDecisionPosts(page, PARENT_A_TEXT);
  const parentRow = roomLog(page)
    .getByRole("listitem")
    .filter({ hasText: PARENT_A_TEXT });
  await parentRow.getByRole("button", { name: /^返信 1 件/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`/cases/${CASE_A}\\?thread=${PARENT_A}$`),
  );
  await expect(replyLog(page)).toContainText(REPLY_A_TEXT);
  await shareButton(page, REPLIER_NAME).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(DESTINATION_A);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/cases/${CASE_A}$`));
  await expect(dialog(page)).toHaveCount(0);
  await expect(pane(page)).toHaveCount(0);
  await expect(decisionPosts(page)).toHaveCount(before);
  expectNoErrors();
});

test("#561 AC-2: キャンセルでは投稿は増えず、返信の入力欄の書きかけもそのまま", async () => {
  const { page, expectNoErrors } = sharer as Signed;
  await page.goto(`/cases/${CASE_A}?thread=${PARENT_A}`);
  await expect(replyLog(page)).toContainText(REPLY_A_TEXT);
  const before = await countDecisionPosts(page, PARENT_A_TEXT);
  const draft = "[E2E_TEST]561返信の書きかけ";
  await pane(page).getByRole("textbox", { name: "返信" }).fill(draft);
  await shareButton(page, REPLIER_NAME).click();
  await expect(dialog(page)).toContainText(DESTINATION_A);
  await dialog(page).getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(pane(page).getByRole("textbox", { name: "返信" })).toHaveValue(
    draft,
  );
  await expect(decisionPosts(page)).toHaveCount(before);
  // 後の場面のため、書きかけを消す（送らない）
  await pane(page).getByRole("textbox", { name: "返信" }).fill("");
  expectNoErrors();
});

test("#561 AC-1〜AC-6: S-17 で同僚の返信を決定文を直して共有すると、続けて押しても本人の名前の投稿が1件だけ増え、スレッドに加わっていない参加者の未読が 0 → 1 → 開いて解消し、指名・通知は増えず、リンクで元の返信を開ける。非参加者には見えない", async () => {
  const s = sharer as Signed;
  const r = reader as Signed;
  const o = outsider as Signed;

  // 前提：reader は案件 A を読み終えていて（未読 0）、未読の通知もない。共有の投稿はまだない
  await r.page.goto("/");
  await expect(caseLinkA(r.page)).toBeVisible();
  await expect(caseLinkA(r.page)).not.toHaveAccessibleName(/未読/);
  await expect(bell(r.page)).toHaveAccessibleName("通知");

  // 共有する：初期値は元の返信の本文（指名の文字を含む）。決定文を直し、続けて押しても1件
  await s.page.goto(`/cases/${CASE_A}?thread=${PARENT_A}`);
  await expect(replyLog(s.page)).toContainText(REPLY_A_TEXT);
  expect(await countDecisionPosts(s.page, PARENT_A_TEXT)).toBe(0);
  // 元の返信では指名として示される（下の「共有では指名にならない」の比較の基準）
  await expect(replyLog(s.page).locator(".mention")).toHaveCount(1);
  await shareButton(s.page, REPLIER_NAME).click();
  const box = dialog(s.page).getByRole("textbox", { name: "決定文" });
  await expect(box).toHaveValue(REPLY_A_BODY);
  await expect(dialog(s.page)).toContainText(DESTINATION_A);
  await expect(dialog(s.page)).toContainText(
    "元の返信を後から編集・削除しても、共有した内容は変わりません",
  );
  await box.fill(DECISION);
  const submit = dialog(s.page).getByRole("button", { name: "共有する" });
  await expect(submit).toBeEnabled();
  await submit.dblclick();
  await expect(dialog(s.page)).toHaveCount(0);
  await expect(pane(s.page).getByText(SHARED)).toBeVisible();

  const post = decisionPosts(s.page);
  await expect(post).toHaveCount(1);
  await expect(post).toContainText(SHARER_NAME);
  await expect(post).toContainText(DECISION);
  // 元のメンションの宛先は引き継がない：指名の文字は残るが、指名の印にならない
  await expect(post.locator(".mention")).toHaveCount(0);
  const link = post.getByRole("link", { name: "元のスレッドを開く" });
  await expect(link).toHaveAttribute(
    "href",
    new RegExp(`/cases/${CASE_A}\\?thread=${PARENT_A}&reply=${REPLY_A}$`),
  );
  // 共有は独立した投稿：スレッドの返信は増えず、元の返信の本文も変わらない
  await expect(replyLog(s.page).getByRole("listitem")).toHaveCount(1);
  await expect(replyLog(s.page)).toContainText(REPLY_A_BODY);
  await s.page.reload();
  await expect(decisionPosts(s.page)).toHaveCount(1);
  await expect(
    roomLog(s.page)
      .getByRole("listitem")
      .filter({ hasText: PARENT_A_TEXT })
      .getByRole("button", { name: /^返信 1 件/ }),
  ).toBeVisible();
  s.expectNoErrors();

  // reader：再読み込みなしで、通常の未読として 1 件が出る（全員への指名・別の強制通知はない）
  await expect(caseLinkA(r.page)).toHaveAccessibleName(
    new RegExp(`^${escape(TITLE_A)}\\s+未読 1件$`),
  );
  await r.page.reload();
  await expect(caseLinkA(r.page)).toHaveAccessibleName(
    new RegExp(`^${escape(TITLE_A)}\\s+未読 1件$`),
  );
  await expect(bell(r.page)).toHaveAccessibleName("通知");

  // 開くと読んだことになり、未読が消える（再読み込みしても戻らない）
  await caseLinkA(r.page).click();
  await expect(r.page).toHaveURL(new RegExp(`/cases/${CASE_A}$`));
  const shared = decisionPosts(r.page);
  await expect(shared).toHaveCount(1);
  await expect(shared).toContainText(SHARER_NAME);
  await expect(shared).toContainText(DECISION);
  await expect(shared.locator(".mention")).toHaveCount(0);
  await expect(caseLinkA(r.page)).not.toHaveAccessibleName(/未読/);
  await r.page.reload();
  await expect(decisionPosts(r.page)).toHaveCount(1);
  await expect(caseLinkA(r.page)).not.toHaveAccessibleName(/未読/);
  await expect(bell(r.page)).toHaveAccessibleName("通知");

  // リンクで、新しいタブに元のスレッドを開き、対象の返信が示される
  const [opened] = await Promise.all([
    r.context.waitForEvent("page"),
    decisionPosts(r.page)
      .getByRole("link", { name: "元のスレッドを開く" })
      .click(),
  ]);
  await expect(opened).toHaveURL(
    new RegExp(`/cases/${CASE_A}\\?thread=${PARENT_A}&reply=${REPLY_A}$`),
  );
  await expect(replyLog(opened)).toContainText(REPLY_A_TEXT);
  await expect(
    replyLog(opened).getByRole("listitem").filter({ hasText: REPLY_A_TEXT }),
  ).toBeFocused();
  await opened.close();
  r.expectNoErrors();

  // 非参加者には、案件のやり取りも、共有のリンク先のスレッドも見えない
  // リンク先のスレッドの取得は、閲覧の資格がないため仕様どおり断られる
  o.allow({
    status: 403,
    url: new RegExp(`/api/messages/${PARENT_A}/replies`),
  });
  o.allow({
    status: 404,
    url: new RegExp(`/api/messages/${PARENT_A}/replies`),
  });
  await o.page.goto(`/cases/${CASE_A}`);
  await expect(o.page.getByText(PARTICIPANTS_ONLY)).toBeVisible();
  await expect(o.page.getByText("【決定事項】")).toHaveCount(0);
  await expect(o.page.getByText(DECISION)).toHaveCount(0);
  await o.page.goto(`/cases/${CASE_A}?thread=${PARENT_A}&reply=${REPLY_A}`);
  await expect(o.page.getByText(PARTICIPANTS_ONLY)).toBeVisible();
  await expect(o.page.getByText(REPLY_A_TEXT)).toHaveCount(0);
  await expect(o.page.getByText(PARENT_A_TEXT)).toHaveCount(0);
  o.expectNoErrors();
});

test("#561 AC-1・AC-3: S-35 から開いたスレッドで、自分の返信を共有できる", async () => {
  const { page, expectNoErrors } = replier as Signed;
  await page.goto(`/cases/${CASE_A}`);
  const before = await countDecisionPosts(page, PARENT_A_TEXT);
  await page.goto(`/threads?thread=${PARENT_A}`);
  await expect(replyLog(page)).toContainText(REPLY_A_TEXT);
  await shareButton(page, REPLIER_NAME).click();
  await expect(dialog(page)).toContainText(DESTINATION_A);
  await dialog(page).getByRole("button", { name: "共有する" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(pane(page).getByText(SHARED)).toBeVisible();
  await page.goto(`/cases/${CASE_A}`);
  const posts = decisionPosts(page);
  await expect(posts).toHaveCount(before + 1);
  await expect(posts.filter({ hasText: REPLIER_NAME })).toHaveCount(1);
  expectNoErrors();
});

test("#561 AC-6: S-35 で確認画面を開いている間に案件が終了すると、その時点で送れなくなり、入口も消える", async () => {
  const { page, allow, expectNoErrors } = replier as Signed;
  // 終了の後の既読の更新など、終了した案件への書き込みは仕様どおり断られうる
  allow({ status: 409, url: /\/api\/(rooms|messages)\// });
  await page.goto(`/threads?thread=${PARENT_B}`);
  await expect(replyLog(page)).toContainText(REPLY_B_TEXT);
  // 前提：案件 B は進行中で、共有の入口がある（終了はこの試験の中で行う）
  await shareButton(page, REPLIER_NAME).click();
  const submit = dialog(page).getByRole("button", { name: "共有する" });
  await expect(dialog(page)).toContainText(DESTINATION_B);
  await expect(submit).toBeEnabled();

  await seedFile("case-decision-share-close.sql");
  // 返信の取得（2秒ごと）で書き込めないと分かった時点で送れなくなり、確かめ直して終了の理由に替わる
  await expect(submit).toBeDisabled();
  await expect(dialog(page)).toContainText(CLOSED);
  await expect(dialog(page)).not.toContainText(NOT_WRITABLE);
  await dialog(page).getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(shareButton(page, REPLIER_NAME)).toHaveCount(0);
  await page.goto(`/cases/${CASE_B}`);
  await expect(roomLog(page)).toContainText(
    "[E2E_TEST]561照明の型番を決めましょう",
  );
  await expect(decisionPosts(page)).toHaveCount(0);
  expectNoErrors();
});

test("#561 AC-6: 確認画面を開いている間に参加者から外されると、その時点で画面を読み込み直して中身を隠し、何も投稿しない", async () => {
  const { page, allow, expectNoErrors } = reader as Signed;
  // 外された後の取得は、仕様どおり断られる（確定の後の読み込み直しまでの間の取得を含む）
  allow({ status: 403, url: /\/api\// });
  allow({ status: 404, url: /\/api\// });
  const posts: string[] = [];
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      /\/api\/rooms\/[^/]+\/messages$/.test(new URL(request.url()).pathname)
    )
      posts.push(request.url());
  });
  await page.goto(`/cases/${CASE_A}?thread=${PARENT_A}`);
  await expect(replyLog(page)).toContainText(REPLY_A_TEXT);
  await shareButton(page, REPLIER_NAME).click();
  await expect(dialog(page)).toContainText(DESTINATION_A);
  await expect(
    dialog(page).getByRole("button", { name: "共有する" }),
  ).toBeEnabled();

  // 確認中に、別の社員が reader を参加者から外した
  await seedFile("case-decision-share-remove.sql");
  // 喪失が確定すると、画面を読み込み直す。案件は概要だけ（参加者だけ）になり、確認画面・スレッドの中身・決定文は出ない
  await expect(page.getByText(LOST_NOTICE)).toBeVisible();
  await expect(page.getByText(PARTICIPANTS_ONLY)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByText(REPLY_A_TEXT)).toHaveCount(0);
  await expect(page.getByText("【決定事項】")).toHaveCount(0);
  expect(posts).toEqual([]);
  expectNoErrors();
});
