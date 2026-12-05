import { fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  discardAndLeave,
  holdResponse,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { respondProfileWorld } from "../../test/profile-handlers";
import { server } from "../../test/server";
import { LogoutButton } from "../auth/components/LogoutButton";
import { ProfileForm } from "./ProfileForm";

const change = (field: HTMLElement, value: string) =>
  fireEvent.change(field, { target: { value } });

it("#245 AC-4 T-8c: ステータスの入力だけ変えた場合、ログアウトの確認から戻り予定へ戻る", async () => {
  respondProfileWorld();
  const { user } = renderLeaveGuard(
    <>
      <LogoutButton />
      <ProfileForm />
    </>,
  );
  change(
    await screen.findByRole("textbox", { name: "一言メッセージ" }),
    "[E2E_TEST]一言",
  );
  await user.click(screen.getByRole("button", { name: "ログアウト" }));
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(screen.getByLabelText("戻り予定"));
});

it("#245 AC-1・AC-2・AC-4 T-7: 表示名の変更で確認し、保存した表示値を新しい基準にする", async () => {
  const world = respondProfileWorld();
  const { user } = renderLeaveGuard(<ProfileForm />);
  const field = await screen.findByRole("textbox", { name: "表示名" });
  change(field, " testuser_245 ");
  await user.click(leaveLink());
  const keep = await continueEditing();
  expect(document.activeElement).toBe(keep);
  await user.click(keep);
  expect(document.activeElement).toBe(leaveLink());
  expect(field).toHaveProperty("value", " testuser_245 ");

  const save = screen.getByRole("button", { name: "表示名を保存" });
  await user.click(save);
  await waitFor(() =>
    expect(world.patchBodies).toEqual([{ displayName: "testuser_245" }]),
  );
  await waitFor(() => expect(save).toHaveProperty("disabled", false));
  expect(field).toHaveProperty("value", " testuser_245 ");
  change(field, "testuser_245");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  change(field, " testuser_245 ");
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
});

it("#245 AC-2 T-8: 保存を待つ間に書き換えた一言メッセージは引き続き確認する", async () => {
  const world = respondProfileWorld();
  const gate = holdResponse();
  const sent = vi.fn();
  server.use(
    http.patch("/api/me/profile", async ({ request }) => {
      sent(await request.json());
      await gate.promise;
      world.self.status.message = "[E2E_TEST]保存する値";
      return HttpResponse.json({
        displayName: world.self.displayName,
        status: "available",
        returnAt: null,
        statusMessage: world.self.status.message,
        updatedAt: "2026-12-05T00:00:00.000Z",
      });
    }),
  );
  const { user } = renderLeaveGuard(<ProfileForm />);
  const field = await screen.findByRole("textbox", { name: "一言メッセージ" });
  const save = screen.getByRole("button", { name: "ステータスを保存" });
  change(field, " [E2E_TEST]保存する値 ");
  await user.click(save);
  try {
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith({
        status: "available",
        statusMessage: "[E2E_TEST]保存する値",
      }),
    );
    change(field, "[E2E_TEST]まだ保存していない値");
  } finally {
    gate.resolve();
  }
  await waitFor(() => expect(save).toHaveProperty("disabled", false));
  await user.click(leaveLink());
  await user.click(await continueEditing());
  expect(field).toHaveProperty("value", "[E2E_TEST]まだ保存していない値");
  change(field, " [E2E_TEST]保存する値 ");
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it.each([false, true])(
  "#245 AC-2 T-8b: 在席に戻した後は開いた値と比べる（初めから外出 %s）",
  async (initiallyAway) => {
    const returnAt = "2026-12-05T15:30";
    respondProfileWorld(
      initiallyAway
        ? {
            self: {
              status: {
                kind: "away",
                returnAt: new Date(returnAt).toISOString(),
                message: null,
              },
            },
          }
        : {},
    );
    const { user } = renderLeaveGuard(<ProfileForm />);
    const away = await screen.findByRole("radio", { name: "外出" });
    const field = screen.getByLabelText("戻り予定");
    if (!initiallyAway) {
      await user.click(away);
      change(field, returnAt);
      await user.click(leaveLink());
      await user.click(await continueEditing());
    }
    await user.click(screen.getByRole("radio", { name: "在席" }));
    expect(field).toHaveProperty("value", "");
    await user.click(leaveLink());
    if (initiallyAway) await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
  },
);
