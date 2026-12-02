// #342（342-A）AC-1〜AC-10（計画 plan342a2 の 7 節の E1〜E6）、画面 S-17・S-35：ブラウザの「戻る」で文書が丸ごと戻る場合（bfcache）の守り。
// 文書を離れる（pagehide）ときに、案件の中身を持つ包みを、その場で隠す。戻った（pageshow）ときは、セッションを新しく確かめてから、
// 対象の案件を全件確かめ、全件が参加者なら、入力・画面の状態を保ったまま外す。確かめられなければ隠したまま再試行。外された・403・401・別の利用者なら、
// 覆いを保ったまま、新しい文書に置き換わる。
// 【言えること・言えないこと】Playwright は既定で bfcache を使わず、実際の保存・復元を再現できない。ここでは、page.evaluate の中で
//   PageTransitionEvent（pagehide・pageshow）を window に送り（合成。isTrusted は false）、本番の登録（main.tsx）・通信・覆い・文書の遷移が
//   実ブラウザでつながっていることだけを確かめる。合成のイベントは、実際の復元の証拠ではない。実際の復元は、通常のブラウザでの確かめ（計画 8 節の M0〜M3。
//   観測の補助は e2e/support/bfcache-observer.js）で確かめる。
// 判定と分岐の網羅（回数・順序・試行の番号・照合・401・403 の分け方）は、単体と画面のテスト（frontend/src/features/access-loss/page-restore-guard.test.tsx・
//   frontend/src/pages/CaseAccessLossRestore.test.tsx ほか）に任せ、重ねない。ここは、実ブラウザでしか分からないもの
//   （その場での非表示・最上位の層・Tab・Esc・クリック・スクロール・フォーカス・選択範囲・実際の読み込み直し・beforeunload・Cookie）に絞る。
// 「文書が置き換わった」「置き換わらなかった」は、既存の E2E と同じく、window の目印と、ナビゲーションの種類で確かめる。
// 覆いが外れていないことは、確かめの応答を page.route で保留して止め、その間を確かめる。保留できない区間（応答の後、文書が替わるまで）は、
//   ページの中に置いた見張り（MutationObserver。e2e/case-access-loss-reload.spec.ts と同じ方法）が、包みの hidden・inert と、main・nav が見えないことを記録する。
// 固定の待ち（waitForTimeout）・時計（page.clock）・toPass・条件つきの分岐は使わない。「起きない」は、次の定期の取得の応答を待ってから確かめる。
// 前提：e2e/seeds/bfcache-access-loss.sql（[E2E_TEST]部署342・e2euser_bfcache342_a・e2euser_bfcache342_b・取引先 QBF・案件5件・通常のチャンネル1つ）。
//   後始末は e2e/seeds/bfcache-access-loss-cleanup.sql（識別子だけ。残数 0 を確かめる）。
// ログインの試行制限に当たらないよう、ログインは利用者ごとに1回だけ（beforeAll）。各テストは、A の Cookie を写した使い捨てのコンテキストで開き、
//   テストの後に閉じる（Cookie を消す・替えるテストが、ほかのテストに影響しない）。E2E は同時に1つだけ実行する（検証用の DB・ポートを共有するため）。
// 【#391（計画 plan391b の 9 節）】覆いの間に、通常の取り直し（セッション・概要・詳細・TODO・添付）と守りの直接の確かめが、すべて通信の失敗になっても、
//   隠れている中身が「ログイン状態を確認できませんでした」の画面に入れ替わらず、再試行の後に、同じ入力要素・値・フォーカス・スクロールのまま戻ることを確かめる。
//   通常の取り直しは、合成した visibilitychange（window に送る。TanStack Query の再取得のきっかけ）で起こし、次の 1 回だけを止めて、
//   route.abort("internetdisconnected") で失敗させる。止める経路は使った直後に外す（守りの確かめ・送り直しは同じ URL に送られるため。計画レビュー 2 回目の軽微 2）。
//   守りの直接の確かめは context.setOffline(true) で失敗させる。合成のイベントでの確かめなので、実際の復元の証拠ではない（実際の復元は bfcache.md の M3）。
import { execFile } from "node:child_process";
import type {
  Browser,
  BrowserContext,
  Locator,
  Page,
  Response,
  Route,
} from "@playwright/test";
import { expect, test } from "./console-guard";

const ORIGIN = "http://localhost:5173";
const PASSWORD = "TestPass123!";
const USER_A = {
  id: "01JTE2E00000000000F0003342",
  login: "e2euser_bfcache342_a",
  name: "E2E戻るA",
};
const USER_B = {
  id: "01JTE2E00000000000F0004342",
  login: "e2euser_bfcache342_b",
  name: "E2E戻るB",
};
const CASES = {
  c1: {
    id: "01JTE2E00000000000F0011342",
    room: "01JTE2E00000000000F0010342",
    description: "[E2E_TEST]戻るの説明1",
  },
  c2: {
    id: "01JTE2E00000000000F0021342",
    room: "01JTE2E00000000000F0020342",
    title: "[E2E_TEST]戻るの案件2",
    parent: "01M7B00000000000000F342P01",
    parentText: "[E2E_TEST]戻るの親2",
    replyText: "[E2E_TEST]戻るの返信2",
  },
  c3: {
    id: "01JTE2E00000000000F0031342",
    room: "01JTE2E00000000000F0030342",
    description: "[E2E_TEST]戻るの説明3",
  },
  c4: {
    id: "01JTE2E00000000000F0041342",
    room: "01JTE2E00000000000F0040342",
    description: "[E2E_TEST]戻るの説明4",
  },
  c5: {
    id: "01JTE2E00000000000F0051342",
    room: "01JTE2E00000000000F0050342",
    description: "[E2E_TEST]戻るの説明5",
  },
} as const;
const CHANNEL_ROOM = "01JTE2E00000000000F0060342";
const LAST_POST_TEXT = "[E2E_TEST]342の投稿25";
const TYPED = "E2E 342の書きかけ";
const UNSAVED_TODO_TITLE = "E2E 342の保存していない題名";
const LOST_TEXT =
  "この案件を表示できなくなったため、画面を読み込み直しました。保存していない入力は消えています。";
/** 確かめに失敗したときの案内と、再試行の共通のボタン（計画 3-7。単体・画面のテストと同じ文言） */
const RESTORE_FAILED_TEXT = "画面を確認できませんでした。再試行してください";
const RETRY_BUTTON = "再試行";
/** 確かめの応答・概要の取り直しの後、読み込み直しが済むまでの余裕（時計を固定しない場面） */
const RELOAD_TIMEOUT_MS = 20_000;
const SESSION_PATH = "/api/auth/session";
const summaryPath = (caseId: string) => `/api/cases/${caseId}`;
/** A の端末の下書きのキー（値は読まない）。形は本番の関数を使わず、決めた形を独立に書く（e2e/case-access-loss-reload.spec.ts と同じ） */
const A_DRAFT_PREFIX = `internal-system:draft:v1:${USER_A.id}:`;
const roomDraftKey = (roomId: string) => `${A_DRAFT_PREFIX}room:${roomId}`;
const COVERED = { hidden: true, inert: true } as const;
const UNCOVERED = { hidden: false, inert: false } as const;

function seedFile(
  file: "bfcache-access-loss.sql" | "bfcache-access-loss-cleanup.sql",
) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ["scripts/db-local.ts", "test", "seed-file", `e2e/seeds/${file}`],
      { cwd: process.cwd(), windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/** 手で解く約束（通信の到達の通知・応答の保留に使う） */
function signal() {
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => {
    fire = resolve;
  });
  return { fired, fire };
}

// ---- コンソールの監視（仕様どおりの拒否だけを許す。e2e/case-access-loss-outside-view.spec.ts と同じ考え方） ----

type Rule = (text: string, url: string) => boolean;
const REJECTION_TEXT =
  /Failed to load resource: the server responded with a status of (\d+)/;
const statusRule =
  (statuses: number[], url: RegExp): Rule =>
  (text, at) =>
    statuses.includes(Number(REJECTION_TEXT.exec(text)?.[1])) && url.test(at);
/**
 *   401：ログイン前のセッションの確認
 *   403・404：外された後の、案件2の中身（部屋のメッセージ・スレッドの返信・詳細・TODO・添付）の取得
 */
const BASE_RULES: Rule[] = [
  statusRule([401], /\/api\/auth\/session$/),
  statusRule(
    [403, 404],
    new RegExp(`/api/rooms/${CASES.c2.room}/messages([?]|$)`),
  ),
  statusRule(
    [403, 404],
    new RegExp(`/api/messages/${CASES.c2.parent}/replies([?]|$)`),
  ),
  statusRule(
    [403, 404],
    new RegExp(`/api/cases/${CASES.c2.id}/(todos|detail|attachments)([?]|$)`),
  ),
];

function watch(page: Page, errors: string[], extra: Rule[] = []) {
  const rules = [...BASE_RULES, ...extra];
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const url = m.location().url;
    if (!rules.some((rule) => rule(m.text(), url)))
      errors.push(`${m.text()} (${url})`);
  });
  // 処理されなかった例外（reportError の報告を含む）も、許す規則に当てる。URL は無いので、URL で絞る BASE_RULES には当たらない
  page.on("pageerror", (e) => {
    if (!rules.some((rule) => rule(String(e), ""))) errors.push(String(e));
  });
}

type Signed = { context: BrowserContext; page: Page; errors: string[] };

async function login(browser: Browser, loginId: string): Promise<Signed> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    viewport: { width: 1280, height: 800 },
  });
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, errors);
  await page.goto("/login");
  await page.getByLabel("ユーザーID", { exact: true }).fill(loginId);
  await page.getByLabel("パスワード", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  return { context, page, errors };
}

type Opened = Signed & { dialogs: string[] };
const openedContexts: BrowserContext[] = [];

/**
 * 同じ利用者の Cookie を写した、使い捨てのコンテキストのページ。ブラウザのダイアログ（beforeunload など）は、種類を記録して accept する
 * （dismiss すると読み込み直しが止まり、原因が分からなくなるため。e2e/case-access-loss-reload.spec.ts と同じ）。各テストの最後に、0件であることを確かめる
 */
async function openAs(
  browser: Browser,
  signed: Signed,
  options: {
    viewport?: { width: number; height: number };
    rules?: Rule[];
  } = {},
): Promise<Opened> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    viewport: options.viewport ?? { width: 1280, height: 800 },
    storageState: await signed.context.storageState(),
  });
  openedContexts.push(context);
  const page = await context.newPage();
  const errors: string[] = [];
  watch(page, errors, options.rules);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.type());
    void dialog.accept();
  });
  return { context, page, errors, dialogs };
}

// ---- 通信の記録・保留 ----

type Logged = { path: string; method: string; at: number; document: boolean };

/** 要求が出た時刻（route より前。保留した要求も数える）。文書の要求も記録する（文書が替わった時刻の目安） */
function recordRequests(page: Page): Logged[] {
  const log: Logged[] = [];
  page.on("request", (request) => {
    log.push({
      path: new URL(request.url()).pathname,
      method: request.method(),
      at: Date.now(),
      document: request.resourceType() === "document",
    });
  });
  return log;
}

function getsOf(log: Logged[], path: string, since: number, until = Infinity) {
  return log.filter(
    (entry) =>
      entry.method === "GET" &&
      entry.path === path &&
      entry.at >= since &&
      entry.at < until,
  );
}

function documentRequestAfter(log: Logged[], since: number) {
  return log.find((entry) => entry.document && entry.at >= since)?.at;
}

/** arm() の後に届いた、その path の GET を1件だけ保留する。到達を知らせ、release() で通す */
async function gateNextGet(page: Page, path: string) {
  let armed = false;
  const arrived = signal();
  const release = signal();
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (!armed || route.request().method() !== "GET") return route.fallback();
      armed = false;
      arrived.fire();
      await release.fired;
      return route.fallback();
    },
  );
  return {
    arm: () => {
      armed = true;
    },
    arrived: arrived.fired,
    release: release.fire,
  };
}

/**
 * start() の後、セッションの確かめ（GET /api/auth/session）以外の API を保留する（定期の取得が、守りより先に、既存の 401・409 の処理を動かさないように）。
 * release() で通す。保留したまま文書が替わった要求は、そのまま捨てられる
 */
async function holdApiExceptSession(page: Page) {
  let holding = false;
  const release = signal();
  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (!holding || path === SESSION_PATH) return route.fallback();
      await release.fired;
      return route.fallback();
    },
  );
  return {
    start: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      release.fire();
    },
  };
}

/** S-35 の A 自身の検出（スレッド一覧・返信・部屋のメッセージの取得）を保留して止める（e2e/case-access-loss-outside-view.spec.ts と同じ） */
async function holdOwnDetection(page: Page) {
  const release = signal();
  const hold = async (route: Route) => {
    await release.fired;
    await route.fallback();
  };
  await page.route("**/api/me/threads**", hold);
  await page.route(`**/api/messages/${CASES.c2.parent}/replies**`, hold);
  await page.route(`**/api/rooms/${CASES.c2.room}/messages**`, hold);
  return release;
}

// ---- 合成した pagehide・pageshow と、包みの状態 ----

/** 境界の包み：#root の直下で、main を含む要素（AccessLossBoundary の包み） */
const wrapperOf = (page: Page) => page.locator("#root > :has(main)");

/**
 * 合成した pagehide を window に送り、送った直後（同じタスクの中。描画を待たない）の包みの hidden・inert を返す（計画 3-3：pagehide の処理の中で同期して隠す）
 */
async function dispatchPageHide(page: Page, persisted = true) {
  return page.evaluate((persist) => {
    const wrapper = [
      ...document.querySelectorAll<HTMLElement>("#root > *"),
    ].find((element) => element.querySelector("main") !== null);
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: persist }),
    );
    return {
      hidden: wrapper?.hidden === true,
      inert: wrapper?.hasAttribute("inert") === true,
    };
  }, persisted);
}

/** 合成した pageshow を window に送る（isTrusted は false。実際の復元の証拠ではない） */
async function dispatchPageShow(page: Page, persisted = true) {
  await page.evaluate((persist) => {
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: persist }),
    );
  }, persisted);
}

async function expectCovered(page: Page) {
  const wrapper = wrapperOf(page);
  await expect(wrapper).toHaveAttribute("hidden");
  await expect(wrapper).toHaveAttribute("inert");
}

async function expectUncovered(page: Page) {
  const wrapper = wrapperOf(page);
  await expect(wrapper).not.toHaveAttribute("hidden");
  await expect(wrapper).not.toHaveAttribute("inert");
}

/**
 * 覆いが外れないことの見張り（保留できない区間。応答の後、文書が替わるまで）。置いた時点の包みを覚え、つながっている間は hidden・inert を、
 * あわせて main・nav が見えないことを、変化のたびと、古い文書が捨てられる直前（pagehide）に確かめ、違反を sessionStorage に書く（キーはテスト専用の e2e342:）
 */
const WATCH_KEY = "e2e342:cover-watch";
async function installCoverWatch(page: Page) {
  await page.evaluate((key) => {
    const record = (reason: string) => {
      const list = JSON.parse(
        window.sessionStorage.getItem(key) ?? "[]",
      ) as string[];
      if (!list.includes(reason)) list.push(reason);
      window.sessionStorage.setItem(key, JSON.stringify(list));
    };
    const wrapper =
      [...document.querySelectorAll<HTMLElement>("#root > *")].find(
        (element) => element.querySelector("main") !== null,
      ) ?? null;
    const check = (when: string) => {
      if (wrapper === null) record(`${when}:no-wrapper`);
      else if (wrapper.isConnected && !wrapper.hidden) record(`${when}:shown`);
      if (wrapper?.isConnected === true && !wrapper.hasAttribute("inert"))
        record(`${when}:not-inert`);
      const visible = [...document.querySelectorAll("main, nav")].some(
        (element) => element.checkVisibility(),
      );
      if (visible) record(`${when}:content-visible`);
    };
    window.sessionStorage.setItem(key, "[]");
    check("install");
    new MutationObserver(() => check("mutation")).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
    });
    window.addEventListener("pagehide", () => {
      check("pagehide");
      window.sessionStorage.setItem(`${key}:pagehide`, "seen");
    });
  }, WATCH_KEY);
}

async function readCoverWatch(page: Page) {
  return page.evaluate((key) => {
    const result = {
      reasons: JSON.parse(window.sessionStorage.getItem(key) ?? "null") as
        string[] | null,
      pagehide: window.sessionStorage.getItem(`${key}:pagehide`),
    };
    window.sessionStorage.removeItem(key);
    window.sessionStorage.removeItem(`${key}:pagehide`);
    return result;
  }, WATCH_KEY);
}

// ---- 文書の目印・下書き・画面の操作 ----

/** いまの文書のナビゲーションの種類と、前の文書に置いた目印が残っているか */
async function documentState(page: Page) {
  return page.evaluate(() => ({
    type: (
      performance.getEntriesByType("navigation")[0] as
        PerformanceNavigationTiming | undefined
    )?.type,
    marker: (window as unknown as { __e2e342?: string }).__e2e342 ?? null,
  }));
}

const MARKER = "前の文書";
async function placeMarker(page: Page) {
  await page.evaluate((value) => {
    (window as unknown as { __e2e342?: string }).__e2e342 = value;
  }, MARKER);
}

async function aDraftKeys(page: Page): Promise<string[]> {
  return page.evaluate(
    (prefix) =>
      Object.keys(window.localStorage)
        .filter((key) => key.startsWith(prefix))
        .sort(),
    A_DRAFT_PREFIX,
  );
}

/** キーボードで入力する（click と打鍵で、beforeunload の確認に必要な利用者の操作になる） */
async function typeInto(input: Locator, text: string) {
  await input.click();
  await input.pressSequentially(text);
}

/** 同じ要素であることを後で確かめるための目印（React が管理しない data 属性） */
async function tag(locator: Locator, name: string) {
  await locator.evaluate((element, value) => {
    element.setAttribute("data-e2e342", value);
  }, name);
}
const tagged = (page: Page, name: string) =>
  page.locator(`[data-e2e342="${name}"]`);

/** A の S-17 を開き、説明が見えるまで待つ */
async function openCase(page: Page, caseId: string, description: string) {
  await page.goto(`/cases/${caseId}`);
  const main = page.getByRole("main");
  await expect(main.getByText(description, { exact: true })).toBeVisible();
  return main;
}

/** B が、案件の「参加者を管理」で A を参加者から外す（e2e/case-access-loss-outside-view.spec.ts と同じ操作） */
async function removeA(bPage: Page) {
  await bPage.goto(`/cases/${CASES.c2.id}`);
  const main = bPage.getByRole("main");
  await expect(
    main.getByRole("heading", { level: 1, name: CASES.c2.title }),
  ).toBeVisible();
  await main.getByRole("button", { name: "参加者を管理", exact: true }).click();
  const manager = bPage.getByRole("dialog", { name: "参加者を管理" });
  await manager
    .getByRole("button", { name: `${USER_A.name}を削除`, exact: true })
    .click();
  const confirm = bPage.getByRole("dialog", { name: "参加者の削除" });
  await confirm.getByRole("button", { name: "削除する", exact: true }).click();
  await expect(
    manager.getByRole("listitem").filter({ hasText: USER_A.name }),
  ).toHaveCount(0);
}

/**
 * 次の定期の取得（部屋のメッセージ。2秒ごと）の応答（「起きない」を確かめる前の起点）。呼んだ後に届いた応答だけを待つ。
 * 投稿の無い部屋は after を付けずに最新から取り直す（features/messages/hooks/message-polling.ts の catchUpMessages）ため、after の有無は問わない
 */
function nextRoomPoll(page: Page, roomId: string) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/rooms/${roomId}/messages` &&
      response.request().method() === "GET",
  );
}

/** 観測の補助（e2e/support/bfcache-observer.js）が記録した、pagehide・pageshow の項目 */
type Observed = {
  type: string;
  persisted?: boolean;
  isTrusted?: boolean;
  wrapper: { found: boolean; hidden: boolean | null; inert: boolean | null };
};
async function observedTransitions(page: Page) {
  return page.evaluate(() =>
    (
      window as unknown as {
        __bfcache342Observer: { entries: () => Observed[] };
      }
    ).__bfcache342Observer
      .entries()
      .filter((entry) => entry.type === "pagehide" || entry.type === "pageshow")
      .map(({ type, persisted, isTrusted, wrapper }) => ({
        type,
        persisted,
        isTrusted,
        wrapper,
      })),
  );
}

// ---- #391：覆いの間の通信の失敗 ----

/** 認証の枠（RequireAuth）が、セッションを確かめられなかったときに、中身の代わりに出す文言（frontend の文言を独立に書く） */
const SESSION_CHECK_FAILED_TEXT = "ログイン状態を確認できませんでした。";
const SESSION_CHECK_NOTICE_TEXT =
  "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。";
const DISCONNECTED = "net::ERR_INTERNET_DISCONNECTED";
const detailPath = (caseId: string) => `/api/cases/${caseId}/detail`;
const todosPath = (caseId: string) => `/api/cases/${caseId}/todos`;
const attachmentsPath = (caseId: string) => `/api/cases/${caseId}/attachments`;
/** 覆いの間に守る、通常の取得の5種類（計画 7 節の AC-2 の列挙。セッション・概要・詳細・TODO・添付） */
const guardedReads = (caseId: string) =>
  [
    SESSION_PATH,
    summaryPath(caseId),
    detailPath(caseId),
    todosPath(caseId),
    attachmentsPath(caseId),
  ] as const;

/** この E2E が起こす通信の失敗（止めた GET の abort("internetdisconnected") と、setOffline の間の守りの確かめ）を、対象の path に絞って許す */
const disconnectedRule =
  (paths: readonly string[]): Rule =>
  (text, url) =>
    text.includes(DISCONNECTED) &&
    url !== "" &&
    paths.includes(new URL(url).pathname);

/**
 * その path の次の1回の GET だけを止める（arm() の後）。届いたら、2回目以降は通し、abort() が呼ばれたら
 * route.abort("internetdisconnected") で失敗させ（呼ぶ前に届いた場合は、呼ばれるまで止めておく）、その直後に経路を外す（unroute）。
 * 同じ URL に送られる守りの直接の確かめ・送り直しを止めないため（計画レビュー 2 回目の軽微 2）。
 * 止めている間に unroute すると、Playwright がその要求を通してしまう（実行で確かめた）ので、外すのは失敗させた後にする
 */
async function stopNextGet(page: Page, path: string, armed = true) {
  let isArmed = armed;
  let used = false;
  const arrived = signal();
  const abort = signal();
  const matcher = (url: URL) => url.pathname === path;
  const handler = async (route: Route) => {
    if (used || !isArmed || route.request().method() !== "GET")
      return route.fallback();
    used = true;
    arrived.fire();
    await abort.fired;
    await route.abort("internetdisconnected");
    await page.unroute(matcher, handler);
  };
  await page.route(matcher, handler);
  return {
    arm: () => {
      isArmed = true;
    },
    arrived: arrived.fired,
    abort: abort.fire,
  };
}

/** 次に、その path の GET が通信の失敗で終わったときの、失敗の文言（requestfailed） */
function nextFailedGet(page: Page, path: string) {
  return page
    .waitForEvent("requestfailed", (request) => {
      return (
        request.method() === "GET" && new URL(request.url()).pathname === path
      );
    })
    .then((request) => request.failure()?.errorText);
}

/** 呼んだ後に届いた、その path の GET の応答を count 件まで待ち、状態の一覧を返す */
function nextResponses(page: Page, path: string, count: number) {
  return new Promise<number[]>((resolve) => {
    const statuses: number[] = [];
    const onResponse = (response: Response) => {
      if (
        response.request().method() !== "GET" ||
        new URL(response.url()).pathname !== path
      )
        return;
      statuses.push(response.status());
      if (statuses.length < count) return;
      page.off("response", onResponse);
      resolve(statuses);
    };
    page.on("response", onResponse);
  });
}

/**
 * 合成した visibilitychange を window に送る（TanStack Query の focusManager は window で聞き、古くなった Query を取り直す）。
 * document の聞き手（メッセージの取り直し・既読の送信）には届かない。送った時点の表示の状態（visible であること）を返す
 */
async function dispatchVisibilityChange(page: Page) {
  return page.evaluate(() => {
    window.dispatchEvent(new Event("visibilitychange"));
    return document.visibilityState;
  });
}

/**
 * 中身が入れ替わらないことの見張り（終わった時点の見た目だけで合格にしないため）。置いた時点の、目印（data-e2e342）の付いた要素を覚え、
 * 変化のたびに、その要素が文書から外れたか、認証の枠のセッションの確認の失敗の文言が文書に現れたか（隠れていても数える）を、sessionStorage に記録する
 */
const KEEP_WATCH_KEY = "e2e391:keep-watch";
async function installKeepWatch(page: Page, names: readonly string[]) {
  await page.evaluate(
    ({ key, names: watched, failedText }) => {
      const record = (reason: string) => {
        const list = JSON.parse(
          window.sessionStorage.getItem(key) ?? "[]",
        ) as string[];
        if (!list.includes(reason)) list.push(reason);
        window.sessionStorage.setItem(key, JSON.stringify(list));
      };
      const elements = watched.map((name) => ({
        name,
        element: document.querySelector(`[data-e2e342="${name}"]`),
      }));
      const check = () => {
        for (const { name, element } of elements)
          if (element === null || !element.isConnected)
            record(`${name}:detached`);
        if (document.body.textContent?.includes(failedText) === true)
          record("session-check-failed-shown");
      };
      window.sessionStorage.setItem(key, "[]");
      check();
      new MutationObserver(check).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    },
    { key: KEEP_WATCH_KEY, names, failedText: SESSION_CHECK_FAILED_TEXT },
  );
}

async function readKeepWatch(page: Page) {
  return page.evaluate(
    (key) =>
      JSON.parse(window.sessionStorage.getItem(key) ?? "null") as
        string[] | null,
    KEEP_WATCH_KEY,
  );
}

let a: Signed;
let b: Signed;

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  await seedFile("bfcache-access-loss-cleanup.sql");
  await seedFile("bfcache-access-loss.sql");
  a = await login(browser, USER_A.login);
  b = await login(browser, USER_B.login);
});
test.afterEach(async () => {
  for (const context of openedContexts.splice(0)) await context.close();
});
test.afterAll(async () => {
  await a.context.close();
  await b.context.close();
  const output = await seedFile("bfcache-access-loss-cleanup.sql");
  expect(output).toContain("remaining_users");
  expect(output).not.toMatch(/"remaining_\w+":\s*[1-9]/);
});

test("#342 AC-1・AC-4・AC-7 E1: 資格のある S-17 で、合成した pagehide の処理の中で包みが隠れ、確かめの応答を保留した間は Tab・打鍵・クリックが中身に届かず、参加者と確かめた後に、同じ入力欄・入力・選択範囲・フォーカス・一覧と画面のスクロールが戻り、文書は替わらない", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a, {
    viewport: { width: 1280, height: 600 },
  });
  const log = recordRequests(page);
  const main = await openCase(page, CASES.c1.id, CASES.c1.description);
  const list = main.getByRole("log", { name: "メッセージ一覧" });
  await expect(list.getByText(LAST_POST_TEXT, { exact: true })).toBeVisible();
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await typeInto(composer, TYPED);
  await tag(composer, "composer");
  await tag(list, "list");
  // 画面の状態を作る：選択範囲・一覧のスクロール・画面のスクロール（フォーカスは入力欄のまま）
  const before = await page.evaluate(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      '[data-e2e342="composer"]',
    );
    const scroller = document.querySelector<HTMLElement>(
      '[data-e2e342="list"]',
    );
    if (input === null || scroller === null) throw new Error("目印がない");
    input.setSelectionRange(2, 5);
    const listMax = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTo({ top: Math.floor(listMax / 2), behavior: "instant" });
    const windowMax =
      document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo({ top: Math.floor(windowMax / 2), behavior: "instant" });
    return {
      listTop: scroller.scrollTop,
      windowY: window.scrollY,
      focused: document.activeElement === input,
    };
  });
  // 前提：一覧も画面もスクロールしていて、フォーカスは入力欄（戻すものがある）
  expect(before.listTop).toBeGreaterThan(0);
  expect(before.windowY).toBeGreaterThan(0);
  expect(before.focused).toBe(true);
  const composerBox = await composer.boundingBox();
  if (composerBox === null) throw new Error("入力欄の位置を取れない");
  // 観測の補助は、アプリの起動の後に入れる（守りより後のリスナーになる。計画 8 節）
  await page.addScriptTag({ path: "e2e/support/bfcache-observer.js" });
  await placeMarker(page);
  const sessionGate = await gateNextGet(page, SESSION_PATH);

  // ① 離れる：pagehide の処理の中で隠れる
  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await expect(main.getByText(CASES.c1.description)).toBeHidden();

  // ② 戻る：セッションの確かめを保留し、その間は隠れたまま、操作が中身に届かない
  const shownAt = Date.now();
  sessionGate.arm();
  await dispatchPageShow(page);
  await sessionGate.arrived;
  await expectCovered(page);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.type("zz");
  await page.mouse.click(
    composerBox.x + composerBox.width / 2,
    composerBox.y + composerBox.height / 2,
  );
  expect(
    await page.evaluate(() => {
      const wrapper = document.querySelector("#root > :has(main)");
      const active = document.activeElement;
      return active !== null && wrapper?.contains(active) === true;
    }),
  ).toBe(false);
  await expect(tagged(page, "composer")).toBeHidden();
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  // 観測の補助（守りより後のリスナー）が見た包みは、pagehide・pageshow のどちらでも隠れている。合成なので isTrusted は false
  expect(await observedTransitions(page)).toEqual([
    {
      type: "pagehide",
      persisted: true,
      isTrusted: false,
      wrapper: { found: true, ...COVERED },
    },
    {
      type: "pageshow",
      persisted: true,
      isTrusted: false,
      wrapper: { found: true, ...COVERED },
    },
  ]);

  // ③ セッション（同じ利用者）の後に、案件の概要（参加者）を確かめて外れる。入力・選択範囲・フォーカス・スクロールが戻る
  sessionGate.release();
  await expectUncovered(page);
  const composerAfter = tagged(page, "composer");
  await expect(composerAfter).toBeVisible();
  await expect(composerAfter).toHaveValue(TYPED);
  await expect(composerAfter).toBeFocused();
  await expect(composerAfter).toHaveJSProperty("selectionStart", 2);
  await expect(composerAfter).toHaveJSProperty("selectionEnd", 5);
  await expect(tagged(page, "list")).toHaveJSProperty(
    "scrollTop",
    before.listTop,
  );
  await expect(page.locator("html")).toHaveJSProperty(
    "scrollTop",
    before.windowY,
  );
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  const sessions = getsOf(log, SESSION_PATH, shownAt);
  const summaries = getsOf(log, summaryPath(CASES.c1.id), shownAt);
  expect(sessions.length).toBeGreaterThanOrEqual(1);
  expect(summaries.length).toBeGreaterThanOrEqual(1);
  expect(summaries[0]?.at).toBeGreaterThanOrEqual(sessions[0]?.at ?? Infinity);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("#342 AC-1・AC-4 E1: 開いたモーダル（参加者を管理）と、その中の入力は、確かめの間の Esc・Tab・クリックで閉じず・変わらず、参加者と確かめた後に、同じモーダルが開いたまま見える", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a);
  const main = await openCase(page, CASES.c1.id, CASES.c1.description);
  await main.getByRole("button", { name: "参加者を管理", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "参加者を管理" });
  await expect(manager).toBeVisible();
  const search = manager.getByRole("textbox", { name: "社員の検索" });
  await typeInto(search, "E2E");
  await tag(manager, "manager");
  await tag(search, "search");
  const managerBox = await manager.boundingBox();
  if (managerBox === null) throw new Error("モーダルの位置を取れない");
  await placeMarker(page);
  const sessionGate = await gateNextGet(page, SESSION_PATH);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  sessionGate.arm();
  await dispatchPageShow(page);
  await sessionGate.arrived;
  await expectCovered(page);
  // 同じモーダルが DOM に残ったまま開いた状態で、見えない
  await expect(tagged(page, "manager")).toHaveAttribute("open", "");
  await expect(tagged(page, "manager")).toBeHidden();
  // Esc（モーダルを閉じる操作）・Tab・モーダルがあった位置のクリックで、変わらない
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await page.mouse.click(
    managerBox.x + managerBox.width / 2,
    managerBox.y + managerBox.height / 2,
  );
  await expect(tagged(page, "manager")).toHaveAttribute("open", "");
  await expect(tagged(page, "search")).toHaveValue("E2E");
  await expectCovered(page);

  sessionGate.release();
  await expectUncovered(page);
  await expect(tagged(page, "manager")).toBeVisible();
  await expect(tagged(page, "manager")).toHaveAttribute("open", "");
  await expect(tagged(page, "search")).toHaveValue("E2E");
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("#342 AC-1・AC-4 E1: 開いた popover（アカウントメニュー）は、確かめの間は見えず、参加者と確かめた後に、同じ要素が開いたまま見える", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a);
  await openCase(page, CASES.c1.id, CASES.c1.description);
  await page
    .getByRole("button", { name: `アカウントメニュー（${USER_A.name}）` })
    .click();
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
  // 開いている popover に目印を付ける（1つだけ開いていることも確かめる）
  expect(
    await page.evaluate(() => {
      const open = [...document.querySelectorAll("[popover]")].filter(
        (element) => element.matches(":popover-open"),
      );
      open.forEach((element) => element.setAttribute("data-e2e342", "popover"));
      return open.length;
    }),
  ).toBe(1);
  const popoverOpen = () =>
    tagged(page, "popover").evaluate((element) =>
      element.matches(":popover-open"),
    );
  await placeMarker(page);
  const sessionGate = await gateNextGet(page, SESSION_PATH);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  sessionGate.arm();
  await dispatchPageShow(page);
  await sessionGate.arrived;
  await expectCovered(page);
  await expect(tagged(page, "popover")).toBeHidden();

  sessionGate.release();
  await expectUncovered(page);
  await expect(tagged(page, "popover")).toBeVisible();
  expect(await popoverOpen()).toBe(true);
  await expect(page.getByRole("button", { name: "ログアウト" })).toBeVisible();
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("#342 AC-2・AC-3・AC-5 E2: 概要を取得していない S-35 の案件（スレッドの実績）と、別の画面で取得した参加者の概要の案件を、戻ったときにセッションの後で全件確かめ、外された案件があれば、覆いを保ったまま新しい文書に置き換わる", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a);
  const log = recordRequests(page);
  // 参加者の概要（案件3）を、この文書のキャッシュに持つ
  await openCase(page, CASES.c3.id, CASES.c3.description);
  // アプリの中の移動で S-35 へ（文書は替えない）。案件2のスレッドを開き、返信を取得する（スレッドの実績）
  await page
    .getByRole("navigation", { name: "メインメニュー" })
    .getByRole("link", { name: /^スレッド/ })
    .click();
  await expect(page).toHaveURL(/\/threads$/);
  const replies = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/messages/${CASES.c2.parent}/replies` &&
      response.request().method() === "GET",
  );
  await page
    .getByRole("list", { name: "スレッド一覧" })
    .getByRole("link")
    .filter({ hasText: CASES.c2.parentText })
    .click();
  expect((await replies).status()).toBe(200);
  await expect(
    page
      .getByRole("region", { name: "スレッド" })
      .getByRole("log", { name: "返信一覧" })
      .getByText(CASES.c2.replyText, { exact: true }),
  ).toBeVisible();
  // 前提：この文書で、案件2の概要は取得していない。案件3の概要は取得した。文書は1つのまま
  expect(getsOf(log, summaryPath(CASES.c2.id), 0)).toEqual([]);
  expect(getsOf(log, summaryPath(CASES.c3.id), 0).length).toBeGreaterThan(0);
  expect(log.filter((entry) => entry.document)).toHaveLength(1);
  // A 自身の検出を止め、戻ったときの守りの確かめだけで動いたことを示す
  const releaseOwn = await holdOwnDetection(page);
  await placeMarker(page);

  // ① 離れる
  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);
  // ② 離れている間に、B が A を案件2から外す
  await removeA(b.page);
  // ③ 戻る：案件2の概要の応答を保留し、その間も隠れている。応答（非参加）の後、覆いを保ったまま、文書が置き換わる
  const summaryGate = await gateNextGet(page, summaryPath(CASES.c2.id));
  summaryGate.arm();
  const reloaded = page.waitForEvent("load", { timeout: RELOAD_TIMEOUT_MS });
  const shownAt = Date.now();
  await dispatchPageShow(page);
  await summaryGate.arrived;
  await expectCovered(page);
  summaryGate.release();
  await reloaded;
  releaseOwn.fire();

  expect(await documentState(page)).toEqual({ type: "reload", marker: null });
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: "seen" });
  // 戻ってから文書が替わるまでに、セッションを確かめ、その後に、両方の案件の概要を確かめた（全件）
  const replacedAt = documentRequestAfter(log, shownAt);
  expect(replacedAt).toBeDefined();
  const until = replacedAt ?? -Infinity;
  const sessions = getsOf(log, SESSION_PATH, shownAt, until);
  const lostSummaries = getsOf(log, summaryPath(CASES.c2.id), shownAt, until);
  const keptSummaries = getsOf(log, summaryPath(CASES.c3.id), shownAt, until);
  expect(sessions.length).toBeGreaterThanOrEqual(1);
  expect(lostSummaries.length).toBeGreaterThanOrEqual(1);
  expect(keptSummaries.length).toBeGreaterThanOrEqual(1);
  const firstSummaryAt = Math.min(
    lostSummaries[0]?.at ?? -Infinity,
    keptSummaries[0]?.at ?? -Infinity,
  );
  expect(firstSummaryAt).toBeGreaterThanOrEqual(sessions[0]?.at ?? Infinity);
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(1);
  await expect(page.getByText(CASES.c2.replyText, { exact: true })).toHaveCount(
    0,
  );
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
  expect(b.errors).toEqual([]);
});

test("#342 AC-8 E3: 離れている間にログインが切れていたら、戻ったときのセッションの確かめが 401 になり、案件を確かめずに、覆いを保ったまま新しい文書に置き換わる（beforeunload の確認・喪失の知らせは出ず、下書きは消えない）", async ({
  browser,
}) => {
  const { context, page, errors, dialogs } = await openAs(browser, a);
  const log = recordRequests(page);
  const main = await openCase(page, CASES.c4.id, CASES.c4.description);
  await typeInto(main.getByRole("textbox", { name: "メッセージ" }), TYPED);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c4.room));
  await placeMarker(page);
  const apiHold = await holdApiExceptSession(page);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);
  // 離れている間に、この文書のログインが切れる（ブラウザの Cookie が無くなる）。セッションの確かめ以外の API は、戻るまで保留する
  apiHold.start();
  await context.clearCookies();
  const sessionAnswer = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === SESSION_PATH &&
      response.request().method() === "GET",
  );
  const reloaded = page.waitForEvent("load", { timeout: RELOAD_TIMEOUT_MS });
  const shownAt = Date.now();
  await dispatchPageShow(page);
  expect((await sessionAnswer).status()).toBe(401);
  await reloaded;
  apiHold.release();

  expect(await documentState(page)).toEqual({ type: "reload", marker: null });
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: "seen" });
  expect(dialogs).toEqual([]);
  // 401 のときは、文書が替わるまでに、案件を確かめない（保留した要求も、出た時点で数える）
  const replacedAt = documentRequestAfter(log, shownAt) ?? -Infinity;
  expect(getsOf(log, summaryPath(CASES.c4.id), shownAt, replacedAt)).toEqual(
    [],
  );
  // 新しい文書は未ログインとして始まり、ログインの画面になる。喪失の知らせは出ず、下書きは残る
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("button", { name: "ログイン", exact: true }),
  ).toBeVisible();
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(0);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c4.room));
  expect(errors).toEqual([]);
});

test("#342 AC-3 E3: 離れている間に、このブラウザの Cookie が別の利用者に替わっていたら、戻ったときのセッションの確かめから切り替えの入口へ進み、案件を確かめずに、新しい文書に置き換わる（喪失の知らせ・下書きの消去はない）", async ({
  browser,
}) => {
  const { context, page, errors, dialogs } = await openAs(browser, a);
  const log = recordRequests(page);
  const main = await openCase(page, CASES.c4.id, CASES.c4.description);
  await typeInto(main.getByRole("textbox", { name: "メッセージ" }), TYPED);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c4.room));
  await placeMarker(page);
  const apiHold = await holdApiExceptSession(page);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);
  // 離れている間に、同じブラウザで B がログインした状態にする（B の Cookie を写す。値は出力しない）。ほかの API は、戻るまで保留する
  apiHold.start();
  await context.addCookies(await b.context.cookies(ORIGIN));
  // 戻ったときのセッションの確かめの応答を、ページに渡す前に読む。別の利用者と分かると、切り替えの入口が、応答の直後に読み込み直すため、
  // ページに届いた後の応答の本文は読めないことがある（#396 と同じ型の競合）。そこで、page.route で受けて、実際のサーバーから取り（route.fetch。
  // コンテキストの Cookie＝B と、要求のヘッダーのまま）、状態と利用者の ID を記録してから、作り替えずに渡す（route.fulfill）。
  // holdApiExceptSession より後に登録するので、セッションの要求はこちらが先に受ける
  const answered: { status: number; userId: string | undefined }[] = [];
  const sessionRecorded = signal();
  let recordSession = false;
  await page.route(
    (url) => url.pathname === SESSION_PATH,
    async (route) => {
      if (!recordSession || route.request().method() !== "GET")
        return route.fallback();
      recordSession = false;
      const response = await route.fetch();
      answered.push({
        status: response.status(),
        userId: ((await response.json()) as { user?: { id?: string } }).user
          ?.id,
      });
      sessionRecorded.fire();
      return route.fulfill({ response });
    },
  );
  const reloaded = page.waitForEvent("load", { timeout: RELOAD_TIMEOUT_MS });
  const shownAt = Date.now();
  recordSession = true;
  await dispatchPageShow(page);
  await sessionRecorded.fired;
  expect(answered).toEqual([{ status: 200, userId: USER_B.id }]);
  await reloaded;
  apiHold.release();

  expect(await documentState(page)).toEqual({ type: "reload", marker: null });
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: "seen" });
  expect(dialogs).toEqual([]);
  // 文書が替わるまでに、案件を確かめていない（新しい文書の S-17 の取得は数えない）
  const replacedAt = documentRequestAfter(log, shownAt) ?? -Infinity;
  expect(getsOf(log, summaryPath(CASES.c4.id), shownAt, replacedAt)).toEqual(
    [],
  );
  // 新しい文書は B の画面。喪失の知らせは出ず、A の下書きは端末に残る
  await expect(
    page.getByRole("button", { name: `アカウントメニュー（${USER_B.name}）` }),
  ).toBeVisible();
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(0);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c4.room));
  expect(errors).toEqual([]);
});

test("#342 AC-6・AC-7 E4: 戻ったときの概要の取得が通信の失敗なら、隠したまま失敗の案内と「再試行」が出て、入力と文書は保たれる。再試行でセッションから確かめ直し、参加者なら外れる", async ({
  browser,
}) => {
  const summary = summaryPath(CASES.c4.id);
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [
      // この E2E が起こす通信の失敗（概要の取得を1回だけ切る）
      (text, url) =>
        text.includes("net::ERR_FAILED") &&
        url !== "" &&
        new URL(url).pathname === summary,
    ],
  });
  const log = recordRequests(page);
  const main = await openCase(page, CASES.c4.id, CASES.c4.description);
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await typeInto(composer, TYPED);
  await tag(composer, "composer");
  await placeMarker(page);
  let failNext = false;
  let failed = 0;
  await page.route(
    (url) => url.pathname === summary,
    async (route) => {
      if (!failNext || route.request().method() !== "GET")
        return route.fallback();
      failNext = false;
      failed += 1;
      return route.abort("failed");
    },
  );

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  failNext = true;
  await dispatchPageShow(page);
  // 失敗：隠したまま、案内と再試行。入力・文書は保たれ、片付け・読み込み直しはしない
  const retry = page.getByRole("button", { name: RETRY_BUTTON });
  await expect(retry).toBeVisible();
  await expect(
    page.getByText(RESTORE_FAILED_TEXT, { exact: true }),
  ).toBeVisible();
  expect(failed).toBe(1);
  await expectCovered(page);
  await expect(tagged(page, "composer")).toBeHidden();
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(0);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c4.room));

  // 再試行：セッションから確かめ直し、参加者なら外れる
  const retriedAt = Date.now();
  await retry.click();
  await expectUncovered(page);
  await expect(tagged(page, "composer")).toBeVisible();
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  await expect(
    page.getByText(RESTORE_FAILED_TEXT, { exact: true }),
  ).toHaveCount(0);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  const sessions = getsOf(log, SESSION_PATH, retriedAt);
  const summaries = getsOf(log, summary, retriedAt);
  expect(sessions.length).toBeGreaterThanOrEqual(1);
  expect(summaries.length).toBeGreaterThanOrEqual(1);
  expect(summaries[0]?.at).toBeGreaterThanOrEqual(sessions[0]?.at ?? Infinity);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

// コードレビュー1回目の重大1：子が showModal() で開いたダイアログが開いたままだと、文書はそのダイアログの外を操作できない（HTML の仕様。
// 祖先を hidden にしても残る）。「モーダルあり × 失敗と再試行」の組み合わせを確かめる。再試行は、キーボード（Tab → Enter）と、
// 実際のマウスのクリック（locator.click()。force・dispatchEvent で inert を迂回しない）の両方で押す。そのため、守りの概要の取得を2回だけ失敗にし、
// 1回目の再試行（キーボード）の後も失敗の状態に戻してから、2回目（クリック）で成功させる
test("#342 AC-6・AC-4 E4: 子のモーダルを開いたまま、確かめが通信の失敗で終わっても、再試行を押せ、成功すれば、同じモーダル・入力が戻る", async ({
  browser,
}) => {
  const summary = summaryPath(CASES.c1.id);
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [
      // この E2E が起こす通信の失敗（概要の取得を2回だけ切る）
      (text, url) =>
        text.includes("net::ERR_FAILED") &&
        url !== "" &&
        new URL(url).pathname === summary,
    ],
  });
  const log = recordRequests(page);
  const main = await openCase(page, CASES.c1.id, CASES.c1.description);
  await main.getByRole("button", { name: "参加者を管理", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "参加者を管理" });
  await expect(manager).toBeVisible();
  const search = manager.getByRole("textbox", { name: "社員の検索" });
  await typeInto(search, "E2E");
  await tag(manager, "manager");
  await tag(search, "search");
  const managerBox = await manager.boundingBox();
  if (managerBox === null) throw new Error("モーダルの位置を取れない");
  await placeMarker(page);
  let failRemaining = 0;
  let failed = 0;
  const secondFailure = signal();
  await page.route(
    (url) => url.pathname === summary,
    async (route) => {
      if (failRemaining === 0 || route.request().method() !== "GET")
        return route.fallback();
      failRemaining -= 1;
      failed += 1;
      if (failed === 2) secondFailure.fire();
      return route.abort("failed");
    },
  );
  const retry = page.getByRole("button", { name: RETRY_BUTTON });
  const failure = page.getByText(RESTORE_FAILED_TEXT, { exact: true });
  async function expectFailedWithModalKept() {
    await expect(retry).toBeVisible();
    await expect(failure).toBeVisible();
    await expectCovered(page);
    await expect(tagged(page, "manager")).toHaveAttribute("open", "");
    await expect(tagged(page, "manager")).toBeHidden();
    await expect(tagged(page, "search")).toHaveValue("E2E");
  }

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  failRemaining = 2;
  await dispatchPageShow(page);
  // 1回目の失敗：隠したまま、案内と再試行。子のモーダルは開いたまま見えない
  await expectFailedWithModalKept();
  expect(failed).toBe(1);
  // 失敗の間も、中身（モーダルの中を含む）に操作が届かない：Esc・Tab・モーダルがあった位置のクリックで、モーダルは閉じず、入力も変わらない
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await page.mouse.click(
    managerBox.x + managerBox.width / 2,
    managerBox.y + managerBox.height / 2,
  );
  await expectFailedWithModalKept();
  expect(
    await page.evaluate(() => {
      const wrapper = document.querySelector("#root > :has(main)");
      const active = document.activeElement;
      return active !== null && wrapper?.contains(active) === true;
    }),
  ).toBe(false);

  // キーボードで再試行：フォーカスを外した状態から、Tab で再試行のボタンに届き、Enter で押せる（2回目の失敗に戻る）
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();
  const keyboardRetryAt = Date.now();
  await page.keyboard.press("Enter");
  await secondFailure.fired;
  await expectFailedWithModalKept();
  expect(
    getsOf(log, SESSION_PATH, keyboardRetryAt).length,
  ).toBeGreaterThanOrEqual(1);

  // 実際のマウスのクリックで再試行：セッション → 概要を取り直し、参加者なら外れる。同じモーダルが開いたまま見え、入力が残る
  const clickRetryAt = Date.now();
  await retry.click();
  await expectUncovered(page);
  await expect(tagged(page, "manager")).toBeVisible();
  await expect(tagged(page, "manager")).toHaveAttribute("open", "");
  await expect(tagged(page, "search")).toHaveValue("E2E");
  await expect(failure).toHaveCount(0);
  expect(failed).toBe(2);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  const sessions = getsOf(log, SESSION_PATH, clickRetryAt);
  const summaries = getsOf(log, summary, clickRetryAt);
  expect(sessions.length).toBeGreaterThanOrEqual(1);
  expect(summaries.length).toBeGreaterThanOrEqual(1);
  expect(summaries[0]?.at).toBeGreaterThanOrEqual(sessions[0]?.at ?? Infinity);
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

// コードレビュー2回目の重大1：子のモーダルが開いたままの失敗の覆い（showModal の dialog）を開けなかった（showModal が例外）ときは、
// 例外を報告したうえで、覆ったまま、ページごと読み込み直す（統括の判断。401 と同じ。保存していない入力は、この道筋だけ失われる）。
// 例外は、子のモーダルを開いた後に、このテストの中だけで HTMLDialogElement.prototype.showModal を差し替えて起こす
test("#342 AC-6 E4: 子のモーダルを開いたまま確かめが失敗し、失敗の覆いを開けなかった（showModal が例外）場合は、覆ったまま読み込み直す", async ({
  browser,
}) => {
  const summary = summaryPath(CASES.c1.id);
  const SHOW_MODAL_FAILURE =
    "[E2E_TEST]342 showModal の失敗（テストが差し替えた）";
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [
      // この E2E が起こす通信の失敗（概要の取得を1回だけ切る）
      (text, url) =>
        text.includes("net::ERR_FAILED") &&
        url !== "" &&
        new URL(url).pathname === summary,
      // この E2E が差し替えた showModal の例外を、守り・境界が reportError で報告したもの
      (text) => text.includes(SHOW_MODAL_FAILURE),
    ],
  });
  const reported = signal();
  page.on("pageerror", (error) => {
    if (String(error).includes(SHOW_MODAL_FAILURE)) reported.fire();
  });
  const main = await openCase(page, CASES.c1.id, CASES.c1.description);
  await main.getByRole("button", { name: "参加者を管理", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "参加者を管理" });
  await expect(manager).toBeVisible();
  await typeInto(manager.getByRole("textbox", { name: "社員の検索" }), "E2E");
  await placeMarker(page);
  let failNext = false;
  const aborted = signal();
  await page.route(
    (url) => url.pathname === summary,
    async (route) => {
      if (!failNext || route.request().method() !== "GET")
        return route.fallback();
      failNext = false;
      aborted.fire();
      return route.abort("failed");
    },
  );
  // 子のモーダルは、すでに開いている。この後の showModal() だけを、例外にする
  await page.evaluate((message) => {
    HTMLDialogElement.prototype.showModal = function showModal() {
      throw new Error(message);
    };
  }, SHOW_MODAL_FAILURE);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);
  const reloaded = page.waitForEvent("load", { timeout: RELOAD_TIMEOUT_MS });
  failNext = true;
  await dispatchPageShow(page);
  // 失敗に入り（概要の取得の失敗）、失敗の覆いを開こうとして例外になり、報告された
  await aborted.fired;
  await reported.fired;
  // 覆ったまま、ページごと読み込み直す
  await reloaded;
  expect(await documentState(page)).toEqual({ type: "reload", marker: null });
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: "seen" });
  expect(dialogs).toEqual([]);
  // 資格を失ったわけではないので、喪失の知らせは出ない。新しい文書は、参加者として案件を表示する
  await expect(
    page.getByRole("main").getByText(CASES.c1.description, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("#342 AC-10 E5: 案件の中身を持たない画面（通常のチャンネル）では、pagehide・pageshow で覆わず、セッション・案件を確かめず、読み込み直さない", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a);
  const log = recordRequests(page);
  await page.goto(`/channels/${CHANNEL_ROOM}`);
  const composer = page
    .getByRole("main")
    .getByRole("textbox", { name: "メッセージ" });
  await expect(composer).toBeVisible();
  await typeInto(composer, TYPED);
  // 前提：この文書は、案件の概要・案件の部屋のメッセージ・スレッドを取得していない（対象 0 件）
  expect(
    log.filter(
      (entry) =>
        /^\/api\/cases\/[^/]+/.test(entry.path) ||
        entry.path.startsWith("/api/me/threads") ||
        Object.values(CASES).some((item) =>
          entry.path.startsWith(`/api/rooms/${item.room}/`),
        ),
    ),
  ).toEqual([]);
  await placeMarker(page);

  const eventsAt = Date.now();
  expect(await dispatchPageHide(page)).toEqual(UNCOVERED);
  await dispatchPageShow(page);
  // 「起きない」は、次の定期の取得の応答を待ってから確かめる
  await nextRoomPoll(page, CHANNEL_ROOM);
  expect(getsOf(log, SESSION_PATH, eventsAt)).toEqual([]);
  expect(
    log.filter(
      (entry) =>
        entry.at >= eventsAt && /^\/api\/cases\/[^/]+/.test(entry.path),
    ),
  ).toEqual([]);
  await expectUncovered(page);
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue(TYPED);
  await expect(page.getByRole("button", { name: RETRY_BUTTON })).toHaveCount(0);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("#342 AC-1・AC-10 E5: 案件の中身を持つ S-17 でも、退避の準備（pagehide）の無い pageshow（persisted=false）では確かめない。対照：pagehide の後なら、persisted=false の pageshow でも、セッションから確かめ、参加者なら外れる", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a);
  const log = recordRequests(page);
  await openCase(page, CASES.c4.id, CASES.c4.description);
  await placeMarker(page);

  // 退避の準備の無い pageshow：確かめず、覆わない
  const firstAt = Date.now();
  await dispatchPageShow(page, false);
  await nextRoomPoll(page, CASES.c4.room);
  expect(getsOf(log, SESSION_PATH, firstAt)).toEqual([]);
  expect(getsOf(log, summaryPath(CASES.c4.id), firstAt)).toEqual([]);
  await expectUncovered(page);
  await expect(page.getByRole("button", { name: RETRY_BUTTON })).toHaveCount(0);

  // 対照：pagehide（退避の準備）の後は、persisted=false でも確かめる（記録の仕組みが働いていることも示す）
  expect(await dispatchPageHide(page)).toEqual(COVERED);
  const sessionAsked = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === SESSION_PATH &&
      request.method() === "GET",
  );
  await dispatchPageShow(page, false);
  await sessionAsked;
  await expectUncovered(page);
  await expect(
    page.getByRole("main").getByText(CASES.c4.description, { exact: true }),
  ).toBeVisible();
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

test("#342 AC-5 E6: 戻ったときの概要が 403 なら、覆いを保ったまま新しい文書に置き換わる。保存していない入力（TODO の題名）は失われ、保存済みの下書き（メッセージの入力欄）は消えない", async ({
  browser,
}) => {
  const summary = summaryPath(CASES.c5.id);
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [statusRule([403], new RegExp(`${summary}$`))],
  });
  const main = await openCase(page, CASES.c5.id, CASES.c5.description);
  await typeInto(main.getByRole("textbox", { name: "メッセージ" }), TYPED);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c5.room));
  await typeInto(
    main.getByRole("textbox", { name: "題名", exact: true }),
    UNSAVED_TODO_TITLE,
  );
  await placeMarker(page);
  // 戻ったときの、守りの概要の取得（1回）だけを、サーバーの拒否の形（403 FORBIDDEN）で返す。
  // 権限の変更をシードで作らないのは、ほかの取得も 403 になり、既存の検出が守りより先に動くため（データは架空）
  let forbidNext = false;
  let forbidden = 0;
  await page.route(
    (url) => url.pathname === summary,
    async (route) => {
      if (!forbidNext || route.request().method() !== "GET")
        return route.fallback();
      forbidNext = false;
      forbidden += 1;
      return route.fulfill({
        status: 403,
        contentType: "application/json",
        headers: { "cache-control": "no-store" },
        body: JSON.stringify({
          code: "FORBIDDEN",
          message: "[E2E_TEST]342の拒否",
        }),
      });
    },
  );

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);
  forbidNext = true;
  const reloaded = page.waitForEvent("load", { timeout: RELOAD_TIMEOUT_MS });
  await dispatchPageShow(page);
  await reloaded;

  expect(forbidden).toBe(1);
  expect(await documentState(page)).toEqual({ type: "reload", marker: null });
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: "seen" });
  expect(dialogs).toEqual([]);
  // 新しい文書：保存済みの下書きのキーは残り、入力欄に戻る。保存していない TODO の題名は失われている
  const mainAfter = page.getByRole("main");
  await expect(
    mainAfter.getByText(CASES.c5.description, { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(LOST_TEXT, { exact: true })).toHaveCount(1);
  expect(await aDraftKeys(page)).toContain(roomDraftKey(CASES.c5.room));
  await expect(
    mainAfter.getByRole("textbox", { name: "メッセージ" }),
  ).toHaveValue(TYPED);
  await expect(
    mainAfter.getByRole("textbox", { name: "題名", exact: true }),
  ).toHaveValue("");
  expect(errors).toEqual([]);
});

// #391 の再現（#342 の M3 で見つかった失敗）：覆いの間に、通常の取り直しと守りの直接の確かめが、すべて通信の失敗になる。
// 通常の取り直しは、合成した visibilitychange で起こし、5種類の次の 1 回だけを止めてから、合成の pagehide で覆い、止めた GET を通信の失敗にする。
// その後に setOffline(true) で、戻ったとき（合成の pageshow）の守りの直接の確かめも失敗させる。
test("#391 AC-1・AC-2・AC-3: 覆いの間に、セッション・概要・詳細・TODO・添付の通常の取り直しと、守りの直接の確かめが、すべて通信の失敗になっても、隠れている中身は「ログイン状態を確認できませんでした」の画面に入れ替わらない。オンラインに戻して再試行すると、外れて、待たせた通常の取得が送り直されて成功し、同じ入力要素・値・選択範囲・フォーカス・スクロールが残り、文書は替わらない", async ({
  browser,
}) => {
  const reads = guardedReads(CASES.c1.id);
  const [session, summary, detail, todos, attachments] = reads;
  const { context, page, errors, dialogs } = await openAs(browser, a, {
    viewport: { width: 1280, height: 600 },
    rules: [disconnectedRule(reads)],
  });
  // 前提：5種類の通常の取得が、一度は成功している（取得済みの画面）
  const firstLoads = reads.map((path) => nextResponses(page, path, 1));
  const main = await openCase(page, CASES.c1.id, CASES.c1.description);
  expect(await Promise.all(firstLoads)).toEqual(reads.map(() => [200]));
  const list = main.getByRole("log", { name: "メッセージ一覧" });
  await expect(list.getByText(LAST_POST_TEXT, { exact: true })).toBeVisible();
  // 保存していない入力：メッセージ（下書きを持つ）と、TODO の題名（下書きを持たない）。フォーカスは題名に置く
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await typeInto(composer, TYPED);
  const title = main.getByRole("textbox", { name: "題名", exact: true });
  await typeInto(title, UNSAVED_TODO_TITLE);
  await tag(composer, "composer");
  await tag(title, "title");
  await tag(list, "list");
  const before = await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>(
      '[data-e2e342="title"]',
    );
    const scroller = document.querySelector<HTMLElement>(
      '[data-e2e342="list"]',
    );
    if (input === null || scroller === null) throw new Error("目印がない");
    input.setSelectionRange(2, 5);
    const listMax = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTo({ top: Math.floor(listMax / 2), behavior: "instant" });
    const windowMax =
      document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo({ top: Math.floor(windowMax / 2), behavior: "instant" });
    return {
      listTop: scroller.scrollTop,
      windowY: window.scrollY,
      focused: document.activeElement === input,
    };
  });
  // 前提：一覧も画面もスクロールしていて、フォーカスは題名（戻すものがある）
  expect(before.listTop).toBeGreaterThan(0);
  expect(before.windowY).toBeGreaterThan(0);
  expect(before.focused).toBe(true);
  await placeMarker(page);
  await installKeepWatch(page, ["composer", "title", "list"]);

  // ① 通常の取り直しを起こし、5種類の次の 1 回だけを止める（届いたら経路は外れる）
  const stops = await Promise.all(reads.map((path) => stopNextGet(page, path)));
  expect(await dispatchVisibilityChange(page)).toBe("visible");
  await Promise.all(stops.map((stop) => stop.arrived));

  // ② 離れる：pagehide の処理の中で隠れる
  expect(await dispatchPageHide(page)).toEqual(COVERED);
  await installCoverWatch(page);

  // ③ 覆いの間に、止めていた通常の GET を、すべて通信の失敗にする（それぞれが実際に失敗したことを、requestfailed で確かめる）
  const normalFailures = reads.map((path) => nextFailedGet(page, path));
  stops.forEach((stop) => stop.abort());
  expect(await Promise.all(normalFailures)).toEqual(
    reads.map(() => DISCONNECTED),
  );

  // ④ オフラインのまま戻る：守りの直接の確かめ（セッション）も通信の失敗になり、隠したまま失敗の案内と再試行が出る
  await context.setOffline(true);
  const guardFailure = nextFailedGet(page, session);
  await dispatchPageShow(page);
  expect(await guardFailure).toBe(DISCONNECTED);
  const retry = page.getByRole("button", { name: RETRY_BUTTON });
  await expect(retry).toBeVisible();
  await expect(
    page.getByText(RESTORE_FAILED_TEXT, { exact: true }),
  ).toBeVisible();
  await expectCovered(page);
  // 隠れている中身は、入れ替わっていない（見張りの記録。同じ要素が文書に残り、認証の枠の失敗の画面は一度も出ていない）
  await expect(
    page.getByText(SESSION_CHECK_NOTICE_TEXT, { exact: true }),
  ).toHaveCount(0);
  expect(await readKeepWatch(page)).toEqual([]);
  await expect(tagged(page, "title")).toBeHidden();
  await expect(tagged(page, "title")).toHaveValue(UNSAVED_TODO_TITLE);
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  expect(await readCoverWatch(page)).toEqual({ reasons: [], pagehide: null });

  // ⑤ オンラインに戻すだけでは外れない（「起きない」は、次の定期の取得の応答を待ってから確かめる）
  const pollAfterOnline = nextRoomPoll(page, CASES.c1.room);
  await context.setOffline(false);
  expect((await pollAfterOnline).status()).toBe(200);
  await expectCovered(page);
  await expect(retry).toBeVisible();
  expect(await readKeepWatch(page)).toEqual([]);

  // ⑥ 再試行：守りの直接の確かめ（セッション・概要）が止められずに通り、外れる。待たせた5種類の通常の GET が送り直されて成功する。
  //   セッション・概要は、守りの確かめと送り直しが同じ URL に送られるので、それぞれ2件の成功を待つ
  const afterRetry = [
    nextResponses(page, session, 2),
    nextResponses(page, summary, 2),
    nextResponses(page, detail, 1),
    nextResponses(page, todos, 1),
    nextResponses(page, attachments, 1),
  ];
  await retry.click();
  await expectUncovered(page);
  expect(await Promise.all(afterRetry)).toEqual([
    [200, 200],
    [200, 200],
    [200],
    [200],
    [200],
  ]);

  // ⑦ 同じ要素・値・選択範囲・フォーカス・スクロールが残り、文書は替わらない。中身は一度も入れ替わっていない
  await expect(
    page.getByText(SESSION_CHECK_NOTICE_TEXT, { exact: true }),
  ).toHaveCount(0);
  const titleAfter = tagged(page, "title");
  await expect(titleAfter).toBeVisible();
  await expect(titleAfter).toHaveValue(UNSAVED_TODO_TITLE);
  await expect(titleAfter).toBeFocused();
  await expect(titleAfter).toHaveJSProperty("selectionStart", 2);
  await expect(titleAfter).toHaveJSProperty("selectionEnd", 5);
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  await expect(tagged(page, "list")).toHaveJSProperty(
    "scrollTop",
    before.listTop,
  );
  await expect(page.locator("html")).toHaveJSProperty(
    "scrollTop",
    before.windowY,
  );
  await expect(
    page.getByText(RESTORE_FAILED_TEXT, { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText(SESSION_CHECK_FAILED_TEXT, { exact: true }),
  ).toHaveCount(0);
  expect(await readKeepWatch(page)).toEqual([]);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

// 対照：上のテストと同じ失敗の起こし方（合成の visibilitychange・次の 1 回だけを止めて abort）が、実ブラウザで、通常のセッションの取得に
// 届いていることを、#355 の失敗の知らせが出ることで示す。中身の入力・フォーカスと文書は保つ。
test("#355 AC-2・AC-6（#391 AC-4 の対照を置き換え）: 覆っていない（復元でない）ときに、通常のセッションの取り直しが通信の失敗になっても、中身は外れず、入力とフォーカスが残り、失敗の知らせが出る。「確認し直す」で知らせが消える。文書は替わらない", async ({
  browser,
}) => {
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [disconnectedRule([SESSION_PATH])],
  });
  const main = await openCase(page, CASES.c4.id, CASES.c4.description);
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await typeInto(composer, TYPED);
  await tag(composer, "composer");
  await placeMarker(page);

  await installKeepWatch(page, ["composer"]);

  const stop = await stopNextGet(page, SESSION_PATH);
  stop.abort();
  const failure = nextFailedGet(page, SESSION_PATH);
  expect(await dispatchVisibilityChange(page)).toBe("visible");
  await stop.arrived;
  expect(await failure).toBe(DISCONNECTED);

  const notice = page
    .getByRole("status")
    .filter({ hasText: SESSION_CHECK_NOTICE_TEXT });
  await expect(notice).toBeVisible();
  await expect(tagged(page, "composer")).toHaveCount(1);
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  await expect(tagged(page, "composer")).toBeFocused();
  await expect(
    page.getByText(SESSION_CHECK_FAILED_TEXT, { exact: true }),
  ).toHaveCount(0);
  expect(await readKeepWatch(page)).toEqual([]);
  await expectUncovered(page);

  const confirmed = nextResponses(page, SESSION_PATH, 1);
  await page.getByRole("button", { name: "確認し直す", exact: true }).click();
  expect(await confirmed).toEqual([200]);
  await expect(notice).toHaveCount(0);
  await expect(
    page.getByText(SESSION_CHECK_NOTICE_TEXT, { exact: true }),
  ).toHaveCount(0);
  await expect(tagged(page, "composer")).toHaveCount(1);
  await expect(tagged(page, "composer")).toHaveValue(TYPED);
  expect(await readKeepWatch(page)).toEqual([]);
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});

// main.tsx の実際の組み立て（409 の後の確かめの判定を、方針に渡していること）を確かめる。概要の 409 は、このテストの中だけで差し替える
// （利用者の食い違いをシードで作ると、守りのセッションの確かめが先に別の利用者を見つけ、409 の経路に入らないため。データは架空）
test("#391 AC-5: 守りのセッションの直接の確かめは止められずに通り、概要の確かめが 409 SESSION_USER_MISMATCH、その後のセッションの確かめの GET が通信の失敗でも、その GET は待たされず、守りは失敗の案内と再試行まで進む。セッションの Query は失敗になり、隠れている認証の枠は入れ替わる（C-209 (5) の既知の動き）。文書は替わらない", async ({
  browser,
}) => {
  const summary = summaryPath(CASES.c4.id);
  const { page, errors, dialogs } = await openAs(browser, a, {
    rules: [
      disconnectedRule([SESSION_PATH]),
      statusRule([409], new RegExp(`${summary}$`)),
    ],
  });
  const main = await openCase(page, CASES.c4.id, CASES.c4.description);
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await typeInto(composer, TYPED);
  await tag(composer, "composer");
  await placeMarker(page);
  // 409 の後のセッションの確かめ（次の 1 回）だけを、通信の失敗にする。守りの最初のセッションの確かめは止めない（409 を返した後に arm する）
  const confirmStop = await stopNextGet(page, SESSION_PATH, false);
  confirmStop.abort();
  let mismatchNext = false;
  let mismatched = 0;
  const summaryMatcher = (url: URL) => url.pathname === summary;
  const summaryHandler = async (route: Route) => {
    if (!mismatchNext || route.request().method() !== "GET")
      return route.fallback();
    mismatchNext = false;
    mismatched += 1;
    confirmStop.arm();
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      headers: { "cache-control": "no-store" },
      body: JSON.stringify({
        code: "SESSION_USER_MISMATCH",
        message: "[E2E_TEST]391の食い違い",
      }),
    });
    await page.unroute(summaryMatcher, summaryHandler);
  };
  await page.route(summaryMatcher, summaryHandler);

  expect(await dispatchPageHide(page)).toEqual(COVERED);
  const guardSession = nextResponses(page, SESSION_PATH, 1);
  const confirmFailure = nextFailedGet(page, SESSION_PATH);
  mismatchNext = true;
  await dispatchPageShow(page);
  // 守りのセッションの直接の確かめは、止められずに成功した
  expect(await guardSession).toEqual([200]);
  // 409 の後のセッションの確かめは、通信の失敗で終わった
  await confirmStop.arrived;
  expect(await confirmFailure).toBe(DISCONNECTED);
  expect(mismatched).toBe(1);
  // 守りは止まらずに失敗まで進み、隠したまま、案内と再試行を出す
  await expect(page.getByRole("button", { name: RETRY_BUTTON })).toBeVisible();
  await expect(
    page.getByText(RESTORE_FAILED_TEXT, { exact: true }),
  ).toBeVisible();
  await expectCovered(page);
  // 確かめの GET が待たされなかった結果として、セッションの Query は失敗になり、隠れている認証の枠は失敗の画面に入れ替わる（C-209 (5)。
  // 方式 B でも残る既知の限界。計画 10 節）。待たされていれば、この画面は出ない
  const sessionCheckFailed = page.getByText(SESSION_CHECK_FAILED_TEXT, {
    exact: true,
  });
  await expect(sessionCheckFailed).toHaveCount(1);
  await expect(sessionCheckFailed).toBeHidden();
  expect(await documentState(page)).toEqual({
    type: "navigate",
    marker: MARKER,
  });
  expect(dialogs).toEqual([]);
  expect(errors).toEqual([]);
});
