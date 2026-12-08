// #119 AC-4：S-34 の成功直後の表示（InitialPasswordNotice）。社員IDと初期パスワードを一度だけ文字で示す。
// 公開形の仮定：props は { loginId, initialPassword, onProceed }。
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { holdResponse } from "../../../test/leave-guard-harness";
import { InitialPasswordNotice } from "./InitialPasswordNotice";

// 架空の初期パスワード（テスト専用）
const TEST_INITIAL_PASSWORD = "Tq7#xZ9!mK2$pW4v";

it("#127 AC-1h: 完了の見出しを指定できる", () => {
  render(
    <InitialPasswordNotice
      loginId="testuser_127_notice"
      initialPassword={null}
      heading="パスワードを再発行しました"
      onProceed={vi.fn()}
    />,
  );
  expect(
    screen.getByRole("heading", { name: "パスワードを再発行しました" }),
  ).toBeTruthy();
});

function renderNotice(onProceed: () => void = () => {}) {
  return render(
    <InitialPasswordNotice
      loginId="e2euser_001"
      initialPassword={TEST_INITIAL_PASSWORD}
      onProceed={onProceed}
    />,
  );
}

describe("#119 AC-4 InitialPasswordNotice", () => {
  it("#119 AC-4: 社員IDと初期パスワードを文字で示し、入力欄には入れない", () => {
    renderNotice();
    expect(screen.getByText("e2euser_001")).toBeTruthy();
    const password = screen.getByText(TEST_INITIAL_PASSWORD);
    expect(password.closest("input, textarea")).toBeNull();
    expect(document.querySelectorAll("input, textarea")).toHaveLength(0);
  });

  it("#119 AC-4: 一度だけの表示・初回ログインでの変更・失ったときの再発行を案内する", () => {
    renderNotice();
    const text = document.body.textContent ?? "";
    expect(text).toMatch(/一度だけ/);
    expect(text).toMatch(/初回ログイン/);
    expect(text).toMatch(/再発行/);
  });

  it("#119 AC-4: 「ログイン画面へ進む」で onProceed を1回呼ぶ（キーボードでも押せる）", async () => {
    const onProceed = vi.fn();
    const user = userEvent.setup();
    renderNotice(onProceed);
    const button = screen.getByRole("button", { name: "ログイン画面へ進む" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it("#119 AC-4: 初期パスワードを console に出さない", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    renderNotice();
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain(
        TEST_INITIAL_PASSWORD,
      );
      spy.mockRestore();
    }
  });
});

describe("#464 AC-5: 初期パスワードのコピー", () => {
  const copyButton = () =>
    screen.getByRole("button", { name: "初期パスワードをコピー" });

  it("Tab と Enter でコピーし、値を含まない通知と履歴・同期の注意を出す", async () => {
    const user = userEvent.setup();
    renderNotice();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "登録が完了しました" }),
    );
    await user.tab();
    expect(document.activeElement).toBe(copyButton());
    await user.keyboard("{Enter}");
    expect(await navigator.clipboard.readText()).toBe(TEST_INITIAL_PASSWORD);
    expect((await screen.findByRole("status")).textContent).toMatch(
      /コピーしました/,
    );
    expect(screen.getByRole("status").textContent).not.toContain(
      TEST_INITIAL_PASSWORD,
    );
    expect(screen.getByText(/クリップボードの履歴や同期/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "続けて登録" })).toBeNull();
  });

  it.each(["拒否", "API が無い"])(
    "%s ときは文字を選択し、Ctrl+C を案内する",
    async (kind) => {
      const user = userEvent.setup();
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockRejectedValue(new Error(TEST_INITIAL_PASSWORD));
      const spies = (["log", "info", "warn", "error", "debug"] as const).map(
        (level) => vi.spyOn(console, level),
      );
      if (kind === "API が無い") Reflect.deleteProperty(navigator, "clipboard");
      try {
        renderNotice();
        await user.click(copyButton());
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("Ctrl+C");
        expect(alert.textContent).not.toContain(TEST_INITIAL_PASSWORD);
        expect(window.getSelection()?.toString()).toBe(TEST_INITIAL_PASSWORD);
        for (const spy of spies)
          expect(JSON.stringify(spy.mock.calls)).not.toContain(
            TEST_INITIAL_PASSWORD,
          );
      } finally {
        if (clipboard !== undefined)
          Object.defineProperty(navigator, "clipboard", clipboard);
        window.getSelection()?.removeAllRanges();
        write.mockRestore();
        for (const spy of spies) spy.mockRestore();
      }
    },
  );

  it.each(["成功", "失敗"])(
    "表示を終えた後にコピーが%sしても、通知も選択も出さない",
    async (outcome) => {
      const user = userEvent.setup();
      const copy = holdResponse();
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockImplementation(async () => {
          await copy.promise;
          if (outcome === "失敗")
            throw new Error("クリップボードに書き込めません");
        });
      const { rerender } = renderNotice();
      try {
        await user.click(copyButton());
        expect(write).toHaveBeenCalledExactlyOnceWith(TEST_INITIAL_PASSWORD);
        rerender(
          <InitialPasswordNotice
            loginId="e2euser_001"
            initialPassword={null}
            onProceed={vi.fn()}
          />,
        );
        await act(async () => copy.resolve());
        expect(
          screen.queryByRole("button", { name: "初期パスワードをコピー" }),
        ).toBeNull();
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(window.getSelection()?.toString()).toBe("");
      } finally {
        write.mockRestore();
      }
    },
  );

  it.each(["成功", "失敗"])(
    "別の表示に切り替わる前のコピーが%sしても通知・選択を更新しない",
    async (outcome) => {
      const user = userEvent.setup();
      const copy = holdResponse();
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockImplementation(async () => {
          await copy.promise;
          if (outcome === "失敗") throw new Error("書き込みが拒否されました");
        });
      const { rerender } = renderNotice();
      try {
        await user.click(copyButton());
        rerender(
          <InitialPasswordNotice
            loginId="e2euser_464_second"
            initialPassword="TEST_ONLY_464_SECOND!"
            onProceed={vi.fn()}
          />,
        );
        await act(async () => copy.resolve());
        expect(screen.queryByRole("status")).toBeNull();
        expect(screen.queryByRole("alert")).toBeNull();
        expect(window.getSelection()?.toString()).toBe("");
      } finally {
        write.mockRestore();
        window.getSelection()?.removeAllRanges();
      }
    },
  );

  it("再度コピーを押すと前の通知を消し、別の表示のコピーが待っている間に古い通知を出さない", async () => {
    const user = userEvent.setup();
    const oldCopy = holdResponse();
    const newCopy = holdResponse();
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(oldCopy.promise)
      .mockReturnValueOnce(newCopy.promise);
    const { rerender } = renderNotice();
    try {
      await user.click(copyButton());
      expect(await screen.findByRole("status")).toBeTruthy();
      await user.click(copyButton());
      expect(screen.queryByRole("status")).toBeNull();
      rerender(
        <InitialPasswordNotice
          loginId="e2euser_464_second"
          initialPassword="TEST_ONLY_464_SECOND!"
          onProceed={vi.fn()}
        />,
      );
      await user.click(copyButton());
      await act(async () => oldCopy.resolve());
      expect(screen.queryByRole("status")).toBeNull();
      await act(async () => newCopy.resolve());
      expect(await screen.findByRole("status")).toBeTruthy();
    } finally {
      write.mockRestore();
    }
  });

  it("選択を取得できない環境でもコピーの失敗を知らせる", async () => {
    const user = userEvent.setup();
    const selection = vi.spyOn(window, "getSelection").mockReturnValue(null);
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("書き込みが拒否されました"));
    try {
      renderNotice();
      await user.click(copyButton());
      expect((await screen.findByRole("alert")).textContent).toContain(
        "コピーできませんでした",
      );
    } finally {
      selection.mockRestore();
      write.mockRestore();
    }
  });

  it("#464 コードレビュー 軽微5: 文字を選べなかった場合は手動で選ぶよう案内する", async () => {
    const user = userEvent.setup();
    const selection = vi.spyOn(window, "getSelection").mockReturnValue(null);
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("書き込みが拒否されました"));
    try {
      renderNotice();
      await user.click(copyButton());
      expect((await screen.findByRole("alert")).textContent).toContain(
        "初期パスワードの文字を手動で選んでください",
      );
    } finally {
      selection.mockRestore();
      write.mockRestore();
    }
  });
});
