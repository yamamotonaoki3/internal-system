import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  discardAndLeave,
  leaveDialogName,
  renderLeaveGuard,
} from "../../../test/leave-guard-harness";
import { useGuardedClose } from "./useGuardedClose";

function Form({
  isDirty,
  busy,
  onClose,
}: {
  isDirty: boolean;
  busy?: boolean;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const { requestClose } = useGuardedClose({
    isDirty,
    busy,
    onDiscard: () => undefined,
    focus: () => field.current?.focus(),
    onClose,
  });
  return (
    <>
      <input aria-label="名前" ref={field} />
      <button type="button" onClick={() => void requestClose()}>
        閉じる
      </button>
    </>
  );
}

const close = () => screen.getByRole("button", { name: "閉じる" });
const dialog = () => screen.queryByRole("dialog", { name: leaveDialogName });

it("#245 AC-1・AC-4 T-4: 変更ありの場合は、破棄を選んだ場合だけ閉じる", async () => {
  const onClose = vi.fn();
  const { user } = renderLeaveGuard(<Form isDirty onClose={onClose} />);
  await user.click(close());
  await user.click(await continueEditing());
  expect(onClose).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "名前" }),
    ),
  );
  await user.click(close());
  await user.click(await discardAndLeave());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it.each([
  { isDirty: false, busy: false, calls: 1 },
  { isDirty: true, busy: true, calls: 0 },
])(
  "#245 AC-1 T-4: 変更なし・送信中は確認を出さない（変更あり $isDirty / 送信中 $busy）",
  async ({ isDirty, busy, calls }) => {
    const onClose = vi.fn();
    const { user } = renderLeaveGuard(
      <Form isDirty={isDirty} busy={busy} onClose={onClose} />,
    );
    await user.click(close());
    expect(onClose).toHaveBeenCalledTimes(calls);
    expect(dialog()).toBeNull();
  },
);

it("#245 AC-1 T-4: 提供元のない画面で閉じられる", async () => {
  const onClose = vi.fn();
  const user = userEvent.setup();
  render(<Form isDirty onClose={onClose} />);
  await user.click(close());
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
});
