import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link, useNavigationType } from "react-router";
import { describe, expect, it } from "vitest";
import { authKeys } from "../features/auth";
import { messageKeys } from "../features/messages";
import { threadKeys, type ThreadPage } from "../features/threads";
import type { InfiniteData } from "@tanstack/react-query";
import { apiErrorResponse, respondReplies } from "../test/message-handlers";
import { deferred } from "../test/search-handlers";
import { server } from "../test/server";
import { threadItem } from "../test/thread-handlers";
import { renderInApp, respondSelf } from "../test/thread-harness";
import { ThreadsPage } from "./ThreadsPage";

const LOST = threadItem(1, { parent: { body: "[UNIT_TEST] 閲覧を失う親" } });
const OTHER = threadItem(2, { parent: { body: "[UNIT_TEST] 閲覧できる親" } });
const NOTICE = "このスレッドを表示できなくなったため、閉じました";
const PATH = `/threads?thread=${LOST.parent.id}&reply=testuser_505_reply&keep=1`;

function NavigationType() {
  return <span data-testid="navigation-type">{useNavigationType()}</span>;
}

describe("#505 C-240-5・7: スレッド一覧と閲覧拒否", () => {
  it.each([false, true])(
    "閲覧後に拒否された親だけを捨てて閉じる（一時失敗を挟む: %s）",
    async (failedFirst) => {
      respondSelf();
      let status = 200;
      respondReplies({ parent: LOST.parent, joined: false });
      server.use(
        http.get(`/api/messages/${LOST.parent.id}/replies`, () =>
          status === 200
            ? undefined
            : apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST] 取得失敗"),
        ),
      );
      const old = deferred();
      const refreshed = deferred();
      const beforeLoss = deferred();
      const afterLoss = deferred();
      let calls = 0;
      server.use(
        http.get("/api/me/threads", async () => {
          const request = ++calls;
          if (request === 2) {
            beforeLoss.release();
            await old.promise;
          } else if (request >= 3) {
            afterLoss.release();
            await refreshed.promise;
          }
          return HttpResponse.json({
            items: request < 3 ? [LOST, OTHER] : [OTHER],
            nextCursor: null,
          });
        }),
      );
      const { client } = renderInApp(
        <>
          <NavigationType />
          <ThreadsPage />
        </>,
        { path: PATH },
      );
      const threadKey = messageKeys.thread(LOST.parent.id);
      const inList = () =>
        client
          .getQueryData<InfiniteData<ThreadPage>>(threadKeys.list)
          ?.pages.flatMap((page) => page.items.map((item) => item.parent.id));
      const refetch = () =>
        act(async () => {
          await client.refetchQueries({ queryKey: threadKey });
        });
      try {
        await screen.findByRole("link", { name: /閲覧を失う親/ });
        await waitFor(() =>
          expect(client.getQueryData(threadKey)).toBeDefined(),
        );
        if (failedFirst) {
          status = 500;
          await refetch();
          expect(client.getQueryData(threadKey)).toBeUndefined();
          expect(
            screen.getByText(/スレッドを読み込めませんでした/),
          ).toBeDefined();
        }
        void client.refetchQueries({ queryKey: threadKeys.list });
        await beforeLoss.promise;
        status = 403;
        await refetch();
        expect(await screen.findByText(NOTICE)).toBeDefined();
        expect(screen.getByTestId("url").textContent).toBe("/threads?keep=1");
        expect(screen.getByTestId("navigation-type").textContent).toBe(
          "REPLACE",
        );
        expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
        expect(screen.queryByText(LOST.parent.body ?? "")).toBeNull();
        expect(client.getQueryState(threadKey)).toBeUndefined();
        expect(inList()).toEqual([OTHER.parent.id]);
        await afterLoss.promise;
        await act(async () => old.release());
        expect(inList()).toEqual([OTHER.parent.id]);
        expect(
          screen.getByRole("link", { name: /閲覧できる親/ }),
        ).toBeDefined();
      } finally {
        old.release();
        refreshed.release();
      }
    },
  );

  it("初回に拒否されたときはその場で見つからないことを示す", async () => {
    respondSelf();
    server.use(
      http.get("/api/me/threads", () =>
        HttpResponse.json({ items: [OTHER], nextCursor: null }),
      ),
      http.get(`/api/messages/${LOST.parent.id}/replies`, () =>
        apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 拒否"),
      ),
    );
    renderInApp(<ThreadsPage />, { path: PATH });
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    expect(screen.getByTestId("url").textContent).toBe(PATH);
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("#339: まだ読めていない案件のスレッドが拒否されても、一覧の行は案件の資格の確かめに残す", async () => {
    respondSelf();
    const caseThread = { ...LOST, caseId: "01JTESTCASE000000000000505" };
    const replies = deferred();
    const refreshed = deferred();
    let held = false;
    server.use(
      http.get("/api/me/threads", async () => {
        // 拒否の後の取り直しは保留し、画面側で行を除いたかどうかだけを見る
        if (held) await refreshed.promise;
        return HttpResponse.json({
          items: [caseThread, OTHER],
          nextCursor: null,
        });
      }),
      http.get(`/api/messages/${LOST.parent.id}/replies`, async () => {
        await replies.promise;
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 拒否");
      }),
    );
    const { client } = renderInApp(<ThreadsPage />, { path: PATH });
    try {
      await screen.findByRole("link", { name: /閲覧を失う親/ });
      held = true;
      await act(async () => replies.release());
      expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
      expect(
        client
          .getQueryData<InfiniteData<ThreadPage>>(threadKeys.list)
          ?.pages.flatMap((page) => page.items.map((item) => item.parent.id)),
      ).toEqual([LOST.parent.id, OTHER.parent.id]);
    } finally {
      replies.release();
      refreshed.release();
    }
  });

  it("画面が残ったまま利用者が替わったら、前の利用者の拒否を持ち越さない", async () => {
    respondSelf();
    let denied = true;
    respondReplies({ parent: LOST.parent, joined: false });
    server.use(
      http.get("/api/me/threads", () =>
        HttpResponse.json({ items: [OTHER], nextCursor: null }),
      ),
      http.get(`/api/messages/${LOST.parent.id}/replies`, () =>
        denied
          ? apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 拒否")
          : undefined,
      ),
    );
    const { client } = renderInApp(<ThreadsPage />, { path: PATH });
    await screen.findByText("スレッドが見つかりません");
    denied = false;
    act(() => {
      client.setQueryData(authKeys.session, {
        user: {
          id: "01JTEST505SESSB00000000001",
          displayName: "testuser_505_b",
          loginId: "testuser_505_b",
        },
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
    });
    expect(await screen.findByText(LOST.parent.body ?? "")).toBeDefined();
    expect(screen.queryByText("スレッドが見つかりません")).toBeNull();
  });

  it("閲覧資格が戻ったスレッドは、閉じた後に開き直せる", async () => {
    respondSelf();
    let denied = false;
    respondReplies({ parent: LOST.parent, joined: false });
    server.use(
      http.get("/api/me/threads", () =>
        HttpResponse.json({ items: [OTHER], nextCursor: null }),
      ),
      http.get(`/api/messages/${LOST.parent.id}/replies`, () =>
        denied
          ? apiErrorResponse(403, "FORBIDDEN", "[UNIT_TEST] 拒否")
          : undefined,
      ),
    );
    const { client, user } = renderInApp(
      <>
        <Link to={PATH}>スレッドを開き直す</Link>
        <ThreadsPage />
      </>,
      { path: PATH },
    );
    const body = LOST.parent.body ?? "";
    await screen.findByText(body);
    denied = true;
    await act(async () => {
      await client.refetchQueries({
        queryKey: messageKeys.thread(LOST.parent.id),
      });
    });
    expect(await screen.findByText(NOTICE)).toBeDefined();
    denied = false;
    await user.click(screen.getByRole("link", { name: "スレッドを開き直す" }));
    expect(await screen.findByText(body)).toBeDefined();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it.each(["通常", "次ページ"])(
    "%sの一覧取得が拒否されたら取得済みの全ページを捨てる",
    async (kind) => {
      respondSelf();
      let denied = false;
      server.use(
        http.get("/api/me/threads", ({ request }) => {
          if (
            denied &&
            (kind === "通常" || new URL(request.url).searchParams.has("cursor"))
          )
            return apiErrorResponse(403, "FORBIDDEN", "[UNIT_TEST] 拒否");
          return HttpResponse.json({
            items: [LOST],
            nextCursor: "testuser_505_next",
          });
        }),
      );
      const { client, user } = renderInApp(<ThreadsPage />, {
        path: "/threads",
      });
      await screen.findByRole("link", { name: /閲覧を失う親/ });
      denied = true;
      if (kind === "通常") {
        await act(async () => {
          await client.refetchQueries({ queryKey: threadKeys.list });
        });
      } else {
        await user.click(screen.getByRole("button", { name: "さらに表示" }));
      }
      expect(await screen.findByRole("alert")).toBeDefined();
      expect(screen.queryByText(LOST.parent.body ?? "")).toBeNull();
      expect(client.getQueryData(threadKeys.list)).toBeUndefined();
    },
  );
});
