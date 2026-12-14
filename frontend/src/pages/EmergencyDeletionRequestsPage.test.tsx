import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authKeys, type SessionInfo } from "../features/auth";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { useDecideEmergencyDeletion } from "../features/emergency-deletions";
import { messageKeys, type ThreadRepliesData } from "../features/messages";
import { observeLateEmergencyDeletionPage } from "../test/emergency-deletion-harness";
import { message, reply } from "../test/message-handlers";
import { server } from "../test/server";
import {
  disposeUserSwitchApps,
  renderUserSwitchApp,
  settleUserSwitchApps,
} from "../test/user-switch-harness";
import { EmergencyDeletionRequestsPage } from "./EmergencyDeletionRequestsPage";

const url = "/emergency-deletion-requests";
const session = {
  user: {
    id: "testuser_482_reviewer",
    displayName: "testuser_482_reviewer",
    loginId: "testuser_482_reviewer",
  },
  permissions: ["perm.announcement.edit_delete"],
  reauthenticatedAt: null,
  mustChangePassword: false,
};
const createdAt = "2026-12-08T03:00:00.000Z";
const cursor = "test-cursor-482";
const olderReason = "[UNIT_TEST_482] 次のページの理由";
const body = "[UNIT_TEST_482] 決裁用の投稿本文";
const reason = "[UNIT_TEST_482] 申請理由";
const requesterName = "testuser_482_requester";
const row = {
  id: "01JTE2E0000000000048200100",
  status: "pending",
  reason,
  rejectReason: null,
  requestedBy: { id: requesterName, displayName: requesterName },
  message: {
    id: "01JTE2E0000000000048200101",
    channelId: "01JTE2E0000000000048200102",
    channelName: "検証用のお知らせ",
    parentMessageId: null,
    author: { id: "testuser_482_author", displayName: "testuser_482_author" },
    body,
    deleted: false,
    createdAt,
  },
  decidedBy: null,
  decidedAt: null,
  closedAt: null,
  createdAt,
};

function deferred() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function open(path = url, data: object = session) {
  const getSession = vi.fn(() => HttpResponse.json(data));
  server.use(http.get("*/api/auth/session", getSession));
  return {
    ...renderUserSwitchApp(path, { needles: [body, reason, requesterName] }),
    getSession,
  };
}

function queryFor(client: ReturnType<typeof open>["client"], value: string) {
  return client
    .getQueryCache()
    .findAll({ predicate: (query) => query.queryKey.includes(value) });
}

function openReauthenticated() {
  return open(url, { ...session, reauthenticatedAt: new Date().toISOString() });
}

async function startDecision(action: "approve" | "reject") {
  const label = action === "approve" ? "承認" : "却下";
  const button = await screen.findByRole("button", {
    name: new RegExp(`^${label}.*${requesterName}`),
  });
  fireEvent.click(button);
  if (action === "approve") return;
  const dialog = screen.getByRole("dialog", { name: "却下の理由" });
  fireEvent.click(within(dialog).getByRole("button", { name: "却下する" }));
}

afterEach(async () => {
  await settleUserSwitchApps();
  disposeUserSwitchApps();
});

describe("#482 S-37 緊急削除の申請", () => {
  it.each(["HTTP を中止する", "中止後も応答が届く"] as const)(
    "#482 7-2 AC-7: 絞り込みで保留中の取得を競合させても古い申請を残さない（%s）",
    async (mode) => {
      const gate = deferred();
      const handlerFinished = deferred();
      const networkAbort = vi.fn();
      const late =
        mode === "中止後も応答が届く"
          ? observeLateEmergencyDeletionPage(cursor)
          : undefined;
      const list = vi.fn(
        async ({
          request,
        }: {
          request: { url: string; signal: AbortSignal };
        }) => {
          const query = new URL(request.url).searchParams;
          if (query.get("cursor") !== null) {
            request.signal.addEventListener("abort", networkAbort, {
              once: true,
            });
            await gate.promise;
            const reply = HttpResponse.json({
              scope: "review",
              items: [{ ...row, reason: "[UNIT_TEST_482] 後着の理由" }],
              nextCursor: null,
            });
            handlerFinished.release();
            return reply;
          }
          return HttpResponse.json({
            scope: "review",
            items: query.get("status") === "pending" ? [row] : [],
            nextCursor: query.get("status") === "pending" ? cursor : null,
          });
        },
      );
      server.use(http.get("*/api/emergency-deletion-requests", list));
      const { client, user } = open();
      try {
        await user.click(
          await screen.findByRole("button", { name: "次のページ" }),
        );
        await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
        const response = late?.response();
        await user.selectOptions(
          screen.getByRole("combobox", { name: "状態" }),
          "rejected",
        );
        await waitFor(() =>
          expect(late?.abort ?? networkAbort).toHaveBeenCalledOnce(),
        );
        await screen.findByText("処理待ちの申請はありません");
        await act(async () => {
          gate.release();
          if (response !== undefined) {
            const page = await response;
            expect(page.items[0]?.reason).toBe("[UNIT_TEST_482] 後着の理由");
          }
          await handlerFinished.promise;
        });
        expect(queryFor(client, cursor)).toHaveLength(0);
        expect(screen.queryByText("[UNIT_TEST_482] 後着の理由")).toBeNull();
      } finally {
        gate.release();
        late?.restore();
      }
    },
  );

  it.each(["permission", "user", "leave"] as const)(
    "#482 AC-2: %s で取得済みの行・カーソルを捨て、再び開く場合も先頭から取得する",
    async (change) => {
      const list = vi.fn(({ request }: { request: { url: string } }) => {
        const params = new URL(request.url).searchParams;
        const scope = params.get("scope");
        const secondPage = params.get("cursor") === cursor;
        return HttpResponse.json({
          scope,
          items:
            scope === "mine"
              ? []
              : [{ ...row, reason: secondPage ? olderReason : reason }],
          nextCursor: scope === "review" && !secondPage ? cursor : null,
        });
      });
      server.use(http.get("*/api/emergency-deletion-requests", list));
      const { client, router, user, getSession } = open();
      await user.click(
        await screen.findByRole("button", { name: "次のページ" }),
      );
      await screen.findByText(olderReason);
      expect(queryFor(client, cursor)).toHaveLength(1);
      if (change === "leave") {
        await act(async () => {
          await router.navigate("/");
        });
      } else {
        const next = {
          ...session,
          user:
            change === "user"
              ? { ...session.user, id: "testuser_482_next" }
              : session.user,
          permissions: [],
        };
        getSession.mockImplementation(() => HttpResponse.json(next));
        act(() => {
          client.setQueryData(authKeys.session, next);
        });
      }
      expect(screen.queryByText(olderReason)).toBeNull();
      expect(queryFor(client, cursor)).toHaveLength(0);
      if (change === "leave") {
        await act(async () => {
          await router.navigate(url);
        });
        await screen.findByText(reason);
      } else {
        await screen.findByText("該当する申請はありません");
      }
      const last = list.mock.lastCall?.[0].request;
      expect(last).toBeDefined();
      expect(
        new URL(last?.url ?? url, window.location.href).searchParams.has(
          "cursor",
        ),
      ).toBe(false);
      expect(queryFor(client, cursor)).toHaveLength(0);
      expect(screen.queryByRole("button", { name: "最初のページ" })).toBeNull();
    },
  );

  it.each([
    { search: "", permissions: [], scope: "mine", status: "pending" },
    {
      search: "?view=mine&status=rejected",
      permissions: session.permissions,
      scope: "mine",
      status: "rejected",
    },
    {
      search: "?status=invalid",
      permissions: session.permissions,
      scope: "review",
      status: "pending",
    },
  ])(
    "#482 AC-3: $search の要求で、セッションに対応する $scope の一覧を選ぶ",
    async ({ search, permissions, scope, status }) => {
      const list = vi.fn(({ request }: { request: { url: string } }) => {
        const actualScope = new URL(request.url).searchParams.get("scope");
        return HttpResponse.json({
          scope: actualScope,
          items: [],
          nextCursor: null,
        });
      });
      server.use(http.get("*/api/emergency-deletion-requests", list));
      open(`${url}${search}`, { ...session, permissions });
      await screen.findByText(
        scope === "review"
          ? "処理待ちの申請はありません"
          : "該当する申請はありません",
      );
      const name =
        scope === "review" ? "緊急削除の申請" : "自分の緊急削除の申請";
      const region = screen.getByRole("region", { name });
      expect(
        within(region)
          .getByRole("heading", { name, level: 1 })
          .getAttribute("tabindex"),
      ).toBe("-1");
      const requestUrl = list.mock.lastCall?.[0].request.url;
      if (requestUrl === undefined)
        throw new Error("申請一覧の要求がありません");
      const params = new URL(requestUrl).searchParams;
      expect(params.get("scope")).toBe(scope);
      expect(params.get("status")).toBe(status);
    },
  );

  it("#482 AC-3: 同じ URL の画面で本人用の通知先を開くと状態とページを切り替える", async () => {
    const list = vi.fn(({ request }: { request: { url: string } }) => {
      const params = new URL(request.url).searchParams;
      const scope = params.get("scope");
      const secondPage = params.get("cursor") === cursor;
      return HttpResponse.json({
        scope,
        items:
          scope === "mine"
            ? []
            : [{ ...row, reason: secondPage ? olderReason : reason }],
        nextCursor: scope === "review" && !secondPage ? cursor : null,
      });
    });
    server.use(http.get("*/api/emergency-deletion-requests", list));
    const { client, router, user } = open();
    await user.click(await screen.findByRole("button", { name: "次のページ" }));
    await screen.findByText(olderReason);
    await act(async () => {
      await router.navigate(`${url}?view=mine&status=rejected`);
    });
    await screen.findByText("該当する申請はありません");
    expect(
      screen
        .getByRole("combobox", { name: "状態" })
        .querySelector("option:checked")
        ?.getAttribute("value"),
    ).toBe("rejected");
    expect(queryFor(client, cursor)).toHaveLength(0);
    expect(queryFor(client, "review")).toHaveLength(0);
    expect(screen.queryByText(olderReason)).toBeNull();
  });

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s の送信後に S-37 へ戻ると確定時に開いているページを取り直す",
    async (action) => {
      const gate = deferred();
      let decided = false;
      const list = vi.fn(() =>
        HttpResponse.json({
          scope: "review",
          items: decided ? [] : [row],
          nextCursor: null,
        }),
      );
      const send = vi.fn(async () => {
        await gate.promise;
        decided = true;
        return HttpResponse.json({
          id: row.id,
          status: action === "approve" ? "approved" : "rejected",
          decidedBy: session.user.id,
          decidedAt: createdAt,
        });
      });
      server.use(
        http.get("*/api/emergency-deletion-requests", list),
        http.post(`*/api/emergency-deletion-requests/:id/${action}`, send),
      );
      const { client, router } = openReauthenticated();
      try {
        await startDecision(action);
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await act(async () => {
          await router.navigate("/");
        });
        await act(async () => {
          await router.navigate(url);
        });
        await screen.findByText(reason);
        const previous = queryFor(client, "review")[0]?.queryKey;
        expect(list).toHaveBeenCalledTimes(2);
        gate.release();
        await screen.findByText("処理待ちの申請はありません");
        expect(list).toHaveBeenCalledTimes(3);
        expect(queryFor(client, "review")[0]?.queryKey).not.toEqual(previous);
        expect(screen.queryByText(reason)).toBeNull();
        expect(
          screen.queryByText(
            action === "approve" ? "承認しました" : "却下しました",
          ),
        ).toBeNull();
      } finally {
        gate.release();
      }
    },
  );

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s の確定で、開き直した一覧の却下対象と入力中の理由も捨てる",
    async (action) => {
      const commit = deferred();
      const freshRead = deferred();
      const draft = "検証用の却下理由";
      let decided = false;
      const list = vi.fn(async () => {
        if (decided) await freshRead.promise;
        return HttpResponse.json({
          scope: "review",
          items: decided ? [] : [row],
          nextCursor: null,
        });
      });
      const send = vi.fn(async () => {
        await commit.promise;
        decided = true;
        return HttpResponse.json({
          id: row.id,
          status: action === "approve" ? "approved" : "rejected",
          decidedBy: session.user.id,
          decidedAt: createdAt,
        });
      });
      server.use(
        http.get("*/api/emergency-deletion-requests", list),
        http.post("*/api/emergency-deletion-requests/:id/:action", send),
      );
      const { client, router, user } = openReauthenticated();
      try {
        await startDecision(action);
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await act(async () => {
          await router.navigate("/");
        });
        await act(async () => {
          await router.navigate(url);
        });
        await user.click(
          await screen.findByRole("button", {
            name: /却下.*testuser_482_requester/,
          }),
        );
        const dialog = screen.getByRole("dialog", { name: "却下の理由" });
        const textbox = within(dialog).getByRole("textbox");
        await user.type(textbox, draft);
        const submit = within(dialog).getByRole("button", { name: "却下する" });
        const oldKey = queryFor(client, "review")[0]?.queryKey;
        if (oldKey === undefined)
          throw new Error("確定前の一覧が見つかりません");
        commit.release();
        await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
        expect(screen.queryByText(reason)).toBeNull();
        expect(client.getQueryState(oldKey)).toBeUndefined();
        expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
        expect(screen.queryByDisplayValue(draft)).toBeNull();
        expect(screen.queryByRole("button", { name: "却下する" })).toBeNull();
        fireEvent.click(submit);
        freshRead.release();
        await screen.findByText("処理待ちの申請はありません");
        expect(send).toHaveBeenCalledOnce();
      } finally {
        commit.release();
        freshRead.release();
      }
    },
  );

  it("#482 AC-3: 決裁権限を拒否された場合は URL を置き換え、本人用を現在地として示す", async () => {
    server.use(
      http.get("*/api/emergency-deletion-requests", ({ request }) => {
        if (new URL(request.url).searchParams.get("scope") === "review")
          return HttpResponse.json(
            { code: "FORBIDDEN", message: "決裁できません" },
            { status: 403 },
          );
        return HttpResponse.json({
          scope: "mine",
          items: [],
          nextCursor: null,
        });
      }),
    );
    const { router } = open(`${url}?status=rejected&source=notification`, {
      ...session,
      permissions: [...session.permissions, "perm.workspace.manage"],
    });
    const heading = await screen.findByRole("heading", {
      name: "自分の緊急削除の申請",
      level: 1,
    });
    await screen.findByText("該当する申請はありません");
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("view")).toBe("mine");
    expect(params.get("status")).toBe("rejected");
    expect(params.get("source")).toBe("notification");
    expect(router.state.historyAction).toBe("REPLACE");
    expect(document.activeElement).toBe(heading);
    const review = screen.getByRole("link", {
      name: "緊急削除の申請",
    });
    const mine = screen.getByRole("link", {
      name: "自分の緊急削除の申請",
    });
    expect(review.getAttribute("aria-current")).not.toBe("page");
    expect(mine.getAttribute("aria-current")).toBe("page");
    expect(screen.getByText(/決裁する権限がありません/)).toBeDefined();
  });

  it("#482 AC-3: 絞り込みの直後に決裁用の取得を拒否されても、本人用の URL にその状態を保つ", async () => {
    const list = vi.fn(({ request }: { request: { url: string } }) => {
      const params = new URL(request.url).searchParams;
      const scope = params.get("scope");
      if (scope === "review" && params.get("status") === "rejected")
        return HttpResponse.json(
          { code: "FORBIDDEN", message: "決裁できません" },
          { status: 403 },
        );
      return HttpResponse.json({ scope, items: [], nextCursor: null });
    });
    server.use(http.get("*/api/emergency-deletion-requests", list));
    const { router, user } = open(url);
    await screen.findByText("処理待ちの申請はありません");
    expect(screen.queryByText(/決裁する権限がありません/)).toBeNull();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "状態" }),
      "rejected",
    );
    await screen.findByText("該当する申請はありません");
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get("view")).toBe("mine");
    expect(params.get("status")).toBe("rejected");
    const request = list.mock.lastCall?.[0].request;
    if (request === undefined)
      throw new Error("本人用の一覧の要求がありません");
    expect(new URL(request.url).searchParams.get("status")).toBe("rejected");
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("#482 AC-2: セッションの応答が届くまで一覧を要求しない", async () => {
    const gate = deferred();
    const getSession = vi.fn(async () => {
      await gate.promise;
      return HttpResponse.json(session);
    });
    const list = vi.fn(() =>
      HttpResponse.json({ scope: "review", items: [], nextCursor: null }),
    );
    server.use(
      http.get("*/api/auth/session", getSession),
      http.get("*/api/emergency-deletion-requests", list),
    );
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ReauthProvider>
            <EmergencyDeletionRequestsPage />
          </ReauthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      await waitFor(() => expect(getSession).toHaveBeenCalledOnce());
      expect(screen.getByRole("status").textContent).toBe("読み込み中です");
      expect(list).not.toHaveBeenCalled();
    } finally {
      gate.release();
    }
    await screen.findByText("処理待ちの申請はありません");
    expect(list).toHaveBeenCalledOnce();
  });

  it.each([
    [200, "承認しました", 3],
    [409, "この申請はすでに処理されています", 3],
    [403, "再認証が必要です", 2],
    [
      500,
      "一覧を読み込み直しました。この申請の状態を一覧で確かめてください",
      3,
    ],
  ] as const)(
    "#482 AC-2: 決裁の送信中に状態を切り替えても応答 %s の案内が届く",
    async (status, text, reads) => {
      const gate = deferred();
      const list = vi.fn(({ request }: { request: { url: string } }) =>
        HttpResponse.json({
          scope: "review",
          items:
            new URL(request.url).searchParams.get("status") === "pending"
              ? [row]
              : [],
          nextCursor: null,
        }),
      );
      const send = vi.fn(async () => {
        await gate.promise;
        if (status === 200)
          return HttpResponse.json({
            id: row.id,
            status: "approved",
            decidedBy: session.user.id,
            decidedAt: createdAt,
          });
        return HttpResponse.json(
          {
            code:
              status === 409
                ? "CONFLICT"
                : status === 403
                  ? "REAUTH_REQUIRED"
                  : "INTERNAL",
            message: text,
          },
          { status },
        );
      });
      server.use(
        http.get("*/api/emergency-deletion-requests", list),
        http.post("*/api/emergency-deletion-requests/:id/approve", send),
      );
      const { client, user } = openReauthenticated();
      const changes: string[] = [];
      const stop = client.getQueryCache().subscribe((event) => {
        if (
          event.query.queryKey[0] === "emergency-deletions" &&
          (event.type === "added" || event.type === "removed")
        )
          changes.push(event.type);
      });
      try {
        await startDecision("approve");
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await user.selectOptions(
          screen.getByRole("combobox", { name: "状態" }),
          "rejected",
        );
        await screen.findByText("処理待ちの申請はありません");
        const previous = queryFor(client, "review")[0]?.queryKey;
        changes.length = 0;
        gate.release();
        await screen.findByText(text);
        await waitFor(() => expect(list).toHaveBeenCalledTimes(reads));
        const current = queryFor(client, "review")[0]?.queryKey;
        expect(current?.[3]).toBe("rejected");
        if (status === 403) {
          expect(current).toEqual(previous);
          expect(changes).toEqual([]);
        } else {
          expect(current).not.toEqual(previous);
          expect(changes.slice(0, 2)).toEqual(["removed", "added"]);
        }
      } finally {
        stop();
        gate.release();
      }
    },
  );

  it("#482 AC-2: 承認の送信中に次のページへ移ると、成功時にその行とカーソルを捨てる", async () => {
    const commit = deferred();
    const freshPage = deferred();
    let decided = false;
    const list = vi.fn(async ({ request }: { request: { url: string } }) => {
      const secondPage =
        new URL(request.url).searchParams.get("cursor") === cursor;
      if (decided) await freshPage.promise;
      return HttpResponse.json({
        scope: "review",
        items: decided
          ? []
          : [{ ...row, reason: secondPage ? olderReason : reason }],
        nextCursor: decided || secondPage ? null : cursor,
      });
    });
    const send = vi.fn(async () => {
      await commit.promise;
      decided = true;
      return HttpResponse.json({
        id: row.id,
        status: "approved",
        decidedBy: session.user.id,
        decidedAt: createdAt,
      });
    });
    server.use(
      http.get("*/api/emergency-deletion-requests", list),
      http.post("*/api/emergency-deletion-requests/:id/approve", send),
    );
    const { client, user } = openReauthenticated();
    try {
      await startDecision("approve");
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      fireEvent.click(
        screen.getByRole("button", { name: /却下.*testuser_482_requester/ }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      await user.click(screen.getByRole("button", { name: "次のページ" }));
      await screen.findByText(olderReason);
      expect(queryFor(client, cursor)).toHaveLength(1);
      commit.release();
      await screen.findByText("承認しました");
      await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
      expect(queryFor(client, cursor)).toHaveLength(0);
      expect(screen.queryByText(olderReason)).toBeNull();
      expect(screen.getByText("読み込み中です")).toBeDefined();
      const lastRequest = list.mock.lastCall?.[0].request;
      expect(lastRequest).toBeDefined();
      expect(
        new URL(lastRequest?.url ?? url, window.location.href).searchParams.has(
          "cursor",
        ),
      ).toBe(false);
      freshPage.release();
      await screen.findByText("処理待ちの申請はありません");
    } finally {
      commit.release();
      freshPage.release();
    }
  });

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s を拒否されたら決裁用の行・ダイアログを捨て本人用の見出しへ移る",
    async (action) => {
      server.use(
        http.get("*/api/emergency-deletion-requests", ({ request }) => {
          const scope = new URL(request.url).searchParams.get("scope");
          return HttpResponse.json({
            scope,
            items: scope === "review" ? [row] : [],
            nextCursor: null,
          });
        }),
        http.post(`*/api/emergency-deletion-requests/:id/${action}`, () =>
          HttpResponse.json(
            { code: "FORBIDDEN", message: "検証用の拒否" },
            { status: 403 },
          ),
        ),
      );
      const { client } = openReauthenticated();
      await startDecision(action);
      const heading = await screen.findByRole("heading", {
        level: 1,
        name: "自分の緊急削除の申請",
      });
      expect(document.activeElement).toBe(heading);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(reason)).toBeNull();
      expect(queryFor(client, "review")).toHaveLength(0);
    },
  );

  it("#482 AC-2: 決裁を中止したら、送信の応答を待たずに処理中の表示を解除する", async () => {
    const gate = deferred();
    const send = vi.fn(async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 500 });
    });
    server.use(
      http.post("*/api/emergency-deletion-requests/:id/approve", send),
    );
    const client = new QueryClient();
    client.setQueryData(authKeys.session, {
      ...session,
      reauthenticatedAt: new Date().toISOString(),
    });
    function Wrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <ReauthProvider>{children}</ReauthProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }
    const { result } = renderHook(useDecideEmergencyDeletion, {
      wrapper: Wrapper,
    });
    let submitting: ReturnType<typeof result.current.submit> | undefined;
    act(() => {
      submitting = result.current.submit("approve", {
        id: row.id,
        messageId: row.message.id,
        roomId: row.message.channelId,
        parentMessageId: null,
      });
    });
    try {
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(result.current.pending).toBe(true);
      act(() => result.current.abort());
      expect(result.current.pending).toBe(false);
    } finally {
      await act(async () => {
        gate.release();
        await submitting;
      });
    }
  });

  it("#482 AC-2: 却下を二重に送らず、422 の理由の指摘を入力欄に表示する", async () => {
    const gate = deferred();
    const invalid = "検証用の却下理由を確かめてください";
    const send = vi.fn(async () => {
      await gate.promise;
      return HttpResponse.json(
        { code: "VALIDATION_ERROR", fields: ["reason"], message: invalid },
        { status: 422 },
      );
    });
    server.use(
      http.get("*/api/emergency-deletion-requests", () =>
        HttpResponse.json({ scope: "review", items: [row], nextCursor: null }),
      ),
      http.post("*/api/emergency-deletion-requests/:id/reject", send),
    );
    const { user } = openReauthenticated();
    try {
      await user.click(
        await screen.findByRole("button", {
          name: /却下.*testuser_482_requester/,
        }),
      );
      const dialog = screen.getByRole("dialog", { name: "却下の理由" });
      const textbox = within(dialog).getByRole<HTMLTextAreaElement>("textbox", {
        name: "理由",
      });
      const submit = within(dialog).getByRole("button", { name: "却下する" });
      await user.type(textbox, "検証用の理由");
      act(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(submit.getAttribute("aria-disabled")).toBe("true");
      gate.release();
      await within(dialog).findByText(invalid);
      expect(textbox.value).toBe("検証用の理由");
      expect(textbox.getAttribute("aria-invalid")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(textbox));
      expect(submit.getAttribute("aria-disabled")).toBe("false");
      expect(send).toHaveBeenCalledOnce();
      await user.clear(textbox);
      expect(within(dialog).queryByText(invalid)).toBeNull();
      await user.click(
        within(dialog).getByRole("button", { name: "キャンセル" }),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /却下.*testuser_482_requester/ }),
      );
    } finally {
      gate.release();
    }
  });

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s の対象が見つからないとダイアログを閉じて一覧を取り直す",
    async (action) => {
      let missing = false;
      server.use(
        http.get("*/api/emergency-deletion-requests", () =>
          HttpResponse.json({
            scope: "review",
            items: missing ? [] : [row],
            nextCursor: null,
          }),
        ),
        http.post(`*/api/emergency-deletion-requests/:id/${action}`, () => {
          missing = true;
          return HttpResponse.json(
            { code: "NOT_FOUND", message: "申請が見つかりません" },
            { status: 404 },
          );
        }),
      );
      openReauthenticated();
      await startDecision(action);
      const notice = await screen.findByText("この申請は見つかりませんでした");
      await screen.findByText("処理待ちの申請はありません");
      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(reason)).toBeNull();
    },
  );

  it("#482 AC-2: 却下の再操作で古い案内を消し、成功するとダイアログを閉じて結果にフォーカスする", async () => {
    const gate = deferred();
    let calls = 0;
    let decided = false;
    server.use(
      http.get("*/api/emergency-deletion-requests", () =>
        HttpResponse.json({
          scope: "review",
          items: decided ? [] : [row],
          nextCursor: null,
        }),
      ),
      http.post("*/api/emergency-deletion-requests/:id/reject", async () => {
        calls += 1;
        if (calls === 1)
          return HttpResponse.json(
            { code: "REAUTH_REQUIRED", message: "検証用の案内" },
            { status: 403 },
          );
        await gate.promise;
        decided = true;
        return HttpResponse.json({
          id: row.id,
          status: "rejected",
          decidedBy: session.user.id,
          decidedAt: createdAt,
        });
      }),
    );
    const { user } = openReauthenticated();
    try {
      await startDecision("reject");
      const dialog = screen.getByRole("dialog", { name: "却下の理由" });
      const notice = await within(dialog).findByRole("alert");
      expect(notice.textContent).toBe("再認証が必要です");
      await user.click(
        within(dialog).getByRole("button", { name: "却下する" }),
      );
      await waitFor(() => expect(calls).toBe(2));
      expect(within(dialog).queryByRole("alert")).toBeNull();
      gate.release();
      const success = await screen.findByText("却下しました");
      expect(success.getAttribute("role")).toBe("status");
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(success));
      await user.selectOptions(
        screen.getByRole("combobox", { name: "状態" }),
        "rejected",
      );
      expect(screen.queryByText("却下しました")).toBeNull();
      await screen.findByText("処理待ちの申請はありません");
    } finally {
      gate.release();
    }
  });

  it.each(["approve", "reject"] as const)(
    "#482 AC-2: %s の権限以外の拒否は、結果を案内し、一覧を読み直さない",
    async (action) => {
      const message = "検証用の送信元のエラー";
      const list = vi.fn(() =>
        HttpResponse.json({ scope: "review", items: [row], nextCursor: null }),
      );
      server.use(
        http.get("*/api/emergency-deletion-requests", list),
        http.post(`*/api/emergency-deletion-requests/:id/${action}`, () =>
          HttpResponse.json(
            { code: "FORBIDDEN_ORIGIN", message },
            { status: 403 },
          ),
        ),
      );
      openReauthenticated();
      await startDecision(action);
      const notice = await screen.findByText(message);
      if (action === "reject")
        expect(within(screen.getByRole("dialog")).getByRole("alert")).toBe(
          notice,
        );
      else await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(screen.queryByText("再認証が必要です")).toBeNull();
      expect(screen.getByText(reason)).toBeDefined();
      expect(list).toHaveBeenCalledOnce();
    },
  );

  it.each(["決裁の結果確認", "本人用の読み込み"] as const)(
    "#482 AC-2: %s の失敗を手動で取り直すと、確認中の案内を使い分ける",
    async (flow) => {
      const afterDecision = flow === "決裁の結果確認";
      const fresh = deferred();
      let reads = 0;
      const scope = afterDecision ? "review" : "mine";
      server.use(
        http.get("*/api/emergency-deletion-requests", async () => {
          reads += 1;
          if (afterDecision && reads === 1)
            return HttpResponse.json({ scope, items: [row], nextCursor: null });
          if (reads === (afterDecision ? 2 : 1))
            return afterDecision
              ? new HttpResponse(null, { status: 500 })
              : HttpResponse.json(
                  { code: "FORBIDDEN", message: "検証用のアクセス拒否" },
                  { status: 403 },
                );
          await fresh.promise;
          return HttpResponse.json({ scope, items: [], nextCursor: null });
        }),
        http.post("*/api/emergency-deletion-requests/:id/approve", () =>
          HttpResponse.error(),
        ),
      );
      const { user } = afterDecision
        ? openReauthenticated()
        : open(`${url}?view=mine`);
      const checking =
        "結果を確かめられませんでした。一覧を読み込み直しています";
      try {
        if (afterDecision) {
          await startDecision("approve");
          await screen.findByText(/一覧も読み込めませんでした/);
        }
        await user.click(
          await screen.findByRole("button", { name: "もう一度読み込む" }),
        );
        await screen.findByText("読み込み中です");
        if (afterDecision) expect(screen.getByText(checking)).toBeDefined();
        else expect(screen.queryByText(checking)).toBeNull();
      } finally {
        fresh.release();
      }
      await screen.findByText(
        afterDecision
          ? "処理待ちの申請はありません"
          : "該当する申請はありません",
      );
      if (afterDecision)
        expect(
          await screen.findByText(/一覧を読み込み直しました/),
        ).toBeDefined();
    },
  );

  it.each(["承認", "却下"] as const)(
    "#482 AC-2: %s の再認証を中止すると閉じた後に操作元へ戻る",
    async (action) => {
      const send = vi.fn(() => new HttpResponse(null, { status: 500 }));
      server.use(
        http.get("*/api/emergency-deletion-requests", () =>
          HttpResponse.json({
            scope: "review",
            items: [row],
            nextCursor: null,
          }),
        ),
        http.post("*/api/emergency-deletion-requests/:id/:action", send),
      );
      const { user } = open();
      const button = await screen.findByRole("button", {
        name: new RegExp(`^${action}.*${requesterName}`),
      });
      let origin = button;
      if (action === "却下") {
        await user.click(button);
        origin = within(
          screen.getByRole("dialog", { name: "却下の理由" }),
        ).getByRole("button", { name: "却下する" });
      }
      const focus = vi.spyOn(origin, "focus").mockImplementation(() => {
        // ブラウザはモーダルが開いている間、モーダルの外の要素へフォーカスを移さない。
        if (screen.queryByRole("dialog", { name: "再認証" }) === null)
          HTMLElement.prototype.focus.call(origin);
      });
      try {
        await user.click(origin);
        const reauth = await screen.findByRole("dialog", { name: "再認証" });
        await user.click(
          within(reauth).getByRole("button", { name: "キャンセル" }),
        );
        await waitFor(() => expect(document.activeElement).toBe(origin));
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
        expect(
          screen.queryByRole("dialog", { name: "却下の理由" }) !== null,
        ).toBe(action === "却下");
        expect(send).not.toHaveBeenCalled();
      } finally {
        focus.mockRestore();
      }
    },
  );

  it.each([200, 409])(
    "#482 AC-2: 承認後の %s で行が消えても結果へフォーカスを移す",
    async (status) => {
      let decided = false;
      server.use(
        http.get("*/api/emergency-deletion-requests", () =>
          HttpResponse.json({
            scope: "review",
            items: decided ? [] : [row],
            nextCursor: null,
          }),
        ),
        http.post("*/api/emergency-deletion-requests/:id/approve", () => {
          decided = true;
          if (status === 409)
            return HttpResponse.json(
              { code: "CONFLICT", message: "この申請はすでに処理されています" },
              { status },
            );
          return HttpResponse.json({
            id: row.id,
            status: "approved",
            decidedAt: createdAt,
            decidedBy: session.user.id,
          });
        }),
      );
      const { user } = open(url, {
        ...session,
        reauthenticatedAt: new Date().toISOString(),
      });
      await user.click(
        await screen.findByRole("button", {
          name: /承認.*testuser_482_requester/,
        }),
      );
      const notice = await screen.findByText(
        status === 200 ? "承認しました" : "この申請はすでに処理されています",
      );
      await waitFor(() => expect(document.activeElement).toBe(notice));
      expect(screen.queryByText(reason)).toBeNull();
    },
  );

  it("#482 AC-3: セッション API で受け取った会社の決裁権限と review の応答から決裁の入口を表示する", async () => {
    const list = vi.fn(({ request }: { request: { url: string } }) => {
      const scope = new URL(request.url).searchParams.get("scope");
      return HttpResponse.json({ scope, items: [row], nextCursor: null });
    });
    server.use(http.get("*/api/emergency-deletion-requests", list));
    const app = open();
    await screen.findByRole("heading", { name: "緊急削除の申請", level: 1 });
    const button = await screen.findByRole("button", {
      name: /承認.*testuser_482_requester/,
    });
    expect(button.getAttribute("aria-label")).toContain(body);
    expect(app.getSession).toHaveBeenCalled();
    expect(list).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "緊急削除の申請" }).getAttribute("href"),
    ).toBe(url);
    expect(
      screen.queryByRole("link", { name: "自分の緊急削除の申請" }),
    ).toBeNull();
  });

  it("#482 AC-2: 要求の scope と一致しない応答から理由や決裁ボタンを表示しない", async () => {
    server.use(
      http.get("*/api/emergency-deletion-requests", () =>
        HttpResponse.json({ scope: "mine", items: [row], nextCursor: null }),
      ),
    );
    open();
    await screen.findByRole("button", { name: "もう一度読み込む" });
    expect(screen.queryByText(reason)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /承認.*testuser_482_requester/ }),
    ).toBeNull();
  });

  it("#482 AC-2: 決裁用の取得を拒否されたら本人用の一覧と見出しへ移る", async () => {
    server.use(
      http.get("*/api/emergency-deletion-requests", ({ request }) => {
        const scope = new URL(request.url).searchParams.get("scope");
        if (scope === "review")
          return HttpResponse.json(
            { code: "FORBIDDEN", message: "決裁できません" },
            { status: 403 },
          );
        return HttpResponse.json({ scope, items: [], nextCursor: null });
      }),
    );
    const { client } = open();
    const heading = await screen.findByRole("heading", {
      name: "自分の緊急削除の申請",
      level: 1,
    });
    expect(document.activeElement).toBe(heading);
    expect(await screen.findByText("該当する申請はありません")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "決裁する権限がありません",
    );
    expect(queryFor(client, "review")).toHaveLength(0);
  });

  it.each(["http", "network"])(
    "#482 7-2 AC-7: ページ移動と取得失敗で両ページを破棄し、手動操作まで再取得しない（%s）",
    async (failure) => {
      const pending = deferred();
      const nextCursor = "test-cursor-482";
      const list = vi.fn(async ({ request }: { request: { url: string } }) => {
        if (new URL(request.url).searchParams.get("cursor") === null)
          return HttpResponse.json({
            scope: "review",
            items: [row],
            nextCursor,
          });
        await pending.promise;
        return failure === "http"
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.error();
      });
      server.use(http.get("*/api/emergency-deletion-requests", list));
      const { client, user } = open();
      const next = await screen.findByRole("button", { name: "次のページ" });
      const previous = queryFor(client, "review")[0]?.queryKey;
      expect(previous).toBeDefined();
      try {
        await user.click(next);
        await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
        expect(screen.getByText("読み込み中です")).toBeTruthy();
        expect(screen.queryByText(reason)).toBeNull();
        if (previous === undefined)
          throw new Error("最初のページのキーがありません");
        expect(
          client.getQueryCache().findAll({ queryKey: previous, exact: true }),
        ).toHaveLength(0);
        expect(queryFor(client, nextCursor)).toHaveLength(1);
      } finally {
        pending.release();
      }
      const retry = await screen.findByRole("button", {
        name: "もう一度読み込む",
      });
      expect(queryFor(client, nextCursor)).toHaveLength(0);
      await user.tab();
      expect(list).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(reason)).toBeNull();
      await user.click(retry);
      await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
      await screen.findByText(reason);
    },
  );

  it("#482 AC-2: 却下の再認証中に同じ利用者が決裁権限を失うと両方のダイアログを閉じる", async () => {
    const reject = vi.fn(() => new HttpResponse(null, { status: 500 }));
    server.use(
      http.get("*/api/emergency-deletion-requests", ({ request }) => {
        const scope = new URL(request.url).searchParams.get("scope");
        return HttpResponse.json({
          scope,
          items: scope === "review" ? [row] : [],
          nextCursor: null,
        });
      }),
      http.post("*/api/emergency-deletion-requests/:id/reject", reject),
    );
    const { client, user } = open();
    await user.click(
      await screen.findByRole("button", {
        name: /却下.*testuser_482_requester/,
      }),
    );
    const rejection = screen.getByRole("dialog", { name: /却下/ });
    expect(
      within(rejection).getByText("個人名や機密は書かないでください"),
    ).toBeTruthy();
    await user.click(within(rejection).getByRole("textbox"));
    await user.paste("[UNIT_TEST_482] 却下する理由");
    await user.click(
      within(rejection).getByRole("button", { name: "却下する" }),
    );
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(
      within(reauth).getByRole("heading", { name: "緊急削除の却下の再認証" }),
    ).toBeTruthy();
    await act(async () => {
      client.setQueryData<SessionInfo>(
        authKeys.session,
        (current) => current && { ...current, permissions: [] },
      );
    });
    const personal = await screen.findByRole("heading", {
      name: "自分の緊急削除の申請",
      level: 1,
    });
    expect(document.activeElement).toBe(personal);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(reason)).toBeNull();
    expect(queryFor(client, "review")).toHaveLength(0);
    expect(reject).not.toHaveBeenCalled();
  });

  it("#482 AC-2: 再認証の期限切れは却下理由を保ち、案内をダイアログの中に置く", async () => {
    server.use(
      http.get("*/api/emergency-deletion-requests", () =>
        HttpResponse.json({ scope: "review", items: [row], nextCursor: null }),
      ),
      http.post("*/api/emergency-deletion-requests/:id/reject", () =>
        HttpResponse.json(
          { code: "REAUTH_REQUIRED", message: "再認証が必要です" },
          { status: 403 },
        ),
      ),
    );
    const { user } = open(url, {
      ...session,
      reauthenticatedAt: new Date().toISOString(),
    });
    await user.click(
      await screen.findByRole("button", {
        name: /却下.*testuser_482_requester/,
      }),
    );
    const rejection = screen.getByRole("dialog", { name: /却下/ });
    const textbox = within(rejection).getByRole<HTMLTextAreaElement>("textbox");
    await user.click(textbox);
    await user.paste("[UNIT_TEST_482] 入力を維持");
    await user.click(
      within(rejection).getByRole("button", { name: "却下する" }),
    );
    expect(await within(rejection).findByText("再認証が必要です")).toBeTruthy();
    expect(textbox.value).toBe("[UNIT_TEST_482] 入力を維持");
    expect(
      screen.getByRole("heading", { name: "緊急削除の申請", level: 1 }),
    ).toBeTruthy();
  });

  it.each(["parent", "reply"] as const)(
    "#482 7-2 AC-7: 画面を離れた後も同じ利用者には承認を反映する（%s）",
    async (kind) => {
      const gate = deferred();
      const channelId = row.message.channelId;
      const parent = message(1, { roomId: channelId, body });
      const child = reply(parent, 2, { body });
      const target = kind === "parent" ? parent : child;
      const approved = vi.fn(async () => {
        await gate.promise;
        return HttpResponse.json({
          id: row.id,
          status: "approved",
          decidedAt: createdAt,
          decidedBy: session.user.id,
        });
      });
      server.use(
        http.get("*/api/emergency-deletion-requests", () =>
          HttpResponse.json({
            scope: "review",
            items: [
              {
                ...row,
                message: {
                  ...row.message,
                  id: target.id,
                  parentMessageId: target.parentMessageId,
                },
              },
            ],
            nextCursor: null,
          }),
        ),
        http.post("*/api/emergency-deletion-requests/:id/approve", approved),
      );
      const app = open(url, {
        ...session,
        reauthenticatedAt: new Date().toISOString(),
      });
      try {
        await app.user.click(
          await screen.findByRole("button", {
            name: /承認.*testuser_482_requester/,
          }),
        );
        await waitFor(() => expect(approved).toHaveBeenCalledOnce());
        await act(async () => {
          await app.router.navigate("/");
        });
        const room = messageKeys.room(channelId);
        const thread = messageKeys.thread(parent.id);
        app.client.setQueryData(room, [parent]);
        app.client.setQueryData<ThreadRepliesData>(thread, {
          parent,
          replies: [child],
          joined: true,
          roomWritable: true,
          replyBlockedReason: null,
          caseRoom: false,
          caseId: null,
        });
        gate.release();
        await waitFor(() => {
          const current = app.client.getQueryData<ThreadRepliesData>(thread);
          expect(
            kind === "parent" ? current?.parent : current?.replies[0],
          ).toMatchObject({ id: target.id, deleted: true, body: null });
        });
        expect(app.client.getQueryData(room)).toMatchObject([
          { id: parent.id, deleted: kind === "parent" },
        ]);
        expect(screen.queryByText("承認しました")).toBeNull();
        expect(queryFor(app.client, "review")).toHaveLength(0);
      } finally {
        gate.release();
      }
    },
  );

  it.each(["success", "failure"] as const)(
    "#482 AC-2: 決裁の応答が不明な場合は一覧の読み直しの結果を案内する（%s）",
    async (result) => {
      const gate = deferred();
      let reads = 0;
      server.use(
        http.get("*/api/emergency-deletion-requests", async () => {
          reads += 1;
          if (reads === 1)
            return HttpResponse.json({
              scope: "review",
              items: [row],
              nextCursor: null,
            });
          await gate.promise;
          if (result === "failure")
            return new HttpResponse(null, { status: 500 });
          return HttpResponse.json({
            scope: "review",
            items: [],
            nextCursor: null,
          });
        }),
        http.post("*/api/emergency-deletion-requests/:id/approve", () =>
          HttpResponse.error(),
        ),
      );
      const { user } = open(url, {
        ...session,
        reauthenticatedAt: new Date().toISOString(),
      });
      try {
        await user.click(
          await screen.findByRole("button", {
            name: /承認.*testuser_482_requester/,
          }),
        );
        const progress = await screen.findByText(
          "結果を確かめられませんでした。一覧を読み込み直しています",
        );
        await waitFor(() => expect(document.activeElement).toBe(progress));
        expect(screen.queryByText(reason)).toBeNull();
        expect(screen.queryByText(/一覧を読み込み直しました/)).toBeNull();
      } finally {
        gate.release();
      }
      const notice = await screen.findByText(
        result === "success"
          ? /一覧を読み込み直しました/
          : /一覧も読み込めませんでした/,
      );
      await waitFor(() => expect(document.activeElement).toBe(notice));
    },
  );

  it("#482 7-2 AC-7: 通知の却下の絞り込みで本人にだけ却下理由と投稿の導線を出す", async () => {
    server.use(
      http.get("*/api/emergency-deletion-requests", ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (
          params.get("scope") !== "mine" ||
          params.get("status") !== "rejected"
        )
          return new HttpResponse(null, { status: 422 });
        return HttpResponse.json({
          scope: "mine",
          items: [
            {
              ...row,
              status: "rejected",
              rejectReason: "[UNIT_TEST_482] 却下の理由",
              decidedAt: createdAt,
              decidedBy: session.user,
              message: { ...row.message, parentMessageId: row.id },
            },
          ],
          nextCursor: null,
        });
      }),
    );
    open(`${url}?view=mine&status=rejected`, {
      ...session,
      user: {
        id: requesterName,
        displayName: requesterName,
        loginId: requesterName,
      },
      permissions: [],
    });
    await screen.findByRole("heading", {
      name: "自分の緊急削除の申請",
      level: 1,
    });
    expect(await screen.findByText("[UNIT_TEST_482] 却下の理由")).toBeTruthy();
    expect(screen.queryByRole("columnheader", { name: "申請者" })).toBeNull();
    expect(screen.queryByRole("button", { name: /承認|却下/ })).toBeNull();
    expect(
      screen.getByRole("link", { name: "投稿を開く" }).getAttribute("href"),
    ).toBe(
      `/channels/${row.message.channelId}?thread=${row.id}&reply=${row.message.id}`,
    );
  });
});
