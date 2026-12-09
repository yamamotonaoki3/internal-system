import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authKeys, type SessionInfo } from "../features/auth";
import { messageKeys, type ThreadRepliesData } from "../features/messages";
import { message, reply } from "../test/message-handlers";
import { server } from "../test/server";
import {
  disposeUserSwitchApps,
  renderUserSwitchApp,
  settleUserSwitchApps,
} from "../test/user-switch-harness";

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

afterEach(async () => {
  await settleUserSwitchApps();
  disposeUserSwitchApps();
});

describe("#482 S-37 緊急削除の申請", () => {
  it("#482 7-2 AC-7: 絞り込みで保留中の取得を中止し、後着した申請を残さない", async () => {
    const gate = deferred();
    const abort = vi.fn();
    const list = vi.fn(
      async ({
        request,
      }: {
        request: { url: string; signal: AbortSignal };
      }) => {
        const query = new URL(request.url).searchParams;
        if (query.get("cursor") !== null) {
          request.signal.addEventListener("abort", abort, { once: true });
          await gate.promise;
          return HttpResponse.json({
            scope: "review",
            items: [{ ...row, reason: "[UNIT_TEST_482] 後着の理由" }],
            nextCursor: null,
          });
        }
        return HttpResponse.json({
          scope: "review",
          items: query.get("status") === "pending" ? [row] : [],
          nextCursor:
            query.get("status") === "pending" ? "test-cursor-482" : null,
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
      await user.selectOptions(
        screen.getByRole("combobox", { name: "状態" }),
        "rejected",
      );
      await waitFor(() => expect(abort).toHaveBeenCalledOnce());
      await screen.findByText("処理待ちの申請はありません");
    } finally {
      gate.release();
    }
    expect(queryFor(client, "test-cursor-482")).toHaveLength(0);
    expect(screen.queryByText("[UNIT_TEST_482] 後着の理由")).toBeNull();
  });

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
      expect(document.activeElement).toBe(notice);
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
        expect(document.activeElement).toBe(progress);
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
      expect(document.activeElement).toBe(notice);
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
