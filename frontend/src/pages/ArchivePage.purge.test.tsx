import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { expect, it } from "vitest";
import { TEST_PASSWORD } from "../test/auth-handlers";
import {
  archivedItem,
  deferred,
  respondArchivedItems,
  respondChannelAdminSession,
  respondManageWrites,
} from "../test/channel-admin-handlers";
import { server } from "../test/server";
import { newClient, renderInApp } from "../test/thread-harness";
import { ArchivePage } from "./ArchivePage";

const TARGET = archivedItem(498, { canPurge: true });
const OTHER = archivedItem(499);
const title = `チャンネル「${TARGET.name}」を削除しますか`;
const actionName = `チャンネル「${TARGET.name}」を削除`;

it("#498 2-6 AC-7（AC-1・AC-2）: 202 で削除行をすぐ外し、再取得が失敗しても戻さない", async () => {
  respondChannelAdminSession();
  const recorded = respondManageWrites({});
  const refresh = deferred<Response>();
  const post = deferred<Response>();
  const calls = respondArchivedItems((_params, call) => {
    if (call === 1) return { items: [TARGET, OTHER], nextCursor: null };
    if (call === 2) return refresh.promise;
    return { items: [OTHER], nextCursor: null };
  });
  const sent: unknown[] = [];
  server.use(
    http.post(`/api/admin/channels/${TARGET.id}/purge`, async ({ request }) => {
      sent.push(await request.json());
      return post.promise;
    }),
  );
  const { client, user, unmount } = renderInApp(<ArchivePage />, {
    path: "/archive",
    client: newClient(false),
  });
  try {
    await user.click(await screen.findByRole("button", { name: actionName }));
    expect(
      screen.queryByRole("button", {
        name: `チャンネル「${OTHER.name}」を削除`,
      }),
    ).toBeNull();
    const dialog = await screen.findByRole("dialog", { name: title });
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "削除",
    });
    await user.click(confirm);
    expect(
      within(dialog).getByText(/削除の理由を入力してください/),
    ).toBeTruthy();
    expect(sent).toEqual([]);
    const input = within(dialog).getByRole("textbox", { name: "理由" });
    await user.type(input, "[[UNIT_TEST]#498 削除理由");
    await user.click(confirm);
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    await waitFor(() =>
      expect(sent).toEqual([
        { version: TARGET.version, reason: "[UNIT_TEST]#498 削除理由" },
      ]),
    );
    expect(recorded.reauths).toBe(1);
    expect(confirm.disabled).toBe(true);
    expect(client.getMutationCache().getAll()).toEqual([]);

    await act(async () => {
      post.release(
        HttpResponse.json(
          { id: TARGET.id, state: "deleting" },
          { status: 202 },
        ),
      );
    });
    await screen.findByText(/削除を始めました/);
    expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    expect(screen.queryByRole("button", { name: actionName })).toBeNull();
    expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
    expect(screen.getByText(OTHER.name)).toBeTruthy();
    await waitFor(() => expect(calls).toHaveLength(2));

    await act(async () => {
      refresh.release(
        HttpResponse.json(
          {
            code: "INTERNAL_ERROR",
            message: "[UNIT_TEST]#498 一覧を取得できません",
          },
          { status: 500 },
        ),
      );
    });
    await user.click(await screen.findByRole("button", { name: "再読み込み" }));
    expect(await screen.findByText(OTHER.name)).toBeTruthy();
    expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
    expect(client.getMutationCache().getAll()).toEqual([]);
  } finally {
    post.release(new HttpResponse(null, { status: 500 }));
    refresh.release(new HttpResponse(null, { status: 500 }));
    unmount();
    client.clear();
  }
});
