// #506 AC-2（C-240 の 5）：S-39 で対象だけを失ったら、描画を待たずに、その操作の中断の合図を止める。
// 「描画の前に再認証が終わる」順は画面の操作では作れないため、確認の部品を差し替えて、渡る合図を確かめる。データは架空。
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHELL_USER,
  installDomStubs,
  renderApp,
  type DomStubs,
} from "./test/app-shell-harness";
import {
  CHANNEL_EDIT_PERMISSION,
  adminChannel,
  adminChannelName,
  archivedAdminChannel,
  respondAdminChannel,
  respondAdminChannels,
} from "./test/channel-admin-handlers";
import { server } from "./test/server";

const held = vi.hoisted(() => ({
  signals: [] as AbortSignal[],
  stoppedAtStart: [] as boolean[],
}));

type Stub = { abortSignal?: AbortSignal; onForbidden?: () => void };
const stub = vi.hoisted(
  () =>
    function StubDialog({ abortSignal, onForbidden }: Stub) {
      return (
        <button
          type="button"
          onClick={() => {
            if (abortSignal) {
              held.signals.push(abortSignal);
              held.stoppedAtStart.push(abortSignal.aborted);
            }
            onForbidden?.();
          }}
        >
          差し替えた確認
        </button>
      );
    },
);
vi.mock(import("./features/channels/components/ChannelArchiveDialog"), () => ({
  ChannelArchiveDialog: stub,
}));
vi.mock(import("./features/channels/components/ChannelRestoreDialog"), () => ({
  ChannelRestoreDialog: stub,
}));

const GONE = "このチャンネルを管理できなくなったため、閉じました";
let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  held.signals.length = 0;
  held.stoppedAtStart.length = 0;
});
afterEach(() => stubs.restore());

const notFound = () =>
  HttpResponse.json(
    { code: "NOT_FOUND", message: "チャンネルが見つかりません" },
    { status: 404 },
  );

describe("#506 AC-2 S-39 の対象を失ったら、その操作の合図を止める", () => {
  it.each(["アーカイブ", "復元"])(
    "#506 AC-2: %sの対象の喪失が確定したら合図を止め、次に開いた対象の合図は止まっていない",
    async (action) => {
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            user: SHELL_USER,
            permissions: [CHANNEL_EDIT_PERMISSION],
            mustChangePassword: false,
            reauthenticatedAt: null,
          }),
        ),
      );
      const item = action === "復元" ? archivedAdminChannel : adminChannel;
      respondAdminChannels(() => ({
        items: [item(1), item(2)],
        nextCursor: null,
      }));
      respondAdminChannel(notFound);
      const user = userEvent.setup();
      renderApp("/channel-management");
      const open = async (n: number) => {
        await user.click(
          await screen.findByRole("button", {
            name: `${adminChannelName(n)}の操作`,
          }),
        );
        await user.click(await screen.findByRole("menuitem", { name: action }));
        return screen.getByRole("button", { name: "差し替えた確認" });
      };
      await user.click(await open(1));
      await waitFor(() => expect(screen.getByText(GONE)).toBeTruthy());
      expect(held.signals.map((signal) => signal.aborted)).toEqual([true]);
      // 次に開いた対象は、止めた合図を引き継がない
      await user.click(await open(2));
      expect(held.stoppedAtStart).toEqual([false, false]);
    },
  );
});
