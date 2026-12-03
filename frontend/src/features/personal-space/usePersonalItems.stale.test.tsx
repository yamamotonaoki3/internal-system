import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { apiClient } from "../../services/api-client";
import { createRenderWatch } from "../../test/render-watch";
import {
  channelPersonalItem,
  deferredPersonalResponse,
  folderList,
  itemList,
  mockPersonalLists,
  personalId,
} from "../../test/personal-space-handlers";
import { PersonalSpaceView } from "./components/PersonalSpaceView";

it("#420 2-8 AC-6: 登録の取得中に区画を離れると要求を取り消してキャッシュを除く", async () => {
  const held = deferredPersonalResponse();
  const received = vi.fn();
  const requests = vi.spyOn(apiClient, "get");
  mockPersonalLists({
    folders: () => folderList([], 1),
    items: () => {
      received();
      return held.promise;
    },
  });
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PersonalSpaceView userId={personalId(42)} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  try {
    await waitFor(() => expect(received).toHaveBeenCalledTimes(1));
    const request = requests.mock.calls.find(
      ([path]) => path === "/me/personal-items",
    );
    const signal = request?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.unmount();
    await waitFor(() => expect(signal?.aborted).toBe(true));
    expect(
      client.getQueryCache().findAll({ queryKey: ["personal-space", "items"] }),
    ).toEqual([]);
  } finally {
    held.release(itemList());
    view.unmount();
    client.clear();
    requests.mockRestore();
  }
});

it.each(["inaccessible", "error"])(
  "#420 2-8 AC-6: 開き直しが %s で終わるときも、確かめ直す前の名前やリンクは描かない",
  async (outcome) => {
    const original = channelPersonalItem("[UNIT_TEST] 古い名前");
    const held = deferredPersonalResponse();
    let reload = false;
    mockPersonalLists({
      folders: () => folderList([], 1),
      items: () => (reload ? held.promise : itemList([original])),
    });
    const watch = createRenderWatch([original.display.name]);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const open = () =>
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <watch.Watch>
              <PersonalSpaceView userId={personalId(42)} />
            </watch.Watch>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    open().unmount();
    const first = open();
    await screen.findByRole("link", { name: /古い名前/ });
    first.unmount();
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: ["personal-space", "items"] }),
      ).toHaveLength(0),
    );
    reload = true;
    watch.arm();
    const second = open();
    try {
      await screen.findByText("登録したものを読み込み中です");
      expect(screen.queryByRole("link", { name: /古い名前/ })).toBeNull();
      held.release(
        outcome === "error"
          ? HttpResponse.json(
              { code: "INTERNAL_ERROR", message: "テスト用の失敗" },
              { status: 500 },
            )
          : itemList([
              {
                ...original,
                sourceStatus: "inaccessible",
                display: null,
                destination: null,
              },
            ]),
      );
      if (outcome === "error")
        expect(
          document.body.contains(
            await screen.findByRole("button", { name: "再試行" }),
          ),
        ).toBe(true);
      else
        expect(
          document.body.contains(await screen.findByText("閲覧できません")),
        ).toBe(true);
      expect(watch.commits()).toBeGreaterThan(0);
      expect(watch.hits).toEqual([]);
    } finally {
      second.unmount();
      client.clear();
    }
  },
);
