// #499（C-240 の 5）：S-38 の一覧を先頭から取り直すとき、旧い GET の通信も中止することを確かめる。
// 通信の共通の部品を読むため、pages/ ではなくここに置く。データは架空。
import { act, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { createUnauthenticatedHandler } from "./features/auth/unauthenticated-handler";
import { ArchivePage } from "./pages/ArchivePage";
import { apiClient, setUnauthenticatedHandler } from "./services/api-client";
import { SHELL_USER } from "./test/app-shell-harness";
import {
  archivedItem,
  deferred,
  respondArchivedItems,
  respondChannelAdminSession,
} from "./test/channel-admin-handlers";
import { newClient, renderInApp } from "./test/thread-harness";

const LIST_KEY = ["channels", "archived", SHELL_USER.id];
const PRIVATE = archivedItem(1, { name: "[E2E_TEST] 非公開の部屋" });
const PUBLIC = archivedItem(2, {
  name: "[E2E_TEST] 公開の部屋",
  canOpen: true,
});
const internalError = () =>
  HttpResponse.json(
    { code: "INTERNAL_ERROR", message: "一覧を読み込めません" },
    { status: 500 },
  );
const renderArchive = () =>
  renderInApp(<ArchivePage />, { path: "/archive", client: newClient(false) });

it("#499 2-6 AC-6（C-240）: 再読み込みは旧いGETの通信も取り消し、遅れた失効の応答でログインへ移さない", async () => {
  respondChannelAdminSession([]);
  const stale = deferred();
  const calls = respondArchivedItems(async (_params, call) => {
    if (call === 1) return { items: [PRIVATE], nextCursor: "next" };
    if (call === 2) return internalError();
    if (call === 3) {
      await stale.promise;
      return HttpResponse.json(
        { code: "UNAUTHENTICATED", message: "ログインしてください" },
        { status: 401 },
      );
    }
    return { items: [PUBLIC], nextCursor: null };
  });
  const get = vi.spyOn(apiClient, "get");
  const listRequests = () =>
    get.mock.calls.flatMap(([url, config], index) =>
      url === "/admin/deleted-items"
        ? [{ config, result: get.mock.results[index] }]
        : [],
    );
  const { client, user, unmount } = renderArchive();
  const navigate = vi.fn();
  setUnauthenticatedHandler(
    createUnauthenticatedHandler({
      queryClient: client,
      navigate,
      currentPath: () => "/archive",
    }),
  );
  try {
    await user.click(
      await screen.findByRole("button", { name: "さらに読み込む" }),
    );
    const retry = await screen.findByRole("button", { name: "再読み込み" });
    act(() => {
      void client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await waitFor(() => expect(calls).toHaveLength(3));
    await user.click(retry);
    await screen.findByText(PUBLIC.name);
    const old = listRequests()[2];
    expect(old?.config?.signal?.aborted).toBe(true);
    await act(async () => {
      stale.release();
      await Promise.allSettled([old?.result?.value as Promise<unknown>]);
    });
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByText(PUBLIC.name)).toBeTruthy();
  } finally {
    stale.release();
    setUnauthenticatedHandler(() => undefined);
    get.mockRestore();
    unmount();
    client.clear();
  }
});
