import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { ROOM_ID } from "../../test/message-handlers";
import { MessageEditForm } from "./components/MessageEditForm";

it.each(["Esc", "キャンセル"])(
  "#245 AC-1・AC-2 T-23: メッセージの編集中に移ると確認し、欄の %s では直ちに編集をやめる",
  async (action) => {
    const close = vi.fn();
    const { user } = renderLeaveGuard(
      <MessageEditForm
        roomId={ROOM_ID}
        messageId="test-message-245"
        originalBody="[E2E_TEST]元の本文"
        originalMentions={[]}
        hasAttachments={false}
        onClose={close}
      />,
    );
    const body = screen.getByRole("textbox", { name: "メッセージの編集" });
    await user.type(body, "変更");
    await user.click(leaveLink());
    await user.click(await continueEditing());
    expect(body).toHaveProperty("value", "[E2E_TEST]元の本文変更");
    if (action === "Esc") {
      await user.click(body);
      await user.keyboard("{Escape}");
    } else await user.click(screen.getByRole("button", { name: "キャンセル" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
  },
);
