import { screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  installDomStubs,
  renderApp,
  respondShellUser,
} from "./test/app-shell-harness";
import {
  PERSONAL_TITLE,
  mockPersonalLists,
} from "./test/personal-space-handlers";

let stubs: ReturnType<typeof installDomStubs>;
beforeEach(() => {
  stubs = installDomStubs();
  respondShellUser();
  mockPersonalLists();
});
afterEach(() => stubs.restore());

it.each([true, false])(
  "#420 2-8 AC-4: 幅が広い %s の画面でもメニューから S-33 に移れる",
  async (desktop) => {
    stubs.setDesktop(desktop);
    const { user } = renderApp();
    if (!desktop)
      await user.click(
        await screen.findByRole("button", { name: "メニューを開く" }),
      );
    const menu = desktop
      ? await screen.findByRole("navigation", { name: "メインメニュー" })
      : await screen.findByRole("dialog", { name: "メニュー" });
    const link = within(menu).getByRole("link", {
      name: PERSONAL_TITLE,
    });
    expect(link.getAttribute("href")).toBe("/personal-space");
    await user.click(link);
    expect(
      document.body.contains(
        await screen.findByRole("heading", { name: PERSONAL_TITLE, level: 1 }),
      ),
    ).toBe(true);
    expect(
      document.body.contains(
        await screen.findByText(/まだ登録したものがありません/),
      ),
    ).toBe(true);
  },
);
