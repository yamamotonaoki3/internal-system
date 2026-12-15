// #121 AC-1：Drawer（スマホ幅のメニュー。ネイティブ <dialog> を showModal() で開く）。
// jsdom には showModal がなく、フォーカスの閉じ込め・inert・Esc の既定処理・backdrop もない。ここでは、スタブ（showModal / close が open 属性を付け外しし、close イベントを出す）の範囲で
// 「開閉の状態・イベントへの反応・フォーカスの戻り先・aria」を確かめる。フォーカスの循環・背面のクリック不可・Esc・backdrop は e2e/app-shell.spec.ts で確かめる。
// 公開形の仮定（契約）：
//  - ヘッダーの開くボタン：名前「メニューを開く」。aria-expanded（開いている間 true）・aria-controls=dialog の id
//  - dialog：開いている間だけ role=dialog。名前に「メニュー」を含む（aria-labelledby）。中に nav と、名前に「閉じる」を含むボタン。中にログアウトは置かない
//  - 閉じる契機：Esc（cancel→close）・閉じるボタン・backdrop クリック（クリックの対象が dialog 自身のときだけ。中身はラッパーで覆う）・項目の選択
//  - 閉じたら開いたボタンへフォーカスを戻す（一度だけ）。画面幅が 768px 以上に変わって閉じたときは #main-content へ
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  findHome,
  installDomStubs,
  pressEscapeOn,
  renderApp,
  respondShellUser,
  type DomStubs,
} from "../../test/app-shell-harness";

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

async function renderDrawer() {
  respondShellUser();
  const rendered = renderApp("/");
  await findHome();
  const opener = screen.getByRole("button", { name: "メニューを開く" });
  return { ...rendered, opener };
}

function dialogElement(): HTMLDialogElement {
  const dialog = document.querySelector("dialog");
  if (dialog === null) throw new Error("dialog が見つかりません");
  return dialog;
}

describe("#121 AC-1 Drawer", () => {
  it("#121 AC-1: 初めは閉じていて（dialog は見えない）、開くボタンは aria-expanded=false・aria-controls が dialog を指す", async () => {
    const { opener } = await renderDrawer();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(opener.getAttribute("aria-controls")).toBe(dialogElement().id);
    expect(dialogElement().id).not.toBe("");
  });

  it("#523 レビュー指摘: dialog は左端に付けるため、中央寄せ（index.css の dialog:modal の margin: auto）を打ち消す m-0 と left-0 を持つ", async () => {
    // 実際の位置は e2e/drawer-position.spec.ts で測る（jsdom では測れない）
    await renderDrawer();
    const classes = dialogElement().classList;
    expect(classes.contains("m-0")).toBe(true);
    expect(classes.contains("left-0")).toBe(true);
  });

  it("#121 AC-1: 開くボタンを押すと dialog が開き、aria-expanded が true になり、フォーカスは閉じるボタンに移る", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog", { name: /メニュー/ });
    expect(opener.getAttribute("aria-expanded")).toBe("true");
    const close = within(dialog).getByRole("button", { name: /閉じる/ });
    await waitFor(() => expect(document.activeElement).toBe(close));
  });

  it("#121 AC-1: dialog の中に nav（ホーム。aria-current=page）があり、ログアウトは置かない", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = within(await screen.findByRole("dialog"));
    const nav = within(dialog.getByRole("navigation"));
    const home = nav.getByRole("link", { name: "ホーム" });
    expect(home.getAttribute("aria-current")).toBe("page");
    expect(dialog.queryByRole("button", { name: "ログアウト" })).toBeNull();
  });

  it("#121 AC-1: 閉じるボタンで閉じ、aria-expanded が false に戻り、フォーカスが開いたボタンに戻る", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /閉じる/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("#121 AC-1: Esc（cancel→close）で閉じ、フォーカスが開いたボタンに戻る", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await screen.findByRole("dialog");
    pressEscapeOn(dialogElement());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("#121 AC-1: 通常の終了では、開いたボタンへのフォーカス復帰は一度だけ行う", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await screen.findByRole("dialog");
    const focus = vi.spyOn(opener, "focus");
    pressEscapeOn(dialogElement());
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("#121 AC-1: close イベントが遅れて届く間に、利用者が別の有効な要素（ロゴのリンク）へフォーカスを移していたら、開いたボタンへ引き戻さない", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    stubs.deferCloseEvents(true);
    await user.click(within(dialog).getByRole("button", { name: /閉じる/ }));
    await waitFor(() =>
      expect(dialogElement().hasAttribute("open")).toBe(false),
    );
    const logo = within(screen.getByRole("banner"))
      .getAllByRole("link")
      .find((link) => link.getAttribute("href") === "/");
    if (logo === undefined) throw new Error("ロゴのリンクが見つかりません");
    act(() => logo.focus());
    stubs.flushCloseEvents();
    await waitFor(() =>
      expect(opener.getAttribute("aria-expanded")).toBe("false"),
    );
    expect(document.activeElement).toBe(logo);
  });

  it("#121 AC-1: backdrop のクリック（対象が dialog 自身）で閉じる", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await screen.findByRole("dialog");
    fireEvent.click(dialogElement());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("#121 AC-1: 中身（ラッパーの内側・nav）のクリックでは閉じない", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    const nav = within(dialog).getByRole("navigation");
    fireEvent.click(nav);
    fireEvent.click(nav.parentElement ?? nav);
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(opener.getAttribute("aria-expanded")).toBe("true");
  });

  it("#121 AC-1: 項目（ホーム）を選ぶと閉じる", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("link", { name: "ホーム" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.getAttribute("aria-expanded")).toBe("false");
  });

  it("#121 AC-1: 閉じたあとでも、もう一度開ける", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: /閉じる/,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(opener);
    expect(await screen.findByRole("dialog")).toBeDefined();
    expect(opener.getAttribute("aria-expanded")).toBe("true");
  });

  it("#121 AC-1: 開いたまま画面幅が 768px 以上に変わると閉じ、フォーカスは開いたボタンではなく #main-content に移る。767px に戻しても閉じたまま", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await screen.findByRole("dialog");
    const focus = vi.spyOn(opener, "focus");
    stubs.setDesktop(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("main")),
    );
    expect(focus).not.toHaveBeenCalled();
    stubs.setDesktop(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("#121 AC-1: 幅変更で閉じた後、遅れて届く close より前に利用者が別の有効な要素（ロゴのリンク）へ移したフォーカスは、main へ奪わない", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    await screen.findByRole("dialog");
    stubs.deferCloseEvents(true);
    stubs.setDesktop(true);
    await waitFor(() =>
      expect(dialogElement().hasAttribute("open")).toBe(false),
    );
    const logo = within(screen.getByRole("banner"))
      .getAllByRole("link")
      .find((link) => link.getAttribute("href") === "/");
    if (logo === undefined) throw new Error("ロゴのリンクが見つかりません");
    act(() => logo.focus());
    stubs.flushCloseEvents();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(logo);
    expect(document.activeElement).not.toBe(screen.getByRole("main"));
  });
});

// #337 AC-5：スマホ幅の検索の入口。ドロワーの nav のいちばん上に「メッセージを検索」（/search へのリンク）を置く。パソコンのサイドバーには置かない。
// 幅による出し分け（ヘッダーの検索の form を 768px 未満で隠すこと）は jsdom では分からないため e2e/app-shell.spec.ts で確かめる。
describe("#337 AC-5 Drawer の検索のリンク", () => {
  it("#337 AC-5: nav の中の最初のリンクが「メッセージを検索」で、/search を指す", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = within(await screen.findByRole("dialog"));
    const links = within(dialog.getByRole("navigation")).getAllByRole("link");
    expect(links[0]?.textContent).toBe("メッセージを検索");
    expect(links[0]?.getAttribute("href")).toBe("/search");
  });

  it("#337 AC-5: 「メッセージを検索」を選ぶと、ドロワーが閉じ、/search へ移る", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("link", { name: "メッセージを検索" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("path").textContent).toBe("/search");
    expect(
      await screen.findByRole("heading", { level: 1, name: "検索結果" }),
    ).toBeDefined();
  });

  it("#337 AC-5: /search を開いているときは、このリンクに aria-current=page が付く（ほかの項目と同じ）", async () => {
    respondShellUser();
    const { user } = renderApp("/search");
    await screen.findByRole("heading", { level: 1, name: "検索結果" });
    await user.click(screen.getByRole("button", { name: "メニューを開く" }));
    const dialog = within(await screen.findByRole("dialog"));
    expect(
      dialog
        .getByRole("link", { name: "メッセージを検索" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("#337 AC-5: パソコンのサイドバーには「メッセージを検索」のリンクを出さない（ドロワーが閉じている間、画面のどこにもリンクがない）", async () => {
    await renderDrawer();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("link", { name: "メッセージを検索" })).toBeNull();
    const sidebar = screen.getByRole("navigation", { name: "メインメニュー" });
    expect(
      within(sidebar).queryByRole("link", { name: "メッセージを検索" }),
    ).toBeNull();
  });

  it("#337 AC-5: ドロワーを開いたときのフォーカスは、今までどおり「メニューを閉じる」", async () => {
    const { user, opener } = await renderDrawer();
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    const close = within(dialog).getByRole("button", { name: /閉じる/ });
    await waitFor(() => expect(document.activeElement).toBe(close));
  });
});
