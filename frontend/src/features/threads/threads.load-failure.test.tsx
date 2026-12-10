import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  respondReplies,
  ROOM_ID,
} from "../../test/message-handlers";
import { createRenderWatch } from "../../test/render-watch";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import {
  renderInApp,
  renderPane,
  respondSelf,
} from "../../test/thread-harness";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { ThreadPane } from "./components/ThreadPane";

const parent = message(505, { body: "[UNIT_TEST_505]旧親" });
const childBody = "[UNIT_TEST_505]旧返信";
const oldBody = "[UNIT_TEST_505]以前の返信";
const child = reply(parent, 506, { body: childBody });
const old = reply(parent, 505, { body: oldBody });
const freshParent = { ...parent, body: "[UNIT_TEST_505]新しい親" };
const freshBody = "[UNIT_TEST_505]新しい返信";
const freshChild = reply(parent, 507, { body: freshBody });
const key = ["messages", "thread", parent.id];
const url = `/api/messages/${parent.id}/replies`;
const box = () => screen.getByRole("textbox", { name: "返信" });
const advance = (ms: number) =>
  act(async () => vi.advanceTimersByTimeAsync(ms));
const olderButton = () =>
  screen.queryByRole("button", { name: "以前の返信を表示" });

const replyPage = (message: typeof parent, items: (typeof child)[]) =>
  HttpResponse.json({
    parent: message,
    items,
    nextCursor: "same-cursor",
    hasMore: false,
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseId: null,
    caseRoom: false,
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  respondSelf();
  respondThreadReadOnly();
});
afterEach(() => vi.useRealTimers());

it.each(["手動", "定期"] as const)(
  "#505 C-240-2: S-07 の 500 後の%sの回復中も、案内と同じ返信欄を保ち、同じカーソルの後着は捨てる",
  async (way) => {
    const previous = deferred();
    const recovery = deferred();
    const queries: (string | null)[] = [];
    let loadingOlder = false;
    server.use(
      http.get(url, async ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.has("cursor")) {
          loadingOlder = true;
          await previous.promise;
          return replyPage(parent, [old]);
        }
        queries.push(params.get("after"));
        if (queries.length === 1) return replyPage(parent, [child]);
        if (queries.length === 2) return apiErrorResponse(500, "INTERNAL");
        await recovery.promise;
        return replyPage(freshParent, [freshChild]);
      }),
    );
    const watch = createRenderWatch([parent.body, childBody, oldBody]);
    const { user, client } = renderInApp(
      <watch.Watch>
        <ThreadPane parentMessageId={parent.id} />
      </watch.Watch>,
      { path: `/threads?thread=${parent.id}` },
    );
    try {
      await screen.findByText(childBody);
      const composer = box();
      fireEvent.change(composer, {
        target: { value: "[UNIT_TEST_505]下書き" },
      });
      await user.upload(
        screen.getByLabelText("ファイルを添付"),
        new File(["test"], "test_505_reply.txt", { type: "text/plain" }),
      );
      await user.click(
        screen.getByRole("button", { name: "以前の返信を表示" }),
      );
      await waitFor(() => expect(loadingOlder).toBe(true));
      watch.arm();

      await advance(2000);
      expect((await screen.findByRole("alert")).textContent).toContain(
        "スレッドを読み込めませんでした。",
      );
      expect(olderButton()).toBeNull();
      expect(client.getQueryData(key)).toBeUndefined();
      const retry = screen.getByRole("button", { name: "もう一度読み込む" });
      if (way === "手動") fireEvent.click(retry);
      else await advance(2000);
      await waitFor(() => expect(queries).toEqual([null, child.id, null]));

      fireEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
      await advance(2000);
      expect(queries).toEqual([null, child.id, null]);
      expect(box()).toBe(composer);
      expect(composer).toHaveProperty("value", "[UNIT_TEST_505]下書き");
      expect(
        screen.getByRole("list", { name: "送信前の添付" }).textContent,
      ).toContain("test_505_reply.txt");
      expect(screen.getByRole("alert")).toBeTruthy();
      expect(screen.queryByRole("log", { name: "返信一覧" })).toBeNull();

      recovery.release();
      await screen.findByText(freshBody);
      previous.release();
      await waitFor(() =>
        expect(
          screen.getByRole<HTMLButtonElement>("button", {
            name: "以前の返信を表示",
          }).disabled,
        ).toBe(false),
      );
      expect(screen.queryByText(oldBody)).toBeNull();
      expect(client.getQueryData(key)).toMatchObject({
        parent: { body: freshParent.body },
        replies: [{ body: freshBody }],
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(watch.commits()).toBeGreaterThan(0);
      expect(watch.hits).toEqual([]);
    } finally {
      recovery.release();
      previous.release();
    }
  },
);

it("#505 C-240-2: S-07 の初回失敗では入力欄を出さず、返信を確かめてから開く", async () => {
  const world = respondReplies({ parent, replies: [child] });
  let failed = true;
  server.use(
    http.get(url, () =>
      failed ? apiErrorResponse(500, "INTERNAL") : undefined,
    ),
  );
  const { user } = renderPane(parent.id);
  const alert = await screen.findByRole("alert");
  expect(screen.queryByRole("textbox", { name: "返信" })).toBeNull();
  failed = false;
  await user.click(
    within(alert).getByRole("button", { name: "もう一度読み込む" }),
  );
  await screen.findByText(childBody);
  expect(box()).toBeTruthy();
  expect(world.requests).toHaveLength(1);
});

it("#505 C-240-2: S-07 の取得に失敗しても返信を一度だけ送れ、送信後の取り直しで表示が戻る", async () => {
  const world = respondReplies({ parent, replies: [child] });
  let failing = true;
  server.use(
    http.get(url, ({ request }) =>
      failing && new URL(request.url).searchParams.has("after")
        ? apiErrorResponse(500, "INTERNAL")
        : undefined,
    ),
  );
  const { client, user } = renderPane(parent.id);
  await screen.findByText(childBody);
  await act(() => client.refetchQueries({ queryKey: key, exact: true }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "スレッドを読み込めませんでした。",
  );
  const sent = "testuser_505 送信した返信";
  await user.type(box(), sent);
  failing = false;
  await user.click(screen.getByRole("button", { name: "送信" }));
  await screen.findByRole("log", { name: "返信一覧" });
  await within(screen.getByRole("log")).findByText(sent);
  expect(world.posts).toEqual([sent]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("#505 レビュー3: 取得失敗の間に別の部屋へ移ったら同じ親の編集内容も持ち越さない", async () => {
  respondReplies({ parent, replies: [child] });
  function RoomThread() {
    const [roomId, setRoomId] = useState(ROOM_ID);
    return (
      <>
        <button
          type="button"
          onClick={() => setRoomId("01JTESTROOM00000000000R002")}
        >
          別の部屋へ移る
        </button>
        <ThreadPane parentMessageId={parent.id} roomId={roomId} />
      </>
    );
  }
  const { client, user } = renderInApp(<RoomThread />);
  const row = (await screen.findByText(childBody)).closest("li");
  if (row === null) throw new Error("返信の行がありません");
  await user.click(within(row).getByRole("button", { name: "編集" }));
  const draft = "[UNIT_TEST_505]編集途中の返信";
  fireEvent.change(screen.getByRole("textbox", { name: "メッセージの編集" }), {
    target: { value: draft },
  });
  server.use(http.get(url, () => apiErrorResponse(500, "INTERNAL")));
  await act(() => client.refetchQueries({ queryKey: key }));
  await screen.findByRole("alert");
  expect(screen.getByDisplayValue(draft)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "別の部屋へ移る" }));
  expect(screen.queryByDisplayValue(draft)).toBeNull();
});
