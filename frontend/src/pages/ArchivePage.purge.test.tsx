import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { Link, Route, Routes } from "react-router";
import { expect, it } from "vitest";
import { SHELL_USER } from "../test/app-shell-harness";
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

function respondForbiddenPurge() {
  respondChannelAdminSession();
  respondManageWrites({});
  server.use(
    http.post(`/api/admin/channels/${TARGET.id}/purge`, () =>
      HttpResponse.json(
        { code: "FORBIDDEN", message: "チャンネルを削除する権限がありません" },
        { status: 403 },
      ),
    ),
  );
}

async function receivePurgeDenial(
  user: ReturnType<typeof renderInApp>["user"],
) {
  await user.click(await screen.findByRole("button", { name: actionName }));
  const dialog = screen.getByRole("dialog", { name: title });
  await user.type(
    within(dialog).getByRole("textbox", { name: "理由" }),
    "確認用の理由",
  );
  await user.click(within(dialog).getByRole("button", { name: "削除" }));
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
  await screen.findByText("チャンネルを削除する権限がありません");
}

it("#498 2-6 AC-7（レビュー3回目）: 削除の403後に画面を開き直しても取り直し前の全ページと操作を出さない", async () => {
  respondForbiddenPurge();
  const older = archivedItem(500, { canPurge: true });
  const refresh = deferred<Response>();
  const calls = respondArchivedItems((_params, call) => {
    if (call === 1) return { items: [TARGET], nextCursor: "next" };
    if (call === 2) return { items: [older], nextCursor: null };
    return refresh.promise;
  });
  const { client, user, unmount } = renderInApp(
    <Routes>
      <Route
        path="/archive"
        element={
          <>
            <Link to="/other">別の画面へ</Link>
            <ArchivePage />
          </>
        }
      />
      <Route
        path="/other"
        element={<Link to="/archive">アーカイブを開き直す</Link>}
      />
    </Routes>,
    { path: "/archive", client: newClient(false) },
  );
  try {
    const listKey = ["channels", "archived", SHELL_USER.id];
    const otherListKey = ["channels", "archived", "testuser_498_other"];
    const relatedKey = [...listKey, "testuser_498_related_view"];
    const otherList = {
      pages: [{ items: [OTHER], nextCursor: null }],
      pageParams: [undefined],
    };
    client.setQueryData(otherListKey, otherList);
    client.setQueryData(relatedKey, otherList);
    await user.click(
      await screen.findByRole("button", { name: "さらに読み込む" }),
    );
    await screen.findByText(older.name);
    expect(client.getQueryData(listKey)).toMatchObject({
      pages: [{ items: [TARGET] }, { items: [older] }],
    });
    await receivePurgeDenial(user);
    await waitFor(() => expect(calls).toHaveLength(3));
    await user.click(screen.getByRole("link", { name: "別の画面へ" }));
    await user.click(
      screen.getByRole("link", { name: "アーカイブを開き直す" }),
    );
    expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
    expect(screen.queryByText(older.name, { exact: true })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /チャンネル「.+」を削除/ }),
    ).toBeNull();
    expect(client.getQueryData(listKey)).toBeUndefined();
    expect(client.getQueryData(otherListKey)).toEqual(otherList);
    expect(client.getQueryData(relatedKey)).toEqual(otherList);

    await act(async () => {
      refresh.release(HttpResponse.json({ items: [OTHER], nextCursor: null }));
    });
    expect(await screen.findByText(OTHER.name)).toBeTruthy();
    expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
    expect(screen.queryByText(older.name, { exact: true })).toBeNull();
  } finally {
    refresh.release(new HttpResponse(null, { status: 500 }));
    unmount();
    client.clear();
  }
});

it("#498 2-6 AC-7（レビュー3回目）: 削除の403後の取り直しが失敗しても再接続で現在の一覧に戻る", async () => {
  respondForbiddenPurge();
  const refresh = deferred<Response>();
  const calls = respondArchivedItems((_params, call) => {
    if (call === 1) return { items: [TARGET], nextCursor: null };
    if (call === 2) return refresh.promise;
    return { items: [OTHER], nextCursor: null };
  });
  const wasOnline = onlineManager.isOnline();
  const { client, user, unmount } = renderInApp(<ArchivePage />, {
    path: "/archive",
    client: newClient(false),
  });
  try {
    await receivePurgeDenial(user);
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      refresh.release(
        HttpResponse.json(
          { code: "INTERNAL_ERROR", message: "一覧の再取得に失敗しました" },
          { status: 500 },
        ),
      );
    });
    await screen.findByText("一覧の再取得に失敗しました");
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(await screen.findByText(OTHER.name)).toBeTruthy();
    expect(calls).toHaveLength(3);
    expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
    expect(screen.queryByText("読み込み中です")).toBeNull();
  } finally {
    refresh.release(new HttpResponse(null, { status: 500 }));
    unmount();
    client.clear();
    onlineManager.setOnline(wasOnline);
  }
});

it.each([
  { read: "次ページ", cursor: "next" },
  { read: "先頭からの再取得", cursor: null },
])(
  "#498 2-6 AC-7（レビュー3回目）・#499 C-240: $read の失敗後は先頭から取り直す",
  async ({ read, cursor }) => {
    respondChannelAdminSession();
    const calls = respondArchivedItems((_params, call) => {
      if (call === 1) return { items: [TARGET], nextCursor: "next" };
      if (call === 2)
        return HttpResponse.json(
          { code: "INTERNAL_ERROR", message: "一覧を読み込めません" },
          { status: 500 },
        );
      return { items: [OTHER], nextCursor: null };
    });
    const { client, user, unmount } = renderInApp(<ArchivePage />, {
      path: "/archive",
      client: newClient(false),
    });
    try {
      await screen.findByText(TARGET.name);
      if (read === "次ページ") {
        await user.click(
          screen.getByRole("button", { name: "さらに読み込む" }),
        );
      } else {
        await act(async () => {
          await client.refetchQueries({
            queryKey: ["channels", "archived", SHELL_USER.id],
            exact: true,
          });
        });
      }
      await user.click(
        await screen.findByRole("button", { name: "再読み込み" }),
      );
      await screen.findByText(OTHER.name);
      expect(calls.map((params) => params.get("cursor"))).toEqual([
        null,
        cursor,
        null,
      ]);
    } finally {
      unmount();
      client.clear();
    }
  },
);

it.each(["FORBIDDEN", "REAUTH_REQUIRED"])(
  "#498 2-6 AC-7（再レビュー3）: 一覧が古いときの削除要求の %s を出し分ける",
  async (code) => {
    respondChannelAdminSession();
    respondManageWrites({});
    const refresh = deferred<Response>();
    const calls = respondArchivedItems((_params, call) => {
      if (call === 2) return refresh.promise;
      return { items: call < 4 ? [TARGET, OTHER] : [OTHER], nextCursor: null };
    });
    let recovered = false;
    server.use(
      http.post(`/api/admin/channels/${TARGET.id}/purge`, () =>
        recovered
          ? HttpResponse.json(
              { id: TARGET.id, state: "deleting" },
              { status: 202 },
            )
          : HttpResponse.json(
              { code, message: "チャンネルを削除する権限がありません" },
              { status: 403 },
            ),
      ),
    );
    const { client, user, unmount } = renderInApp(<ArchivePage />, {
      path: "/archive",
      client: newClient(false),
    });
    const reason = "[UNIT_TEST]#498 削除の資格を失ったときの入力";
    try {
      await user.click(await screen.findByRole("button", { name: actionName }));
      const dialog = screen.getByRole("dialog", { name: title });
      await user.type(
        within(dialog).getByRole("textbox", { name: "理由" }),
        `[${reason}`,
      );
      await user.click(within(dialog).getByRole("button", { name: "削除" }));
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(reauth).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await user.click(within(reauth).getByRole("button", { name: "再認証" }));

      const alert = await screen.findByRole("alert");
      if (code === "REAUTH_REQUIRED") {
        expect(alert.textContent).toContain("再認証の有効期間が切れました");
        expect(screen.getByRole("dialog", { name: title })).toBeTruthy();
        expect(screen.getByDisplayValue(reason)).toBeTruthy();
        expect(calls).toHaveLength(1);
        return;
      }
      expect(alert.textContent).toContain(
        "チャンネルを削除する権限がありません",
      );
      expect(screen.queryByRole("dialog", { name: title })).toBeNull();
      expect(screen.queryByDisplayValue(reason)).toBeNull();
      expect(screen.queryByRole("button", { name: actionName })).toBeNull();
      expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
      await waitFor(() => expect(calls).toHaveLength(2));
      await act(async () => {
        refresh.release(
          HttpResponse.json(
            { code: "INTERNAL_ERROR", message: "一覧を取り直せません" },
            { status: 500 },
          ),
        );
      });
      const retry = await screen.findByRole("button", { name: "再読み込み" });
      expect(screen.queryByText(TARGET.name, { exact: true })).toBeNull();
      await user.click(retry);
      await user.click(await screen.findByRole("button", { name: actionName }));
      const reopened = screen.getByRole("dialog", { name: title });
      expect(
        within(reopened).getByRole<HTMLTextAreaElement>("textbox", {
          name: "理由",
        }).value,
      ).toBe("");
      await user.type(
        within(reopened).getByRole("textbox", { name: "理由" }),
        "利用者が確認した新しい理由",
      );
      recovered = true;
      await user.click(within(reopened).getByRole("button", { name: "削除" }));
      expect(
        (await screen.findByText(/削除を始めました/)).getAttribute("role"),
      ).toBe("status");
    } finally {
      refresh.release(new HttpResponse(null, { status: 500 }));
      unmount();
      client.clear();
    }
  },
);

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

it.each(["対象行が消える", "削除の資格だけを失う", "一覧で403になる"])(
  "#498 2-6 AC-7（レビュー5）: %s と確認と入力を捨て、再認証を中止する",
  async (lost) => {
    respondChannelAdminSession();
    const recorded = respondManageWrites({});
    let lostAccess = false;
    const otherPurgeable = { ...OTHER, canPurge: true };
    respondArchivedItems(() => {
      if (lostAccess && lost === "一覧で403になる")
        return HttpResponse.json(
          { code: "FORBIDDEN", message: "一覧の権限がありません" },
          { status: 403 },
        );
      return {
        items: !lostAccess
          ? [TARGET, otherPurgeable]
          : lost === "対象行が消える"
            ? [otherPurgeable]
            : [{ ...TARGET, canPurge: false }, otherPurgeable],
        nextCursor: null,
      };
    });
    const sent: unknown[] = [];
    server.use(
      http.post(
        `/api/admin/channels/${TARGET.id}/purge`,
        async ({ request }) => {
          sent.push(await request.json());
          return HttpResponse.json(
            { id: TARGET.id, state: "deleting" },
            { status: 202 },
          );
        },
      ),
    );
    const { client, user, unmount } = renderInApp(<ArchivePage />, {
      path: "/archive",
      client: newClient(false),
    });
    try {
      await user.click(await screen.findByRole("button", { name: actionName }));
      const dialog = screen.getByRole("dialog", { name: title });
      await user.type(
        within(dialog).getByRole("textbox", { name: "理由" }),
        "[UNIT_TEST]#498 入力中の理由",
      );
      await user.click(within(dialog).getByRole("button", { name: "削除" }));
      await screen.findByRole("dialog", { name: "再認証" });

      lostAccess = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: ["channels", "archived"] });
      });
      await waitFor(() => {
        expect(screen.queryByRole("dialog", { name: title })).toBeNull();
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      });
      expect(
        screen.queryByDisplayValue("[UNIT_TEST]#498 入力中の理由"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: actionName })).toBeNull();
      if (lost === "一覧で403になる")
        expect(screen.getByRole("alert").textContent).toContain(
          "一覧の権限がありません",
        );
      else expect(screen.getByText(OTHER.name)).toBeTruthy();
      expect(recorded.reauths).toBe(0);
      expect(sent).toEqual([]);

      lostAccess = false;
      await act(async () => {
        await client.refetchQueries({ queryKey: ["channels", "archived"] });
      });
      expect(
        await screen.findByRole("button", { name: actionName }),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: title })).toBeNull();
    } finally {
      unmount();
      client.clear();
    }
  },
);
