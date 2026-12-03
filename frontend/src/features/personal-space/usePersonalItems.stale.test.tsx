import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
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
          await screen.findByRole("button", { name: "再試行" }),
        ).toBeInTheDocument();
      else
        expect(await screen.findByText("閲覧できません")).toBeInTheDocument();
      expect(watch.commits()).toBeGreaterThan(0);
      expect(watch.hits).toEqual([]);
    } finally {
      second.unmount();
      client.clear();
    }
  },
);
