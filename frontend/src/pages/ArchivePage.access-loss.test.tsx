// #499（C-240 の 2・5）：S-38 で、閲覧や復元の資格を失った後に、旧い名前・理由・確認を出さないことを確かめる。
// データは架空。API は MSW（test/channel-admin-handlers.ts）。
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { notifyManager, QueryObserver } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { Link, Route, Routes } from "react-router";
import { expect, it, vi } from "vitest";
import { ChannelRestoreDialog } from "../features/channels/components/ChannelRestoreDialog";
import { SHELL_USER } from "../test/app-shell-harness";
import { TEST_PASSWORD } from "../test/auth-handlers";
import {
  adminChannel,
  archivedItem,
  deferred,
  respondAdminChannel,
  respondArchivedItems,
  respondChannelAdminSession,
  respondManageWrites,
} from "../test/channel-admin-handlers";
import { server } from "../test/server";
import { newClient, renderInApp } from "../test/thread-harness";
import { ArchivePage } from "./ArchivePage";

const LIST_KEY = ["channels", "archived", SHELL_USER.id];
const PRIVATE = archivedItem(1, {
  name: "[E2E_TEST] 非公開の部屋",
  reason: "[E2E_TEST] 非公開の理由",
});
const PUBLIC = archivedItem(2, {
  name: "[E2E_TEST] 公開の部屋",
  reason: "[E2E_TEST] 公開の部屋の理由",
  canOpen: true,
});
const NEXT = archivedItem(3, { name: "[E2E_TEST] 次のページの部屋" });
const internalError = () =>
  HttpResponse.json(
    { code: "INTERNAL_ERROR", message: "一覧を読み込めません" },
    { status: 500 },
  );
const restoreTitle = (name: string) => `チャンネル「${name}」を復元しますか`;

function renderArchive() {
  return renderInApp(<ArchivePage />, {
    path: "/archive",
    client: newClient(false),
  });
}

it.each([
  {
    change: "非公開の行が消える",
    refreshed: [PUBLIC],
    gone: [PRIVATE.name, PRIVATE.reason as string],
  },
  {
    change: "公開の行の理由だけが伏せられる",
    refreshed: [PRIVATE, { ...PUBLIC, reason: null, reasonVisible: false }],
    gone: [PUBLIC.reason as string],
  },
])(
  "#499 2-6 AC-6（C-240）: 追加のページの失敗の後の再読み込みは、先頭から今の資格で取り直す（$change）",
  async ({ refreshed, gone }) => {
    respondChannelAdminSession([]);
    const calls = respondArchivedItems((params, call) => {
      if (call === 1) return { items: [PRIVATE, PUBLIC], nextCursor: "next" };
      if (call === 2) return internalError();
      return params.get("cursor") === null
        ? { items: refreshed, nextCursor: null }
        : { items: [NEXT], nextCursor: null };
    });
    const { client, user, unmount } = renderArchive();
    try {
      await user.click(
        await screen.findByRole("button", { name: "さらに読み込む" }),
      );
      await user.click(
        await screen.findByRole("button", { name: "再読み込み" }),
      );
      await screen.findByText(PUBLIC.name);
      for (const text of gone) expect(screen.queryByText(text)).toBeNull();
      expect(screen.queryByText(NEXT.name)).toBeNull();
      expect(calls.map((params) => params.get("cursor"))).toEqual([
        null,
        "next",
        null,
      ]);
    } finally {
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 開き直した画面でも、再読み込みの後に取り直した行を表示する", async () => {
  respondChannelAdminSession([]);
  respondArchivedItems((_params, call) => {
    if (call === 3) return internalError();
    if (call === 4) return { items: [PUBLIC], nextCursor: null };
    return { items: [PRIVATE, PUBLIC], nextCursor: "next" };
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
    await screen.findByText(PRIVATE.name);
    await user.click(screen.getByRole("link", { name: "別の画面へ" }));
    await user.click(
      screen.getByRole("link", { name: "アーカイブを開き直す" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "さらに読み込む" }),
    );
    await user.click(await screen.findByRole("button", { name: "再読み込み" }));
    expect(await screen.findByText(PUBLIC.name)).toBeTruthy();
    expect(screen.queryByText("読み込み中です")).toBeNull();
    expect(screen.queryByText(PRIVATE.name)).toBeNull();
  } finally {
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 再読み込みは処理中の旧い取得を取り消し、旧いページを戻さない", async () => {
  respondChannelAdminSession([]);
  const stale = deferred();
  const calls = respondArchivedItems(async (_params, call) => {
    if (call === 1) return { items: [PRIVATE], nextCursor: "next" };
    if (call === 2) return internalError();
    if (call === 3) {
      await stale.promise;
      return { items: [PRIVATE], nextCursor: null };
    }
    return { items: [PUBLIC], nextCursor: null };
  });
  const { client, user, unmount } = renderArchive();
  try {
    await user.click(
      await screen.findByRole("button", { name: "さらに読み込む" }),
    );
    const retry = await screen.findByRole("button", { name: "再読み込み" });
    let background: Promise<void> = Promise.resolve();
    act(() => {
      background = client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await waitFor(() => expect(calls).toHaveLength(3));
    await user.click(retry);
    await screen.findByText(PUBLIC.name);
    await act(async () => {
      stale.release();
      await background;
    });
    expect(screen.queryByText(PRIVATE.name)).toBeNull();
    expect(screen.getByText(PUBLIC.name)).toBeTruthy();
  } finally {
    stale.release();
    unmount();
    client.clear();
  }
});

it.each([
  {
    lost: "公開の行が残って復元の資格だけを失う",
    refreshed: [{ ...PUBLIC, canRestore: false }],
  },
  { lost: "管理だけができる行ごと消える", refreshed: [] },
  {
    lost: "別の行は復元できるまま、対象の行だけ復元の資格を失う",
    refreshed: [PRIVATE, { ...PUBLIC, canRestore: false }],
  },
])(
  "#499 2-6 AC-6（C-240）: $lost と、開いた復元の確認を閉じて再認証を中止し、名前を含めずに知らせる",
  async ({ refreshed }) => {
    respondChannelAdminSession();
    const sent = respondManageWrites();
    let lostAccess = false;
    respondArchivedItems(() => ({
      items: lostAccess ? refreshed : [PUBLIC],
      nextCursor: null,
    }));
    const { client, user, unmount } = renderArchive();
    try {
      await user.click(await screen.findByRole("button", { name: "復元" }));
      const dialog = screen.getByRole("dialog", {
        name: restoreTitle(PUBLIC.name),
      });
      await user.click(within(dialog).getByRole("button", { name: "復元" }));
      await screen.findByRole("dialog", { name: "再認証" });

      lostAccess = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
      });
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: restoreTitle(PUBLIC.name) }),
        ).toBeNull();
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      });
      const notice = screen.getByRole("alert");
      expect(notice.textContent).toContain(
        "このチャンネルは復元できなくなりました",
      );
      expect(notice.textContent).not.toContain(PUBLIC.name);
      expect(sent.reauths).toBe(0);
      expect(sent.restores).toEqual([]);
    } finally {
      unmount();
      client.clear();
    }
  },
);

it.each([
  { status: 403, code: "FORBIDDEN" },
  { status: 404, code: "NOT_FOUND" },
])(
  "#499 2-6 AC-6（C-240）: 復元の $status では確認を閉じ、名前を含めずに知らせて先頭から取り直す",
  async ({ status, code }) => {
    respondChannelAdminSession();
    let denied = false;
    const sent = respondManageWrites({
      restore: () => {
        denied = true;
        return HttpResponse.json(
          { code, message: `${PUBLIC.name} は操作できません` },
          { status },
        );
      },
    });
    const calls = respondArchivedItems(() => ({
      items: denied ? [] : [PUBLIC],
      nextCursor: null,
    }));
    const { client, user, unmount } = renderArchive();
    try {
      await user.click(await screen.findByRole("button", { name: "復元" }));
      const dialog = screen.getByRole("dialog", {
        name: restoreTitle(PUBLIC.name),
      });
      await user.click(within(dialog).getByRole("button", { name: "復元" }));
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(reauth).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await user.click(within(reauth).getByRole("button", { name: "再認証" }));

      expect(
        await screen.findByText("アーカイブしたチャンネルはありません"),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      const notice = screen.getByRole("alert");
      expect(notice.textContent).toContain(
        "チャンネルを復元する権限がありません",
      );
      expect(screen.queryByText(new RegExp("公開の部屋"))).toBeNull();
      expect(sent.restores).toHaveLength(1);
      expect(calls).toHaveLength(2);
    } finally {
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 送った後に行が消えても、応答が出るまで確認を閉じず、Escape でも閉じない", async () => {
  respondChannelAdminSession();
  const held = deferred();
  let lostAccess = false;
  const sent = respondManageWrites({
    restore: async () => {
      await held.promise;
      return HttpResponse.json({
        id: PUBLIC.id,
        version: 5,
        restoredAt: "2026-11-17T00:00:00.000Z",
      });
    },
  });
  respondArchivedItems(() => ({
    items: lostAccess ? [] : [PUBLIC],
    nextCursor: null,
  }));
  const { client, user, unmount } = renderArchive();
  try {
    await user.click(await screen.findByRole("button", { name: "復元" }));
    const dialog = screen.getByRole("dialog", {
      name: restoreTitle(PUBLIC.name),
    });
    await user.click(within(dialog).getByRole("button", { name: "復元" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(reauth.textContent).toContain("チャンネルの復元");
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    await waitFor(() => expect(sent.restores).toHaveLength(1));

    lostAccess = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await screen.findByText("アーカイブしたチャンネルはありません");
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(
      screen.getByRole("dialog", { name: "チャンネルの復元" }),
    ).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(PUBLIC.name);
    expect(screen.queryByRole("alert")).toBeNull();

    held.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.queryByText("このチャンネルは復元できなくなりました"),
    ).toBeNull();
  } finally {
    held.release();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6: 送る前は Escape で確認を閉じ、何も送らない", async () => {
  respondChannelAdminSession();
  const sent = respondManageWrites();
  respondArchivedItems(() => ({ items: [PUBLIC], nextCursor: null }));
  const { client, user, unmount } = renderArchive();
  try {
    await user.click(await screen.findByRole("button", { name: "復元" }));
    const dialog = screen.getByRole("dialog", {
      name: restoreTitle(PUBLIC.name),
    });
    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent.restores).toEqual([]);
  } finally {
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6: 資格の確認を渡さない呼び出し（S-39）は閉じる指示を受けず、403 は確認の中に文を出す", async () => {
  respondChannelAdminSession();
  respondManageWrites({
    restore: () =>
      HttpResponse.json(
        { code: "FORBIDDEN", message: "[E2E_TEST] 復元できません" },
        { status: 403 },
      ),
  });
  respondArchivedItems(() => ({ items: [PUBLIC], nextCursor: null }));
  const onIneligible = vi.fn();
  const { client, user, unmount } = renderInApp(
    <ChannelRestoreDialog
      channelId={PUBLIC.id}
      channelName={PUBLIC.name}
      version={PUBLIC.version}
      onClose={() => {}}
      onIneligible={onIneligible}
    />,
    { path: "/archive", client: newClient(false) },
  );
  try {
    await user.click(screen.getByRole("button", { name: "復元" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onIneligible).not.toHaveBeenCalled();
  } finally {
    unmount();
    client.clear();
  }
});

it.each(["復元", "削除"])(
  "#499 2-6 AC-6（C-240）: %sの再認証を待つ間に一覧の取得が失敗したら、名前と入力を消して何も送らず、先頭の取り直しが成功するまで行を出さない",
  async (operation) => {
    respondChannelAdminSession();
    const sent = respondManageWrites();
    let purges = 0;
    server.use(
      http.post("/api/admin/channels/:channelId/purge", () => {
        purges += 1;
        return HttpResponse.json({ id: PRIVATE.id, state: "deleting" });
      }),
    );
    const row = { ...PRIVATE, canPurge: true };
    let failing = false;
    const retried = deferred();
    let held = false;
    respondArchivedItems(async () => {
      if (failing) return internalError();
      if (held) await retried.promise;
      return { items: [row], nextCursor: null };
    });
    const { client, user, unmount } = renderArchive();
    try {
      await user.click(
        await screen.findByRole("button", {
          name:
            operation === "復元" ? "復元" : `チャンネル「${row.name}」を削除`,
        }),
      );
      const dialog = screen.getByRole("dialog");
      if (operation === "削除")
        await user.type(
          within(dialog).getByRole("textbox", { name: "理由" }),
          "[E2E_TEST] 確認用の理由",
        );
      await user.click(within(dialog).getByRole("button", { name: operation }));
      await screen.findByRole("dialog", { name: "再認証" });

      failing = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
      });
      await waitFor(() => expect(screen.queryAllByRole("dialog")).toEqual([]));
      expect(document.body.innerHTML).not.toContain(row.name);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(
        screen.queryByText("このチャンネルは復元できなくなりました"),
      ).toBeNull();
      expect(sent.reauths).toBe(0);
      expect(sent.restores).toEqual([]);
      expect(purges).toBe(0);

      failing = false;
      held = true;
      await user.click(screen.getByRole("button", { name: "再読み込み" }));
      expect(await screen.findByText("読み込み中です")).toBeTruthy();
      expect(document.body.innerHTML).not.toContain(row.name);
      retried.release();
      expect(await screen.findByText(row.name)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      retried.release();
      unmount();
      client.clear();
    }
  },
);

const forbiddenList = () =>
  HttpResponse.json(
    { code: "FORBIDDEN", message: "一覧を見る権限がありません" },
    { status: 403 },
  );

async function confirmRestore(user: ReturnType<typeof renderInApp>["user"]) {
  await user.click(await screen.findByRole("button", { name: "復元" }));
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "復元" }),
  );
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
}

const restoreSucceeded = () =>
  HttpResponse.json({
    id: PRIVATE.id,
    version: 5,
    restoredAt: "2026-11-17T00:00:00.000Z",
  });
const restoreFailed = () =>
  HttpResponse.json(
    { code: "CONFLICT", message: `${PRIVATE.name} は変更されています` },
    { status: 409 },
  );

it.each([
  {
    loss: "一覧が403になる",
    lost: forbiddenList,
    response: restoreSucceeded,
    result: "チャンネルを復元しました",
  },
  {
    loss: "一覧が403になる",
    lost: forbiddenList,
    response: restoreFailed,
    result: "チャンネルを復元できませんでした",
  },
  {
    loss: "最新の一覧から行が消える",
    lost: () => ({ items: [], nextCursor: null }),
    response: restoreSucceeded,
    result: "チャンネルを復元しました",
  },
  {
    loss: "最新の一覧から行が消える",
    lost: () => ({ items: [], nextCursor: null }),
    response: restoreFailed,
    result: "チャンネルを復元できませんでした",
  },
])(
  "#499 2-6 AC-6（C-240）: 復元の送信中に$lossと、応答の前から名前を消し、「$result」を名前なしで知らせる",
  async ({ lost, response, result }) => {
    respondChannelAdminSession();
    const held = deferred();
    const sent = respondManageWrites({
      restore: async () => {
        await held.promise;
        return response();
      },
    });
    let lostAccess = false;
    respondArchivedItems(() =>
      lostAccess ? lost() : { items: [PRIVATE], nextCursor: null },
    );
    const { client, user, unmount } = renderArchive();
    try {
      await confirmRestore(user);
      await waitFor(() => expect(sent.restores).toHaveLength(1));
      lostAccess = true;
      await act(async () => {
        await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
      });
      await screen.findByRole("dialog", { name: "チャンネルの復元" });
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);

      held.release();
      expect(await screen.findByText(result)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    } finally {
      held.release();
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 送信中に一度消えた行が戻っても、確認と結果に旧い名前を戻さない", async () => {
  respondChannelAdminSession();
  const held = deferred();
  const sent = respondManageWrites({
    restore: async () => {
      await held.promise;
      return restoreSucceeded();
    },
  });
  let lostAccess = false;
  respondArchivedItems(() => ({
    items: lostAccess ? [] : [PRIVATE],
    nextCursor: null,
  }));
  const { client, user, unmount } = renderArchive();
  const refetch = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
  try {
    await confirmRestore(user);
    await waitFor(() => expect(sent.restores).toHaveLength(1));
    lostAccess = true;
    await refetch();
    await screen.findByRole("dialog", { name: "チャンネルの復元" });
    lostAccess = false;
    await refetch();
    await screen.findByText(PRIVATE.name);
    const dialog = screen.getByRole("dialog", { name: "チャンネルの復元" });
    expect(dialog.outerHTML).not.toContain(PRIVATE.name);

    held.release();
    const notice = await screen.findByText("チャンネルを復元しました");
    expect(notice.textContent).not.toContain(PRIVATE.name);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    held.release();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 復元の応答の後の一覧の取り直しが403なら、結果に名前を含めない", async () => {
  respondChannelAdminSession();
  let restored = false;
  respondManageWrites({
    restore: () => {
      restored = true;
      return restoreSucceeded();
    },
  });
  respondArchivedItems(() =>
    restored ? forbiddenList() : { items: [PRIVATE], nextCursor: null },
  );
  const { client, user, unmount } = renderArchive();
  try {
    await confirmRestore(user);
    expect(await screen.findByText("チャンネルを復元しました")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
  } finally {
    unmount();
    client.clear();
  }
});

/** 復元を受け付けた後、取り直すクエリの 1 つを保留する（一覧だけが先に更新される） */
function holdOtherQuery(client: ReturnType<typeof newClient>) {
  const held = deferred<null>();
  const unsubscribe = new QueryObserver(client, {
    queryKey: ["channels", "testuser_499b_slow"],
    queryFn: () => held.promise,
  }).subscribe(() => {});
  return {
    release: () => held.release(null),
    stop: () => {
      held.release(null);
      unsubscribe();
    },
  };
}

/** 復元が 200 になると、アーカイブの一覧から PRIVATE の行が消える */
function respondAcceptedRestore() {
  respondChannelAdminSession();
  let restored = false;
  respondManageWrites({
    restore: () => {
      restored = true;
      return restoreSucceeded();
    },
  });
  respondArchivedItems(() => ({
    items: restored ? [] : [PRIVATE],
    nextCursor: null,
  }));
}

const channelGone = (status: number) =>
  HttpResponse.json(
    { code: status === 404 ? "NOT_FOUND" : "FORBIDDEN", message: "x" },
    { status },
  );

it.each([403, 404])(
  "#499 2-6 AC-6（C-240）: 復元の受け付けの後に資格を失ったら（詳細が %s）、待っている確認と後から出る完了の通知に名前を出さない",
  async (status) => {
    respondAcceptedRestore();
    const confirmations = respondAdminChannel(() => channelGone(status));
    const { client, user, unmount } = renderArchive();
    const other = holdOtherQuery(client);
    try {
      await confirmRestore(user);
      await screen.findByText("アーカイブしたチャンネルはありません");
      await screen.findByRole("dialog", { name: "チャンネルの復元" });
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);

      await act(async () => {
        other.release();
      });
      expect(await screen.findByText("チャンネルを復元しました")).toBeTruthy();
      await waitFor(() => expect(confirmations).toEqual([PRIVATE.id]));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    } finally {
      other.stop();
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 資格が変わらない復元の成功は、確かめるまで名前を出さず、確かめた後に名前つきの完了の文を出す", async () => {
  respondAcceptedRestore();
  const confirmation = deferred();
  respondAdminChannel(async () => {
    await confirmation.promise;
    return adminChannel(1, { name: PRIVATE.name, visibility: "private" });
  });
  const { client, user, unmount } = renderArchive();
  try {
    await confirmRestore(user);
    expect(await screen.findByText("チャンネルを復元しました")).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    confirmation.release();
    expect(
      await screen.findByText(`チャンネル「${PRIVATE.name}」を復元しました`),
    ).toBeTruthy();
  } finally {
    confirmation.release();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 受け付けの後の一覧の失敗は取得の時点で記録し、後で詳細が読めても名前を出さない", async () => {
  respondChannelAdminSession();
  let listFails = false;
  respondManageWrites({
    restore: () => {
      listFails = true;
      return restoreSucceeded();
    },
  });
  let failures = 0;
  respondArchivedItems(() => {
    if (!listFails) return { items: [PRIVATE], nextCursor: null };
    failures += 1;
    return internalError();
  });
  const confirmations = respondAdminChannel(() =>
    adminChannel(1, { name: PRIVATE.name, visibility: "private" }),
  );
  const { client, user, unmount } = renderArchive();
  const other = holdOtherQuery(client);
  try {
    await confirmRestore(user);
    await screen.findByRole("dialog", { name: "チャンネルの復元" });
    // 失敗の後、完了の前に一覧が読めるようになる
    listFails = false;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    expect(failures).toBe(1);
    await act(async () => {
      other.release();
    });
    expect(await screen.findByText("チャンネルを復元しました")).toBeTruthy();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(confirmations).toEqual([]);
    expect(
      screen.queryByText(`チャンネル「${PRIVATE.name}」を復元しました`),
    ).toBeNull();
  } finally {
    other.stop();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 行の消失が画面に届く前に受け付けられても、受け付けの時点のキャッシュで記録して名前を出さない", async () => {
  respondChannelAdminSession();
  const onRestored = vi.fn();
  respondManageWrites({ restore: () => restoreSucceeded() });
  const { client, user, unmount } = renderInApp(
    <ChannelRestoreDialog
      channelId={PRIVATE.id}
      channelName={PRIVATE.name}
      version={PRIVATE.version}
      onClose={() => {}}
      onRestored={onRestored}
      watchLoss={() => ({ failed: () => false, rowLost: () => true })}
    />,
    { path: "/archive", client: newClient(false) },
  );
  try {
    await user.click(screen.getByRole("button", { name: "復元" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    await waitFor(() => expect(onRestored).toHaveBeenCalledWith(true));
  } finally {
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 復元が409になった後で行が消えたら、確認を閉じる", async () => {
  respondChannelAdminSession();
  respondManageWrites({ restore: () => restoreFailed() });
  let lostAccess = false;
  respondArchivedItems(() => ({
    items: lostAccess ? [] : [PRIVATE],
    nextCursor: null,
  }));
  const { client, user, unmount } = renderArchive();
  try {
    await confirmRestore(user);
    await within(screen.getByRole("dialog")).findByRole("alert");
    lostAccess = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      screen.getByText("このチャンネルは復元できなくなりました"),
    ).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
  } finally {
    unmount();
    client.clear();
  }
});

/** 非公開の行の削除を送り、応答を保留する */
function holdPurge(response: () => Response) {
  respondChannelAdminSession();
  respondManageWrites();
  const held = deferred();
  const state = { posts: 0, listFails: false };
  server.use(
    http.post("/api/admin/channels/:channelId/purge", async () => {
      state.posts += 1;
      await held.promise;
      return response();
    }),
  );
  respondArchivedItems(() =>
    state.listFails
      ? internalError()
      : { items: [{ ...PRIVATE, canPurge: true }], nextCursor: null },
  );
  return { held, state };
}

async function sendPurge(user: ReturnType<typeof renderInApp>["user"]) {
  await user.click(
    await screen.findByRole("button", {
      name: `チャンネル「${PRIVATE.name}」を削除`,
    }),
  );
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByRole("textbox", { name: "理由" }),
    "[E2E_TEST] 確認用の理由",
  );
  await user.click(within(dialog).getByRole("button", { name: "削除" }));
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
}

const purgeAccepted = () =>
  HttpResponse.json({ id: PRIVATE.id, state: "deleting" }, { status: 202 });
const purgeDenied = () =>
  HttpResponse.json(
    { code: "FORBIDDEN", message: `${PRIVATE.name} は削除できません` },
    { status: 403 },
  );
const purgeBroken = () =>
  HttpResponse.json(
    { code: "INTERNAL_ERROR", message: `${PRIVATE.name} の削除に失敗` },
    { status: 500 },
  );
const STARTED = "チャンネルの削除を始めました。終わったら通知でお知らせします";

it.each([
  { response: purgeAccepted, result: STARTED },
  {
    response: purgeDenied,
    result: "チャンネルを削除する権限がありません",
  },
  { response: purgeBroken, result: "チャンネルを削除できませんでした" },
])(
  "#499 2-6 AC-6（C-240）: 削除を送った後に一覧が一時的に失敗しても、POSTは1回のままで結果を待ち、「$result」を名前なしで知らせる",
  async ({ response, result }) => {
    const { held, state } = holdPurge(response);
    const { client, user, unmount } = renderArchive();
    const refetch = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
      });
    try {
      await sendPurge(user);
      await waitFor(() => expect(state.posts).toBe(1));
      state.listFails = true;
      await refetch();
      const waiting = await screen.findByRole("dialog", {
        name: "チャンネルの削除",
      });
      expect(waiting.outerHTML).not.toContain(PRIVATE.name);
      expect(screen.queryByRole("textbox")).toBeNull();

      state.listFails = false;
      await refetch();
      await screen.findByText(PRIVATE.name);
      // 行が戻っても、確認は名前なしのまま。同じ対象の確認も開き直さない
      await user.click(
        screen.getByRole("button", {
          name: `チャンネル「${PRIVATE.name}」を削除`,
        }),
      );
      expect(screen.getAllByRole("dialog")).toEqual([waiting]);
      expect(waiting.outerHTML).not.toContain(PRIVATE.name);

      await act(async () => {
        held.release();
      });
      const notice = await screen.findByText(result);
      expect(notice.textContent).not.toContain(PRIVATE.name);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(state.posts).toBe(1);
    } finally {
      held.release();
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 一覧が失敗したままで202を受けても、旧い行を戻さない", async () => {
  const { held, state } = holdPurge(purgeAccepted);
  const { client, user, unmount } = renderArchive();
  try {
    await sendPurge(user);
    await waitFor(() => expect(state.posts).toBe(1));
    state.listFails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await act(async () => {
      held.release();
    });
    expect(await screen.findByText(STARTED)).toBeTruthy();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeTruthy();
  } finally {
    held.release();
    unmount();
    client.clear();
  }
});

/** 画面への購読の通知だけを止める。キャッシュは進む。resume で溜めた通知を届ける */
function holdNotifications() {
  const queued: (() => void)[] = [];
  notifyManager.setScheduler((notify) => queued.push(notify));
  return {
    resume: () => {
      notifyManager.setScheduler((notify) => setTimeout(notify, 0));
      for (const notify of queued.splice(0)) notify();
    },
  };
}

it("#499 2-6 AC-6（C-240）: 一覧の失敗が画面に届く前に削除が500になっても、名前なしの失敗を知らせる", async () => {
  respondChannelAdminSession();
  respondManageWrites();
  const held = deferred();
  let purges = 0;
  server.use(
    http.post(`/api/admin/channels/${PRIVATE.id}/purge`, async () => {
      purges += 1;
      await held.promise;
      return internalError();
    }),
  );
  let listFails = false;
  respondArchivedItems(() =>
    listFails
      ? internalError()
      : { items: [{ ...PRIVATE, canPurge: true }], nextCursor: null },
  );
  const { client, user, unmount } = renderArchive();
  let notifications: ReturnType<typeof holdNotifications> | undefined;
  try {
    await user.click(
      await screen.findByRole("button", {
        name: `チャンネル「${PRIVATE.name}」を削除`,
      }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "理由" }),
      "[E2E_TEST] 理由",
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "削除" }),
    );
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    await waitFor(() => expect(purges).toBe(1));

    notifications = holdNotifications();
    listFails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    expect(client.getQueryState(LIST_KEY)?.status).toBe("error");
    held.release();
    // 通知を届ける前に、POST の失敗の処理を終える
    await screen.findAllByRole("alert");
    await act(async () => {
      notifications?.resume();
    });

    expect(
      await screen.findByText("チャンネルを削除できませんでした"),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    expect(purges).toBe(1);
  } finally {
    notifications?.resume();
    held.release();
    unmount();
    client.clear();
  }
});

const restoredNamed = `チャンネル「${PRIVATE.name}」を復元しました`;
const confirmedChannel = () =>
  adminChannel(1, { name: PRIVATE.name, visibility: "private" });

it.each([403, 404])(
  "#499 2-6 AC-6（C-240）: 名前つきの完了の文は、資格の再確認の間も、%s が確定した後も名前を出さない",
  async (status) => {
    respondAcceptedRestore();
    const held = deferred();
    let checks = 0;
    respondAdminChannel(async () => {
      if (++checks === 1) return confirmedChannel();
      await held.promise;
      return channelGone(status);
    });
    const { client, user, unmount } = renderArchive();
    try {
      await confirmRestore(user);
      await screen.findByText(restoredNamed);
      act(() => {
        void client.invalidateQueries({
          queryKey: ["channels", "confirmation"],
        });
      });
      await waitFor(() => expect(checks).toBe(2));
      expect(await screen.findByText("チャンネルを復元しました")).toBeTruthy();
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);

      held.release();
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.getByText("チャンネルを復元しました")).toBeTruthy();
      expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    } finally {
      held.release();
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 一覧が失敗した後は、回復しても新しい確かめが成功するまで完了の文に名前を戻さない", async () => {
  respondChannelAdminSession();
  respondManageWrites({ restore: () => restoreSucceeded() });
  let listFails = false;
  respondArchivedItems(() =>
    listFails ? internalError() : { items: [PRIVATE], nextCursor: null },
  );
  const held = deferred();
  let checks = 0;
  respondAdminChannel(async () => {
    if (++checks > 1) await held.promise;
    return confirmedChannel();
  });
  const { client, user, unmount } = renderArchive();
  try {
    await confirmRestore(user);
    await screen.findByText(restoredNamed);
    listFails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await screen.findByRole("button", { name: "再読み込み" });
    expect(screen.queryByText(restoredNamed)).toBeNull();

    listFails = false;
    await user.click(screen.getByRole("button", { name: "再読み込み" }));
    await screen.findByRole("table");
    await waitFor(() => expect(checks).toBe(2));
    expect(screen.getByText("チャンネルを復元しました")).toBeTruthy();
    expect(screen.queryByText(restoredNamed)).toBeNull();

    held.release();
    expect(await screen.findByText(restoredNamed)).toBeTruthy();
  } finally {
    held.release();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 一覧の失敗が画面に届く前に復元が500になっても、名前なしの失敗を知らせる", async () => {
  respondChannelAdminSession();
  const held = deferred();
  const sent = respondManageWrites({
    restore: async () => {
      await held.promise;
      return internalError();
    },
  });
  let listFails = false;
  respondArchivedItems(() =>
    listFails ? internalError() : { items: [PRIVATE], nextCursor: null },
  );
  const { client, user, unmount } = renderArchive();
  let notifications: ReturnType<typeof holdNotifications> | undefined;
  try {
    await confirmRestore(user);
    await waitFor(() => expect(sent.restores).toHaveLength(1));

    notifications = holdNotifications();
    listFails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    expect(client.getQueryState(LIST_KEY)?.status).toBe("error");
    held.release();
    // 通知を届ける前に、POST の失敗の処理を終える
    await screen.findAllByRole("alert");
    await act(async () => {
      notifications?.resume();
    });

    expect(
      await screen.findByText("チャンネルを復元できませんでした"),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.innerHTML).not.toContain(PRIVATE.name);
    expect(sent.restores).toHaveLength(1);
  } finally {
    notifications?.resume();
    held.release();
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 復元の再認証をやめたときは、行が消えていても復元の失敗として知らせない", async () => {
  respondChannelAdminSession();
  const sent = respondManageWrites();
  const onFailed = vi.fn();
  const { client, user, unmount } = renderInApp(
    <ChannelRestoreDialog
      channelId={PRIVATE.id}
      channelName={PRIVATE.name}
      version={PRIVATE.version}
      onClose={() => {}}
      onFailed={onFailed}
      watchLoss={() => ({ failed: () => false, rowLost: () => true })}
    />,
    { path: "/archive", client: newClient(false) },
  );
  try {
    await user.click(screen.getByRole("button", { name: "復元" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.click(
      within(reauth).getByRole("button", { name: "キャンセル" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(onFailed).not.toHaveBeenCalled();
    expect(sent.restores).toHaveLength(0);
  } finally {
    unmount();
    client.clear();
  }
});

it.each([403, 404])(
  "#499 2-6 AC-6（C-240）: 一覧の失敗と回復が画面に届く前にまとまっても、前の名前を使わず確かめ直し、%s の後も名前を出さない",
  async (status) => {
    respondChannelAdminSession();
    respondManageWrites({ restore: () => restoreSucceeded() });
    let listFails = false;
    respondArchivedItems(() =>
      listFails ? internalError() : { items: [PRIVATE], nextCursor: null },
    );
    const held = deferred();
    let checks = 0;
    respondAdminChannel(async () => {
      if (++checks === 1) return confirmedChannel();
      await held.promise;
      return channelGone(status);
    });
    const { client, user, unmount } = renderArchive();
    const refetchList = () =>
      act(async () => {
        await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
      });
    let notifications: ReturnType<typeof holdNotifications> | undefined;
    try {
      await confirmRestore(user);
      await screen.findByText(restoredNamed);
      await waitFor(() => expect(client.isFetching()).toBe(0));

      notifications = holdNotifications();
      listFails = true;
      await refetchList();
      expect(client.getQueryState(LIST_KEY)?.status).toBe("error");
      listFails = false;
      await refetchList();
      expect(client.getQueryState(LIST_KEY)?.status).toBe("success");
      await act(async () => {
        notifications?.resume();
      });

      expect(screen.queryByText(restoredNamed)).toBeNull();
      await waitFor(() => expect(checks).toBe(2));
      expect(screen.getByText("チャンネルを復元しました")).toBeTruthy();
      held.release();
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.getByText("チャンネルを復元しました")).toBeTruthy();
      expect(screen.queryByText(restoredNamed)).toBeNull();
    } finally {
      notifications?.resume();
      held.release();
      unmount();
      client.clear();
    }
  },
);

it("#499 2-6 AC-6（C-240）: 削除の完了の文に名前を出した後に一覧が失敗したら、回復しても名前を出さない", async () => {
  respondChannelAdminSession();
  respondManageWrites();
  server.use(
    http.post(`/api/admin/channels/${PRIVATE.id}/purge`, () =>
      HttpResponse.json({ id: PRIVATE.id, state: "deleting" }, { status: 202 }),
    ),
  );
  let listFails = false;
  respondArchivedItems(() =>
    listFails
      ? internalError()
      : { items: [{ ...PRIVATE, canPurge: true }], nextCursor: null },
  );
  const { client, user, unmount } = renderArchive();
  const named = `チャンネル「${PRIVATE.name}」の削除を始めました。終わったら通知でお知らせします`;
  try {
    await user.click(
      await screen.findByRole("button", {
        name: `チャンネル「${PRIVATE.name}」を削除`,
      }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "理由" }),
      "[E2E_TEST] 理由",
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "削除" }),
    );
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
    await user.click(within(reauth).getByRole("button", { name: "再認証" }));
    await screen.findByText(named);

    listFails = true;
    await act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
    await screen.findByRole("button", { name: "再読み込み" });
    expect(screen.queryByText(named)).toBeNull();
    expect(screen.getByText(STARTED)).toBeTruthy();
  } finally {
    unmount();
    client.clear();
  }
});

it("#499 2-6 AC-6（C-240）: 失敗の前に始めた確かめが遅れて成功しても、名前を出さない", async () => {
  respondChannelAdminSession();
  respondManageWrites({ restore: () => restoreSucceeded() });
  let listFails = false;
  respondArchivedItems(() =>
    listFails ? internalError() : { items: [PRIVATE], nextCursor: null },
  );
  const first = deferred();
  const second = deferred();
  let checks = 0;
  respondAdminChannel(async () => {
    await (++checks === 1 ? first : second).promise;
    return confirmedChannel();
  });
  const { client, user, unmount } = renderArchive();
  const refetchList = () =>
    act(async () => {
      await client.refetchQueries({ queryKey: LIST_KEY, exact: true });
    });
  try {
    await confirmRestore(user);
    await screen.findByText("チャンネルを復元しました");
    await waitFor(() => expect(checks).toBe(1));
    listFails = true;
    await refetchList();
    listFails = false;
    await refetchList();
    await waitFor(() => expect(checks).toBe(2));

    await act(async () => {
      first.release();
    });
    expect(screen.queryByText(restoredNamed)).toBeNull();
    second.release();
    expect(await screen.findByText(restoredNamed)).toBeTruthy();
  } finally {
    first.release();
    second.release();
    unmount();
    client.clear();
  }
});
