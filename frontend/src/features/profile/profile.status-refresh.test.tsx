import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fireToggle,
  renderApp,
  SHELL_USER,
} from "../../test/app-shell-harness";
import { member, respondProfileWorld } from "../../test/profile-handlers";
import { server } from "../../test/server";

const NOTICE = "最新の状態を取得できませんでした。自動で取り直します";
const WARNING = "（最新の状態を取得できませんでした）";

beforeEach(() => {
  // 表示や応答を待つ間も定期取得の時計を進めない。
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

function profileWorld(initialStatus = 200) {
  const world = respondProfileWorld({ self: { avatarVersion: "test-v1" } });
  const state = { status: initialStatus, requests: 0 };
  server.use(
    http.get("/api/me/profile", () => {
      state.requests += 1;
      return state.status === 200
        ? HttpResponse.json({ ...SHELL_USER, ...world.self })
        : HttpResponse.json(
            {
              code: "TEST_ERROR",
              message: "プロフィールを取得できませんでした",
            },
            { status: state.status },
          );
    }),
  );
  return { world, state };
}

async function statusButton(name: RegExp) {
  const banner = within(await screen.findByRole("banner"));
  return banner.findByRole("button", { name });
}

function panelFor(button: HTMLElement) {
  const id = button.getAttribute("popovertarget");
  const panel = id === null ? null : document.getElementById(id);
  if (panel === null) throw new Error("ボタンに対応するパネルがありません");
  return panel;
}

const avatarButton = () =>
  screen.getByRole("button", { name: /アカウントメニュー/ });

it("#440 AC-2 T-6 ヘッダーと開いたアバターメニューは初回取得から 30,000 ミリ秒で反映する", async () => {
  const { world, state } = profileWorld();
  renderApp("/");
  const header = await statusButton(/ステータス.*在席/);
  const avatar = panelFor(avatarButton());
  fireToggle(avatar, "open");
  const available = within(avatar).getByRole("button", { name: "在席" });
  const meeting = within(avatar).getByRole("button", { name: "会議中" });
  expect(state.requests).toBe(1);
  expect(available.getAttribute("aria-pressed")).toBe("true");
  world.self.status.kind = "meeting";

  await advance(29_999);
  expect(state.requests).toBe(1);
  expect(header.textContent).toContain("在席");
  expect(meeting.getAttribute("aria-pressed")).toBe("false");
  await advance(1);
  await waitFor(() => expect(state.requests).toBe(2));
  await statusButton(/ステータス.*会議中/);
  expect(meeting.getAttribute("aria-pressed")).toBe("true");
  expect(available.getAttribute("aria-pressed")).toBe("false");
});

it.each([401, 403])(
  "#440 AC-3 T-14 プロフィール取得が %i なら 90 秒待っても定期取得しない",
  async (status) => {
    const { state } = profileWorld();
    renderApp("/profile");
    await statusButton(/ステータス.*在席/);
    await within(screen.getByRole("main")).findByRole("button", {
      name: "表示名を保存",
    });
    expect(state.requests).toBe(1);
    state.status = status;
    await advance(30_000);
    const main = within(screen.getByRole("main"));
    await waitFor(() =>
      expect(main.queryByRole("button", { name: "表示名を保存" })).toBeNull(),
    );
    expect(
      main.getAllByText("プロフィールを取得できませんでした").length,
    ).toBeGreaterThan(0);
    expect(state.requests).toBe(2);
    await advance(90_000);
    expect(state.requests).toBe(2);
  },
);

it("#440 AC-3 T-18 アバター画像の版を 500 の間も保ち、回復すると新しい版に差し替える", async () => {
  const { world, state } = profileWorld();
  renderApp("/");
  await statusButton(/ステータス.*在席/);
  const button = avatarButton();
  const image = button.querySelector("img");
  expect(image?.getAttribute("src")).toContain("?v=test-v1");
  state.status = 500;
  await advance(30_000);
  await statusButton(/ステータス.*取得できませんでした/);
  expect(button.querySelector("img")).toBe(image);
  state.status = 200;
  world.self.avatarVersion = "test-v2";
  await advance(30_000);
  await waitFor(() =>
    expect(button.querySelector("img")?.getAttribute("src")).toContain(
      "?v=test-v2",
    ),
  );
});

it.each([403, 404])(
  "#440 AC-3 T-18 プロフィール取得が %i ならアバターを頭文字に戻す",
  async (status) => {
    const { state } = profileWorld();
    renderApp("/");
    await statusButton(/ステータス.*在席/);
    const button = avatarButton();
    expect(button.querySelector("img")).not.toBeNull();
    state.status = status;
    await advance(30_000);
    expect(await within(button).findByText("t")).toBeDefined();
    expect(button.querySelector("img")).toBeNull();
  },
);

it("#440 AC-3 T-19 ヘッダーは 500 の間に印と読み上げを出し、両パネルに知らせる", async () => {
  const { world, state } = profileWorld();
  renderApp("/");
  const button = await statusButton(/ステータス.*在席/);
  state.status = 500;
  await advance(30_000);
  await statusButton(/ステータス.*在席.*（最新の状態を取得できませんでした）/);
  expect(within(button).getByText("!").getAttribute("aria-hidden")).toBe(
    "true",
  );
  expect(within(button).getByText(WARNING).className).toBe("sr-only");
  const statusPanel = panelFor(button);
  const avatarPanel = panelFor(avatarButton());
  for (const panel of [statusPanel, avatarPanel]) {
    fireToggle(panel, "open");
    const notice = within(panel).getByRole("status");
    expect(notice.textContent).toBe(NOTICE);
    expect(notice.parentElement?.firstElementChild).toBe(notice);
    fireToggle(panel, "closed");
  }

  state.status = 200;
  world.self.status.kind = "meeting";
  await advance(30_000);
  await statusButton(/^ステータス：\s*会議中$/);
  expect(within(button).queryByText("!")).toBeNull();
  expect(within(button).queryByText(WARNING)).toBeNull();
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("#440 AC-3 T-19 初回の取得に失敗したらヘッダーは取得できませんと表示する", async () => {
  profileWorld(500);
  renderApp("/");
  const button = await statusButton(/^ステータス：\s*取得できません$/);
  expect(within(button).queryByText("!")).toBeNull();
  expect(screen.queryByText(NOTICE)).toBeNull();
});

function showMembersForCard(initialStatus = 200) {
  const employee = member(1);
  const state = { status: initialStatus, requests: 0 };
  respondProfileWorld({ members: [employee] });
  server.use(
    http.get(`/api/users/${employee.id}/profile-card`, () => {
      state.requests += 1;
      return state.status === 200
        ? HttpResponse.json({
            ...employee,
            userId: employee.id,
            avatarVersion: null,
          })
        : HttpResponse.json(
            { code: "TEST_ERROR", message: "カードを取得できませんでした" },
            { status: state.status },
          );
    }),
  );
  renderApp("/members");
  return { employee, state };
}

async function openCard() {
  const trigger = await screen.findByRole("button", { name: "テスト社員001" });
  const panel = panelFor(trigger);
  fireToggle(panel, "open");
  return { panel, card: within(panel) };
}

it("#440 AC-1 T-4 プロフィールカードは開いている間だけ定期取得する", async () => {
  const { employee, state } = showMembersForCard();
  const { panel, card } = await openCard();
  await card.findByText("在席");
  expect(state.requests).toBe(1);
  employee.status = { kind: "away", returnAt: null, message: null };
  await advance(30_000);
  await card.findByText("外出");
  expect(state.requests).toBe(2);
  fireToggle(panel, "closed");
  expect(card.queryByText("外出")).toBeNull();
  await advance(90_000);
  expect(state.requests).toBe(2);
});

it("#440 AC-3 T-17 カードは 500 の間も内容を保ち、回復すると知らせを消す", async () => {
  const { employee, state } = showMembersForCard();
  const { card } = await openCard();
  await card.findByText(employee.legalName);
  state.status = 500;
  await advance(30_000);
  expect((await card.findByRole("status")).textContent).toBe(NOTICE);
  expect(card.getByText(employee.legalName)).toBeDefined();
  expect(card.getByText(employee.department.name)).toBeDefined();
  state.status = 200;
  employee.status = { kind: "away", returnAt: null, message: null };
  await advance(30_000);
  await card.findByText("外出");
  expect(card.queryByText(NOTICE)).toBeNull();
});

it.each([403, 404])(
  "#440 AC-3 T-17 カードの再取得が %i なら内容を外してエラーを出す",
  async (status) => {
    const { employee, state } = showMembersForCard();
    const { card } = await openCard();
    await card.findByText(employee.legalName);
    state.status = status;
    await advance(30_000);
    expect((await card.findByRole("alert")).textContent).toBe(
      "カードを取得できませんでした",
    );
    expect(card.queryByText(employee.legalName)).toBeNull();
    expect(card.queryByText(NOTICE)).toBeNull();
  },
);

it("#440 AC-3 T-17 カードの初回取得が 500 ならエラーだけを出す", async () => {
  const { employee } = showMembersForCard(500);
  const { card } = await openCard();
  expect((await card.findByRole("alert")).textContent).toBe(
    "カードを取得できませんでした",
  );
  expect(card.queryByText(employee.legalName)).toBeNull();
  expect(card.queryByText(employee.department.name)).toBeNull();
});
