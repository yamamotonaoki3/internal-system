import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  cancelDialog,
  continueEditing,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { respondProfileWorld } from "../../test/profile-handlers";
import { server } from "../../test/server";
import { ChannelRequestForm } from "./components/ChannelRequestForm";
import { RejectReasonDialog } from "./components/RejectReasonDialog";

it("#245 AC-1・AC-2 T-9: チャンネル申請は保存で空に戻り、再入力すると確認する", async () => {
  respondProfileWorld();
  server.use(
    http.post("/api/channel-requests", () =>
      HttpResponse.json(
        {
          id: "test-channel-request-245",
          departmentId: null,
          name: "テスト申請245",
          visibility: "public",
          status: "pending",
          rejectReason: null,
          createdAt: "2026-12-05T00:00:00.000Z",
          decidedAt: null,
          channelId: null,
        },
        { status: 201 },
      ),
    ),
  );
  const { user } = renderLeaveGuard(<ChannelRequestForm />);
  const name = await screen.findByRole("textbox", { name: "チャンネル名" });
  await user.type(name, "テスト申請245");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.click(screen.getByRole("button", { name: "申請する" }));
  await waitFor(() => expect(name).toHaveProperty("value", ""));
  await user.type(name, "テスト再入力245");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.clear(name);
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it("#245 AC-1・AC-4 T-21: チャンネル申請を却下する理由を入力すると Esc で確認する", async () => {
  const close = vi.fn();
  const { user } = renderLeaveGuard(
    <RejectReasonDialog pending={false} onSubmit={vi.fn()} onClose={close} />,
  );
  const dialog = screen.getByRole("dialog", { name: "却下の理由" });
  const reason = within(dialog).getByRole("textbox", { name: "理由" });
  await user.type(reason, "テスト却下理由");
  cancelDialog(dialog);
  await user.click(await continueEditing());
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(reason);
});
