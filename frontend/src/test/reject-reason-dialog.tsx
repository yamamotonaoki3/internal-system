// #506 AC-3（506-b。C-220、C-91）：却下の理由のダイアログ（S-11・S-29）に共通する動きを確かめる。データは架空。
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { LeaveGuardProvider } from "../features/leave-guard";

type DialogProps = {
  pending: boolean;
  deniedMessage?: string;
  onSubmit: (reason: string) => void;
  onClose: () => void;
};

const REASON = "テストの却下の理由";
const INVALID = "理由を1〜200文字で入力してください";

export function describeRejectReasonDialog(
  screenId: string,
  Dialog: ComponentType<DialogProps>,
) {
  function open(props: Partial<DialogProps> = {}) {
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const router = createMemoryRouter([
      {
        element: (
          <LeaveGuardProvider>
            <Dialog
              pending={false}
              onSubmit={onSubmit}
              onClose={onClose}
              {...props}
            />
            <Link to="/next">次の画面</Link>
            <Outlet />
          </LeaveGuardProvider>
        ),
        children: [
          { path: "/", element: <p>最初の画面</p> },
          { path: "/next", element: <p>移った先</p> },
        ],
      },
    ]);
    render(<RouterProvider router={router} />);
    return { onSubmit, onClose, user: userEvent.setup() };
  }
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox");
  const submitButton = () => screen.getByRole("button", { name: "却下する" });
  const cancelButton = () => screen.getByRole("button", { name: "キャンセル" });
  /** Esc に当たる cancel の出来事。止めていれば false */
  const pressEscape = () =>
    fireEvent(
      screen.getByRole("dialog", { name: "却下の理由" }),
      new Event("cancel", { bubbles: true, cancelable: true }),
    );

  describe(`#506 AC-3 ${screenId} の却下の理由のダイアログ`, () => {
    it("#506 AC-3 開いた状態で、空の欄だけを出し、誤りの文は出さない", () => {
      open();
      expect(
        screen.getByRole("dialog", { name: "却下の理由" }).hasAttribute("open"),
      ).toBe(true);
      expect(field().value).toBe("");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByText(INVALID)).toBeNull();
    });

    it("#506 AC-3 空の理由は送らず文を出し、入力して送ると文が消える", async () => {
      const { onSubmit, user } = open();
      await user.click(submitButton());
      expect(screen.getByText(INVALID)).toBeTruthy();
      expect(onSubmit).not.toHaveBeenCalled();
      await user.type(field(), `  ${REASON}  `);
      await user.click(submitButton());
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith(REASON);
      expect(screen.queryByText(INVALID)).toBeNull();
    });

    it("#506 AC-3 フォームの送信は、画面の読み込み直しを止める", async () => {
      const { user } = open();
      await user.type(field(), REASON);
      expect(fireEvent.submit(submitButton().closest("form")!)).toBe(false);
    });

    it("#506 AC-3 送信中は、送れず閉じられない", () => {
      const { onSubmit, onClose } = open({ pending: true });
      expect(submitButton()).toHaveProperty("disabled", true);
      expect(cancelButton()).toHaveProperty("disabled", true);
      fireEvent.change(field(), { target: { value: REASON } });
      fireEvent.submit(submitButton().closest("form")!);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(pressEscape()).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
    });

    it("#506 AC-3 未入力なら、キャンセルでも Esc でも確認せずに閉じる", async () => {
      const { onClose, user } = open();
      await user.click(cancelButton());
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(pressEscape()).toBe(false);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
      expect(screen.queryByText("入力した内容は失われます")).toBeNull();
    });

    it("#506 AC-3 入力があれば確かめ、編集を続けると理由の欄に戻り、破棄すると閉じる", async () => {
      const { onClose, user } = open();
      await user.type(field(), REASON);
      await user.click(cancelButton());
      await user.click(
        await screen.findByRole("button", { name: "編集を続ける" }),
      );
      await waitFor(() => expect(document.activeElement).toBe(field()));
      expect(onClose).not.toHaveBeenCalled();
      expect(field().value).toBe(REASON);
      await user.click(cancelButton());
      await user.click(
        await screen.findByRole("button", { name: "破棄して離れる" }),
      );
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it("#506 AC-3 画面を移る確認で破棄すると、入力した理由を捨てる", async () => {
      const { user } = open();
      await user.type(field(), REASON);
      await user.click(screen.getByRole("link", { name: "次の画面" }));
      await user.click(
        await screen.findByRole("button", { name: "破棄して離れる" }),
      );
      await screen.findByText("移った先");
      expect(field().value).toBe("");
    });

    it("#506 AC-3 権限が残る拒否の文は、ダイアログの中に出す", () => {
      open({ deniedMessage: "この申請は承認・却下できません" });
      expect(screen.getByRole("alert").textContent).toBe(
        "この申請は承認・却下できません",
      );
      expect(field().value).toBe("");
    });
  });
}
