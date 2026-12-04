// #243：S-05 の投稿者名から S-27 を開く。API は MSW、カードの開閉は jsdom 用の toggle で確かめる。
// 実際のクリック・Enter・Esc・フォーカスの戻りは e2e/messages-profile-card.spec.ts が担当する。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import {
  SHELL_USER,
  fireToggle,
  respondShellUser,
} from "../../test/app-shell-harness";
import {
  ANY_DM_BUTTON,
  dmButtonName,
  holdSession,
  respondDms,
} from "../../test/dm-handlers";
import { message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import { ChannelDetailView } from "./index";

const ID = "01JTESTROOM00000000000R001";
const OTHER = {
  id: "01JTESTUSER000000000000002",
  displayName: "テスト花子",
  isActive: true,
};
const RETIRED = {
  id: "01JTESTUSER000000000000009",
  displayName: "テスト元社員",
  isActive: false,
};
const OTHER_CARD = {
  userId: OTHER.id,
  displayName: "テスト花子",
  legalName: "テスト本名243花子",
};
type CardFixture = typeof OTHER_CARD;
let consoleError: MockInstance<typeof console.error>;

beforeEach(() => {
  respondShellUser();
  // ほかのエラーを隠さず、入れ子の警告だけを後で照合する。
  consoleError = vi.spyOn(console, "error");
});
afterEach(() => consoleError.mockRestore());

function respondDetail() {
  server.use(
    http.get("/api/channels/:channelId", () =>
      HttpResponse.json({
        id: ID,
        roomId: ID,
        name: "[UNIT_TEST]詳細チャンネル243",
        description: "",
        visibility: "public",
        departmentId: null,
        isCaseChannel: false,
        caseId: null,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        joined: true,
        canPost: true,
        readOnly: false,
        memberCount: 2,
        members: [SHELL_USER, OTHER],
      }),
    ),
  );
}

function respondProfileCards(cards: readonly CardFixture[] = [OTHER_CARD]) {
  const requestedIds: string[] = [];
  server.use(
    http.get("/api/users/:userId/profile-card", ({ params }) => {
      const userId = String(params.userId);
      requestedIds.push(userId);
      const card = cards.find((candidate) => candidate.userId === userId);
      if (card === undefined)
        return HttpResponse.json(
          { code: "NOT_FOUND", message: "[UNIT_TEST]カードがありません" },
          { status: 404 },
        );
      return HttpResponse.json({
        ...card,
        avatarVersion: null,
        department: { id: "testdept_pc243", name: "[UNIT_TEST]部署243" },
        status: { kind: "available", returnAt: null, message: null },
      });
    }),
  );
  return requestedIds;
}

function renderDetail() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/channels/${ID}`]}>
        <Routes>
          <Route
            path="/channels/:channelId"
            element={<ChannelDetailView channelId={ID} />}
          />
          <Route path="/dms/:roomId" element={<p>DMの画面243</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

async function messageRow(body: string) {
  const log = await screen.findByRole("log");
  const content = await within(log).findByText(body);
  const row = content.closest("li");
  if (row === null) throw new Error("投稿の行がありません");
  return row;
}

function openCard(row: HTMLElement, displayName: string) {
  const trigger = within(row).getByRole("button", {
    name: displayName,
  });
  const panelId = trigger.getAttribute("popovertarget");
  const panel = panelId === null ? null : document.getElementById(panelId);
  if (panel === null) throw new Error("カードの popover がありません");
  fireToggle(panel, "open");
  return { trigger, panel };
}

describe("#243 S-05 の投稿者のプロフィールカード", () => {
  it("#243 AC-1: 在職中の投稿者の名前はボタンで、開くとプロフィールカードに本名・部署が出る", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: OTHER, body: "[UNIT_TEST]在職者243" }),
    ]);
    const requestedIds = respondProfileCards();
    renderDetail();
    const row = await messageRow("[UNIT_TEST]在職者243");
    expect(requestedIds).toEqual([]);
    const { trigger, panel } = openCard(row, "テスト花子");
    await within(panel).findByText("テスト本名243花子");
    expect(within(panel).getByText("[UNIT_TEST]部署243")).toBeDefined();
    expect(within(panel).getByText("在席")).toBeDefined();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(requestedIds).toEqual([OTHER.id]);
  });

  it("#243 AC-1: カードを付ける行でも、p の中に div を入れず、入れ子の警告を出さない", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: OTHER, body: "[UNIT_TEST]入れ子243" }),
    ]);
    renderDetail();
    const row = await messageRow("[UNIT_TEST]入れ子243");
    expect(row.querySelector("p [popover]")).toBeNull();
    const errors = consoleError.mock.calls
      .map((args) => args.map(String).join(" "))
      .join("\n");
    expect(errors).not.toMatch(
      /cannot be a descendant of|cannot contain a nested|validateDOMNesting/,
    );
  });

  it("#243 AC-1: カードの取得に失敗したらカードの中にエラーを出す", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: OTHER, body: "[UNIT_TEST]取得失敗243" }),
    ]);
    server.use(
      http.get("/api/users/:userId/profile-card", () =>
        HttpResponse.json(
          { code: "INTERNAL_ERROR", message: "[UNIT_TEST]カード取得失敗243" },
          { status: 500 },
        ),
      ),
    );
    renderDetail();
    const row = await messageRow("[UNIT_TEST]取得失敗243");
    const { panel } = openCard(row, "テスト花子");
    expect(await within(panel).findByRole("alert")).toBeDefined();
  });

  it("#243 AC-2: ほかの投稿者のカードの「DMを送る」でその人との DM へ移る", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: OTHER, body: "[UNIT_TEST]DM開始243" }),
    ]);
    respondProfileCards();
    const dms = respondDms({ names: { [OTHER.id]: "テスト花子" } });
    const user = renderDetail();
    const { panel } = openCard(
      await messageRow("[UNIT_TEST]DM開始243"),
      "テスト花子",
    );
    await within(panel).findByText("テスト本名243花子");
    await user.click(
      await within(panel).findByRole("button", {
        name: dmButtonName("テスト花子"),
      }),
    );
    expect(await screen.findByText("DMの画面243")).toBeDefined();
    expect(dms.startBodies).toEqual([{ partnerUserId: OTHER.id }]);
  });

  it("#243 AC-2: 自分の投稿の名前のカードには「DMを送る」を出さない", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: SHELL_USER, body: "[UNIT_TEST]自分243" }),
    ]);
    respondProfileCards([
      {
        userId: SHELL_USER.id,
        displayName: "testuser_001",
        legalName: "テスト本名243自分",
      },
    ]);
    renderDetail();
    // 参加者欄の他人への DM が出た時点で、セッションの利用者が確定している。
    await screen.findByRole("button", { name: dmButtonName("テスト花子") });
    const { panel } = openCard(
      await messageRow("[UNIT_TEST]自分243"),
      "testuser_001",
    );
    await within(panel).findByText("テスト本名243自分");
    expect(
      within(panel).queryByRole("button", { name: ANY_DM_BUTTON }),
    ).toBeNull();
    expect(panel.textContent).not.toMatch(ANY_DM_BUTTON);
  });

  it("#243 AC-2: セッションが届く前は、ほかの投稿者のカードにも「DMを送る」を出さない", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: OTHER, body: "[UNIT_TEST]セッション待ち243" }),
    ]);
    respondProfileCards();
    const session = holdSession(SHELL_USER);
    try {
      renderDetail();
      const { panel } = openCard(
        await messageRow("[UNIT_TEST]セッション待ち243"),
        "テスト花子",
      );
      await within(panel).findByText("テスト本名243花子");
      expect(
        within(panel).queryByRole("button", { name: ANY_DM_BUTTON }),
      ).toBeNull();
      expect(panel.textContent).not.toMatch(ANY_DM_BUTTON);
      session.release();
      expect(
        await within(panel).findByRole("button", {
          name: dmButtonName("テスト花子"),
        }),
      ).toBeDefined();
    } finally {
      session.release();
    }
  });

  it("#243 AC-3: 退職者の名前は押せないまま「（退職者）」を併記し、有効な投稿者だけがボタンになる", async () => {
    respondDetail();
    respondMessages([
      message(1, { author: RETIRED, body: "[UNIT_TEST]退職者243" }),
      message(2, { author: OTHER, body: "[UNIT_TEST]有効な投稿者243" }),
    ]);
    renderDetail();
    const retiredRow = await messageRow("[UNIT_TEST]退職者243");
    expect(retiredRow.textContent).toContain("テスト元社員");
    expect(retiredRow.textContent).toContain("（退職者）");
    expect(
      within(retiredRow).queryByRole("button", {
        name: "テスト元社員",
      }),
    ).toBeNull();
    const registerName = `${RETIRED.displayName}の投稿を整理スペースに登録`;
    expect(
      within(retiredRow).getAllByRole("button", {
        name: registerName,
      }),
    ).toHaveLength(1);
    expect(
      within(retiredRow)
        .queryAllByRole("button")
        .filter((button) => {
          const label =
            button.getAttribute("aria-label") ?? button.textContent ?? "";
          return (
            label !== registerName &&
            !/返信/.test(label) &&
            !label.startsWith("リアクションを付ける") &&
            !label.startsWith("付けた人") &&
            !button.hasAttribute("aria-pressed")
          );
        }),
    ).toEqual([]);
    expect(within(retiredRow).queryAllByRole("link")).toEqual([]);
    expect(retiredRow.textContent).not.toMatch(ANY_DM_BUTTON);
    expect(retiredRow.querySelector("[popover]")).toBeNull();
    expect(
      retiredRow.querySelector('[aria-controls^="profile-card-"]'),
    ).toBeNull();
    const activeRow = await messageRow("[UNIT_TEST]有効な投稿者243");
    const trigger = within(activeRow).getByRole("button", {
      name: "テスト花子",
    });
    expect(trigger.getAttribute("aria-controls")).toMatch(
      new RegExp(`^profile-card-${OTHER.id}`),
    );
    expect(activeRow.textContent).not.toContain("退職者");
  });

  it("#243 AC-4: 改名した投稿者の過去の投稿は、カードにいまの名前が出た後も、閉じた後も、投稿の時点の名前のまま", async () => {
    respondDetail();
    respondMessages([
      message(1, {
        author: { ...OTHER, displayName: "テスト旧名" },
        body: "[UNIT_TEST]改名前243",
      }),
    ]);
    respondProfileCards([{ ...OTHER_CARD, displayName: "テスト新名" }]);
    renderDetail();
    const row = await messageRow("[UNIT_TEST]改名前243");
    expect(
      within(row).getByRole("button", { name: "テスト旧名" }),
    ).toBeDefined();
    expect(screen.getByRole("log").textContent).not.toContain("テスト新名");
    const { trigger, panel } = openCard(row, "テスト旧名");
    await within(panel).findByText("テスト新名");
    expect(within(row).getByRole("button", { name: "テスト旧名" })).toBe(
      trigger,
    );
    expect(trigger.textContent).toBe("テスト旧名");
    // カード自身には今の名前が出るため、そのパネルだけを除いて行の文字を調べる。
    const outsideCard = () => {
      const copy = row.cloneNode(true);
      if (!(copy instanceof HTMLElement))
        throw new Error("投稿の行を複製できません");
      copy.querySelectorAll("[popover]").forEach((element) => element.remove());
      return copy.textContent;
    };
    expect(outsideCard()).toContain("テスト旧名");
    expect(outsideCard()).not.toContain("テスト新名");
    fireToggle(panel, "closed");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(within(row).getByRole("button", { name: "テスト旧名" })).toBe(
      trigger,
    );
    expect(row.textContent).toContain("テスト旧名");
    expect(outsideCard()).not.toContain("テスト新名");
  });

  it("#243 AC-5: 表示名が同じ別人の投稿でも、押した行の投稿者の ID でカードを取り、その ID で DM を始める", async () => {
    const x = { ...OTHER, displayName: "テスト同名" };
    const y = { ...x, id: "01JTESTUSER000000000000003" };
    respondDetail();
    respondMessages([
      message(1, { author: x, body: "[UNIT_TEST]同名X243" }),
      message(2, { author: y, body: "[UNIT_TEST]同名Y243" }),
    ]);
    const requestedIds = respondProfileCards([
      { userId: x.id, displayName: "テスト同名", legalName: "テスト本名243X" },
      { userId: y.id, displayName: "テスト同名", legalName: "テスト本名243Y" },
    ]);
    const dms = respondDms({
      names: { [x.id]: "テスト同名", [y.id]: "テスト同名" },
    });
    const user = renderDetail();
    const { panel } = openCard(
      await messageRow("[UNIT_TEST]同名Y243"),
      "テスト同名",
    );
    await within(panel).findByText("テスト本名243Y");
    expect(requestedIds).toEqual([y.id]);
    expect(requestedIds.filter((id) => id === x.id)).toHaveLength(0);
    await user.click(
      await within(panel).findByRole("button", {
        name: dmButtonName("テスト同名"),
      }),
    );
    expect(await screen.findByText("DMの画面243")).toBeDefined();
    expect(dms.startBodies).toEqual([{ partnerUserId: y.id }]);
    expect(
      dms.startBodies.filter((body) => body.partnerUserId === x.id),
    ).toHaveLength(0);
  });
});
