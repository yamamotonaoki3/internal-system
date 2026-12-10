import { act, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createRenderWatch } from "../test/render-watch";
import { renderInApp } from "../test/thread-harness";
import { respondMyThreads, threadItem } from "../test/thread-handlers";
import { ThreadsPage } from "./ThreadsPage";

it.each([403, 404])(
  "#505 レビュー8: 一覧の取り直しが %i のときは親の抜粋を隠す",
  async (status) => {
    const excerpt = "[UNIT_TEST_505]取得済みの親";
    const world = respondMyThreads([
      threadItem(1, { parent: { body: excerpt } }),
    ]);
    const { client } = renderInApp(<ThreadsPage />, { path: "/threads" });
    await screen.findByText(excerpt);
    world.failList = { status, times: 1 };
    await act(() => client.refetchQueries({ queryKey: ["threads", "list"] }));
    await screen.findByRole("alert");
    expect(screen.queryByText(excerpt)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "もう一度読み込む" }),
    ).toBeNull();
  },
);

it("#505 C-240-2: S-35 の取り直しが失敗したら親の抜粋を描かず、手で先頭のページだけを取り直せる", async () => {
  const original = "[UNIT_TEST_505]これまでの親";
  const fresh = "[UNIT_TEST_505]新しい親";
  const world = respondMyThreads(
    [threadItem(1, { parent: { body: original } }), threadItem(2)],
    { pageSize: 1 },
  );
  const watch = createRenderWatch([original]);
  const { user, client } = renderInApp(
    <watch.Watch>
      <ThreadsPage />
    </watch.Watch>,
    { path: "/threads" },
  );
  await screen.findByText(original);
  await user.click(screen.getByRole("button", { name: "さらに表示" }));
  await screen.findByText("[E2E_TEST]親2");

  world.failList = { status: 500, times: 1 };
  watch.arm();
  await act(() =>
    client.refetchQueries({ queryKey: ["threads", "list"], type: "active" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "スレッドの一覧を読み込めませんでした。",
  );
  expect(screen.queryByRole("list", { name: "スレッド一覧" })).toBeNull();
  expect(screen.queryByText("スレッドはまだありません")).toBeNull();
  expect(watch.commits()).toBeGreaterThan(0);
  expect(watch.hits).toEqual([]);
  watch.disarm();

  world.add(threadItem(3, { parent: { body: fresh } }));
  const before = world.listRequests.length;
  await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
  await screen.findByText(fresh);
  expect(
    world.listRequests
      .slice(before)
      .map((url) => url.searchParams.get("cursor")),
  ).toEqual([null]);
  expect(screen.queryByText(original)).toBeNull();
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});
