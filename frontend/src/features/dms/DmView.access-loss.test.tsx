import type { InfiniteData } from "@tanstack/react-query";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link, Route, Routes, useNavigationType } from "react-router";
import { expect, it } from "vitest";
import { dmDetail, dmItem, respondDms } from "../../test/dm-handlers";
import {
  apiErrorResponse,
  message,
  respondMessages,
  respondReplies,
} from "../../test/message-handlers";
import { createRenderWatch } from "../../test/render-watch";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import { renderInApp, respondSelf } from "../../test/thread-harness";
import { messageKeys } from "../messages";
import type { DmPage } from "./api/dm-api";
import { dmKeys } from "./api/query-keys";
import { DmList } from "./components/DmList";
import { DmAccessLostNotice, DmView } from "./components/DmView";

const DETAIL = dmDetail(1);
const ITEM = dmItem(1);
const OTHER = dmItem(2);
const ROOM = DETAIL.roomId;
const PARENT = message(1, { roomId: ROOM, body: "[UNIT_TEST] DM の投稿" });
const NOTICE = "この DM を表示できなくなったため、DM の一覧に移りました";

function NavigationType() {
  return <span data-testid="navigation-type">{useNavigationType()}</span>;
}

it.each(["詳細", "メッセージ"])(
  "#505 C-240-5: DM の%sが拒否されたら、一覧の該当する相手も即座に外す",
  async (source) => {
    respondSelf();
    respondDms({ details: [DETAIL] });
    respondMessages([PARENT]);
    respondReplies({ parent: PARENT, joined: false });
    const oldList = deferred();
    const oldListStarted = deferred();
    const freshList = deferred();
    const lateRoom = deferred();
    const lateRoomStarted = deferred();
    let listCalls = 0;
    let denied = false;
    const lostDetails = dmKeys.detail(ROOM);
    const lostMessages = messageKeys.room(ROOM);
    const lostThread = messageKeys.thread(PARENT.id);
    server.use(
      http.get("/api/dms", async () => {
        const request = ++listCalls;
        if (request === 2) {
          oldListStarted.release();
          await oldList.promise;
        } else if (request > 2) await freshList.promise;
        return HttpResponse.json({
          items: request <= 2 ? [ITEM, OTHER] : [OTHER],
          nextCursor: null,
        });
      }),
      http.get(`/api/dms/${ROOM}`, () =>
        denied && source === "詳細"
          ? apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 拒否")
          : undefined,
      ),
      http.get(`/api/rooms/${ROOM}/messages`, async ({ request }) => {
        if (!denied) return undefined;
        if (source === "メッセージ")
          return apiErrorResponse(403, "FORBIDDEN", "[UNIT_TEST] 拒否");
        if (!new URL(request.url).searchParams.has("after")) return undefined;
        lateRoomStarted.release();
        await lateRoom.promise;
        return HttpResponse.json({
          items: [
            message(2, { roomId: ROOM, body: "[UNIT_TEST] 遅れて届く本文" }),
          ],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    const watch = createRenderWatch([
      ITEM.partner.displayName,
      "[UNIT_TEST] 遅れて届く本文",
    ]);
    const { client } = renderInApp(
      <watch.Watch>
        <NavigationType />
        <Routes>
          <Route
            path="/dms/:roomId"
            element={
              <>
                <DmList />
                <DmView roomId={ROOM} />
              </>
            }
          />
          <Route
            path="/dms"
            element={
              <>
                <DmAccessLostNotice />
                <DmList />
              </>
            }
          />
        </Routes>
      </watch.Watch>,
      { path: `/dms/${ROOM}?thread=${PARENT.id}` },
    );
    const deniedKey = source === "詳細" ? lostDetails : lostMessages;
    const cache = client.getQueryCache();
    const unwatch = cache.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query === cache.find({ queryKey: deniedKey, exact: true })
      )
        watch.arm();
    });
    try {
      await screen.findByRole("heading", {
        name: `@${ITEM.partner.displayName}`,
      });
      await screen.findByRole("link", { name: OTHER.partner.displayName });
      await waitFor(() =>
        expect(client.getQueryData(lostThread)).toBeDefined(),
      );
      void client.refetchQueries({ queryKey: dmKeys.list });
      await oldListStarted.promise;
      denied = true;
      if (source === "詳細") {
        void client.refetchQueries({ queryKey: lostMessages });
        await lateRoomStarted.promise;
      }
      await act(async () => {
        await client.refetchQueries({ queryKey: deniedKey });
      });
      expect(await screen.findByText(NOTICE)).toBeDefined();
      expect(screen.getByTestId("url").textContent).toBe("/dms");
      expect(screen.getByTestId("navigation-type").textContent).toBe("REPLACE");
      expect(screen.queryByText(PARENT.body ?? "")).toBeNull();
      for (const key of [lostDetails, lostMessages, lostThread]) {
        expect(client.getQueryState(key)).toBeUndefined();
      }
      const listRooms = () =>
        client
          .getQueryData<InfiniteData<DmPage>>(dmKeys.list)
          ?.pages.flatMap((page) => page.items.map((item) => item.roomId));
      expect(listRooms()).toEqual([OTHER.roomId]);
      await act(async () => {
        oldList.release();
        lateRoom.release();
      });
      expect(listRooms()).toEqual([OTHER.roomId]);
      expect(
        screen.getByRole("link", { name: OTHER.partner.displayName }),
      ).toBeDefined();
      expect(watch.commits()).toBeGreaterThan(0);
      expect(watch.hits).toEqual([]);
    } finally {
      unwatch();
      oldList.release();
      freshList.release();
      lateRoom.release();
    }
  },
);

it("#505 C-240-7: 初めて開いた DM の404では一覧へ移らない", async () => {
  respondSelf();
  respondDms();
  renderInApp(<DmView roomId={ROOM} />, { path: `/dms/${ROOM}` });
  expect(await screen.findByText("この DM は見つかりません")).toBeDefined();
  expect(screen.getByTestId("url").textContent).toBe(`/dms/${ROOM}`);
  expect(screen.queryByText(NOTICE)).toBeNull();
});

it("#505 C-240-5: 投稿が拒否された下書きは、閲覧が回復して開き直したときに復元される", async () => {
  respondSelf();
  respondDms({ details: [DETAIL] });
  respondMessages([PARENT]);
  const draft = "[UNIT_TEST] 505 の未送信投稿";
  const postError = "[UNIT_TEST] 投稿を拒否";
  const path = `/dms/${ROOM}`;
  let sent = 0;
  let denied = false;
  server.use(
    http.post(`/api/rooms/${ROOM}/messages`, () => {
      sent += 1;
      return apiErrorResponse(403, "FORBIDDEN", postError);
    }),
    http.get(`/api/rooms/${ROOM}/messages`, () =>
      denied
        ? apiErrorResponse(403, "FORBIDDEN", "[UNIT_TEST] 閲覧を拒否")
        : undefined,
    ),
  );
  const { client, user } = renderInApp(
    <Routes>
      <Route path={path} element={<DmView roomId={ROOM} />} />
      <Route path="/dms" element={<Link to={path}>同じ会話を開く</Link>} />
    </Routes>,
    { path },
  );
  const input = await screen.findByRole("textbox", { name: "メッセージ" });
  fireEvent.change(input, { target: { value: draft } });
  await user.click(screen.getByRole("button", { name: "送信" }));
  expect(await screen.findByText(postError, { exact: false })).toBeDefined();
  expect(input).toHaveProperty("value", draft);
  expect(screen.getByTestId("url").textContent).toBe(path);
  denied = true;
  await act(async () => {
    await client.refetchQueries({ queryKey: messageKeys.room(ROOM) });
  });
  const reopen = await screen.findByRole("link", { name: "同じ会話を開く" });
  expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
  denied = false;
  await user.click(reopen);
  await screen.findByText(PARENT.body);
  expect(
    await screen.findByRole("textbox", { name: "メッセージ" }),
  ).toHaveProperty("value", draft);
  expect(sent).toBe(1);
});
