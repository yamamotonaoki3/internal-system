// S-17 の「⋯」（案件の操作）メニューを開くテスト用の部品（#151。内容の編集・アーカイブは、このメニューの項目）。
import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

export const CASE_MENU_LABEL = "案件の操作";

/** 「⋯」を開く（すでに開いていれば何もしない） */
export async function openCaseMenu(user: UserEvent): Promise<HTMLElement> {
  const trigger = await screen.findByRole("button", { name: CASE_MENU_LABEL });
  if (trigger.getAttribute("aria-expanded") !== "true")
    await user.click(trigger);
  return screen.findByRole("menu", { name: CASE_MENU_LABEL });
}

/** メニューを開き、項目が押せる状態になるまで待って返す（無効のあいだは aria-disabled が付く） */
export async function enabledMenuItem(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  await openCaseMenu(user);
  const item = await screen.findByRole("menuitem", { name });
  await waitFor(() => expect(item.getAttribute("aria-disabled")).toBeNull());
  return item;
}

/** メニューを開いて項目を押す */
export async function chooseCaseMenuItem(
  user: UserEvent,
  name: string,
): Promise<void> {
  await user.click(await enabledMenuItem(user, name));
}
