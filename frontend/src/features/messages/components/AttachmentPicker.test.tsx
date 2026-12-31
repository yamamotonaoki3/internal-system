// 項目285 W1：添付の窓口（AttachmentPicker）を、見つけやすいボタン（クリップの絵＋「ファイルを添付」）にする。
// 根拠：工程案（handoff の planner-案件画面の添付と参加者とスレッドの工程案-20261228.md）第6節の試験①〜⑧と、
//   設計 docs/design/attachments.md の部品の説明（受け付けの確認、選んだ後に値を空に戻す）。
// 入力欄の部品は1つなので、チャンネル・DM・案件・返信の4か所が同じになる。ここでは部品だけを確かめる。
// データは架空（[E2E_TEST] の付いたファイル名）。
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { AttachmentPicker } from "./AttachmentPicker";

const NAME = "ファイルを添付";

function file(name: string, size = 10) {
  return new File(["x".repeat(size)], name, { type: "" });
}

function renderPicker(props: { disabled?: boolean } = {}) {
  const onAdd = vi.fn();
  render(<AttachmentPicker files={[]} onAdd={onAdd} {...props} />);
  return { onAdd };
}

const button = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: NAME });
const input = () => screen.getByLabelText<HTMLInputElement>(NAME);

describe("項目285 W1 添付の窓口をボタンにする", () => {
  it("①名前「ファイルを添付」のボタンがある", () => {
    renderPicker();
    expect(button()).toBeInstanceOf(HTMLButtonElement);
    expect(button().type).toBe("button");
    expect(button().disabled).toBe(false);
  });

  it("②ボタンを押す・Enter・Space のどれでも、隠した input を開く", async () => {
    const user = userEvent.setup();
    renderPicker();
    const open = vi.spyOn(input(), "click");
    await user.click(button());
    expect(open).toHaveBeenCalledTimes(1);
    button().focus();
    await user.keyboard("{Enter}");
    expect(open).toHaveBeenCalledTimes(2);
    await user.keyboard(" ");
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("③ラベル「ファイルを添付」で input が取れ、選んだファイルを一覧に渡す（複数可）", async () => {
    const user = userEvent.setup();
    const { onAdd } = renderPicker();
    expect(input().type).toBe("file");
    expect(input().multiple).toBe(true);
    const a = file("[E2E_TEST]見積.pdf");
    const b = file("[E2E_TEST]写真.png");
    await user.upload(input(), [a, b]);
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(onAdd).toHaveBeenCalledWith([a, b]);
  });

  it("④送信中（disabled）は、ボタンも input も押せず、開かない", async () => {
    const user = userEvent.setup();
    const { onAdd } = renderPicker({ disabled: true });
    expect(button().disabled).toBe(true);
    expect(input().disabled).toBe(true);
    const open = vi.spyOn(input(), "click");
    await user.click(button());
    expect(open).not.toHaveBeenCalled();
    await user.upload(input(), file("[E2E_TEST]見積.pdf"));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("⑤受け付けない形式は、今どおり名前と理由を出し、一覧に入れない", async () => {
    const user = userEvent.setup();
    const { onAdd } = renderPicker();
    const ok = file("[E2E_TEST]見積.pdf");
    await user.upload(input(), [file("[E2E_TEST]vector.svg"), ok]);
    expect(screen.getByRole("alert").textContent).toBe(
      "[E2E_TEST]vector.svg：この形式のファイルは添付できません",
    );
    expect(onAdd).toHaveBeenCalledWith([ok]);
  });

  it("⑥同じファイルを続けて選べる（選んだ後に値を空に戻す）", async () => {
    const user = userEvent.setup();
    const { onAdd } = renderPicker();
    const same = file("[E2E_TEST]見積.pdf");
    await user.upload(input(), same);
    expect(input().value).toBe("");
    await user.upload(input(), same);
    expect(onAdd).toHaveBeenCalledTimes(2);
    expect(onAdd).toHaveBeenNthCalledWith(2, [same]);
  });

  it("⑦Tab で止まるのはボタン1つで、input には止まらない", async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.tab();
    expect(document.activeElement).toBe(button());
    await user.tab();
    expect(document.activeElement).not.toBe(input());
    expect(document.activeElement).toBe(document.body);
  });

  it("⑧クリップの絵（SVG）は読み上げに出ず、ボタンの名前は文字だけ", () => {
    renderPicker();
    const svg = button().querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    // 名前は文字だけ（getByRole の name の完全一致で、絵の分の名前が混ざらないことも確かめている）
    expect(button().textContent).toBe(NAME);
  });
});
