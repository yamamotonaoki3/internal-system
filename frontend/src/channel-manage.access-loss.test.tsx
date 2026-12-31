// #506 AC-1・AC-2（F-5〜F-8・F-29・F-30。C-240 の 5、C-220）：S-39（チャンネル管理）の資格喪失を、App を通して確かめる。
// 画面全体（権限 ID が無い・一覧や1件の取得が 403）はホームへ、対象だけ管理できない（1件の取得が 404）はその対象だけ閉じる、
// 資格も対象も残る拒否は今のまま（文を出して入力を保つ）。データは架空。
import {
  MutationObserver,
  notifyManager,
  onlineManager,
} from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "./features/auth";
import { channelKeys } from "./features/channels/api/query-keys";
import { archiveChannelMutationKey } from "./features/channels/hooks/useManageChannel";
import { setUnauthenticatedHandler } from "./services/api-client";
import {
  SHELL_USER,
  findHome,
  installDomStubs,
  renderApp,
  type DomStubs,
} from "./test/app-shell-harness";
import { TEST_PASSWORD } from "./test/auth-handlers";
import {
  CHANNEL_EDIT_PERMISSION,
  adminChannel,
  adminChannelId,
  adminChannelName,
  archivedAdminChannel,
  deferred,
  respondAdminChannel,
  respondAdminChannels,
  respondManageWrites,
} from "./test/channel-admin-handlers";
import { server } from "./test/server";

// DOM の変化の監視（TanStack の MutationObserver と同じ名前のため、別名で使う）
const MutationRecords = window.MutationObserver;
const LOST = "チャンネルを管理する権限がなくなったため、ホームに移りました。";
const GONE = "このチャンネルを管理できなくなったため、閉じました";
const NAME = adminChannelName(1);
const REASON = "[UNIT_TEST_506]アーカイブの理由";

let stubs: DomStubs;
const unauthenticated = vi.fn();
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  setUnauthenticatedHandler(unauthenticated);
});
afterEach(() => {
  stubs.restore();
  setUnauthenticatedHandler(() => undefined);
  unauthenticated.mockReset();
});

type Client = ReturnType<typeof renderApp>["client"];
type User = ReturnType<typeof renderApp>["user"];

function world(options: { recent?: boolean } = {}) {
  const state = { permissions: [CHANNEL_EDIT_PERMISSION], sessions: 0 };
  server.use(
    http.get("/api/auth/session", () => {
      state.sessions += 1;
      return HttpResponse.json({
        user: SHELL_USER,
        permissions: state.permissions,
        mustChangePassword: false,
        reauthenticatedAt:
          options.recent === false ? null : new Date().toISOString(),
      });
    }),
  );
  return state;
}

const page = (items: ReturnType<typeof adminChannel>[]) => ({
  items,
  nextCursor: null,
});
const forbidden = () =>
  HttpResponse.json(
    { code: "FORBIDDEN", message: "この操作を行う権限がありません" },
    { status: 403 },
  );
const notFound = () =>
  HttpResponse.json(
    { code: "NOT_FOUND", message: "チャンネルが見つかりません" },
    { status: 404 },
  );

const rowOf = (name = NAME) =>
  screen.queryAllByRole("row").find((row) => row.textContent?.includes(name));

async function openAction(user: User, action: string, name = NAME) {
  await waitFor(() => expect(rowOf(name)).toBeDefined());
  await user.click(screen.getByRole("button", { name: `${name}の操作` }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

async function openArchive(user: User) {
  await openAction(user, "アーカイブ");
  const dialog = await screen.findByRole("dialog", {
    name: `チャンネル「${NAME}」をアーカイブしますか`,
  });
  const reason = within(dialog).getByLabelText(/理由/);
  await user.type(reason, "[[UNIT_TEST_506]アーカイブの理由");
  return { dialog, reason: reason as HTMLTextAreaElement };
}

const archiveButton = (dialog: HTMLElement) =>
  within(dialog).findByRole("button", { name: "アーカイブ" });

async function openEdit(user: User) {
  await openAction(user, "名前・説明を編集");
  const dialog = await screen.findByRole("dialog", {
    name: "チャンネルの編集",
  });
  const description = within(dialog).getByLabelText("説明");
  await user.clear(description);
  await user.type(description, "[[UNIT_TEST_506]直した説明");
  return { dialog, description: description as HTMLTextAreaElement };
}

const itemFor = (action: string) =>
  action === "復元" ? archivedAdminChannel(1) : adminChannel(1);

/** その操作のダイアログを開いて、送るところまで */
async function submitAction(user: User, action: string) {
  if (action === "アーカイブ") {
    const { dialog } = await openArchive(user);
    await user.click(await archiveButton(dialog));
    return dialog;
  }
  if (action === "復元") {
    await openAction(user, "復元");
    const dialog = await screen.findByRole("dialog", {
      name: /を復元しますか/,
    });
    await user.click(within(dialog).getByRole("button", { name: "復元" }));
    return dialog;
  }
  const { dialog } = await openEdit(user);
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  return dialog;
}

const adminQueries = (client: Client) =>
  client.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "channels" &&
      (queryKey[1] === "admin" || queryKey[1] === "admin-check"),
  });

async function expectHomeWithNotice(client: Client) {
  const main = await findHome();
  expect((await within(main).findByText(LOST)).textContent).toContain(LOST);
  expect(screen.getByTestId("path").textContent).toBe("/");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(adminQueries(client)).toHaveLength(0));
  expect(document.body.textContent).not.toContain(NAME);
}

const refetchList = (client: Client) =>
  act(() => client.refetchQueries({ queryKey: ["channels", "admin"] }));
const refetchSession = (client: Client) =>
  act(() => client.refetchQueries({ queryKey: authKeys.session }));

describe("#506 AC-1 S-39 の画面全体の喪失", () => {
  it("#506 AC-1・AC-2: 一覧の取り直しが403なら、入力中のダイアログを消してホームへ移る", async () => {
    world();
    respondAdminChannels((_params, call) =>
      call === 1 ? page([adminChannel(1)]) : forbidden(),
    );
    const { user, client } = renderApp("/channel-management");
    await openArchive(user);
    await refetchList(client);
    await expectHomeWithNotice(client);
  });

  it("#506 AC-1・AC-2: セッションから権限が消えたら、再認証の待ちを中止してアーカイブを送らない", async () => {
    const session = world({ recent: false });
    respondAdminChannels(() => page([adminChannel(1)]));
    const sent = respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    const { dialog } = await openArchive(user);
    await user.click(await archiveButton(dialog));
    await screen.findByRole("dialog", { name: "再認証" });
    session.permissions = [];
    await refetchSession(client);
    await expectHomeWithNotice(client);
    expect(sent.archives).toHaveLength(0);
  });

  it.each(["アーカイブ", "復元"])(
    "#506 AC-2: 再認証の応答を待つ間に喪失したら、後から届いても%sを送らない",
    async (action) => {
      const session = world({ recent: false });
      const restoring = action === "復元";
      respondAdminChannels(() =>
        page([restoring ? archivedAdminChannel(1) : adminChannel(1)]),
      );
      const sent = respondManageWrites();
      const gate = deferred();
      let reauthCalls = 0;
      server.use(
        http.post("/api/auth/reauthenticate", async () => {
          reauthCalls += 1;
          await gate.promise;
          return HttpResponse.json({
            reauthenticatedAt: new Date().toISOString(),
          });
        }),
      );
      const { user, client } = renderApp("/channel-management");
      await openAction(user, action);
      const dialog = await screen.findByRole("dialog", {
        name: restoring ? /を復元しますか/ : /をアーカイブしますか/,
      });
      // 人数を待つアーカイブだけを待ち、復元は待たない（#501 コードレビュー1回目の軽微4：復元のボタンの出現の遅れを見逃さない）
      await user.click(
        restoring
          ? within(dialog).getByRole("button", { name: action })
          : await within(dialog).findByRole("button", { name: action }),
      );
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(reauth).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await user.click(within(reauth).getByRole("button", { name: "再認証" }));
      await waitFor(() => expect(reauthCalls).toBe(1));
      session.permissions = [];
      await refetchSession(client);
      await act(async () => {
        gate.release();
        await Promise.resolve();
      });
      await expectHomeWithNotice(client);
      expect(sent.archives).toHaveLength(0);
      expect(sent.restores).toHaveLength(0);
    },
  );

  it.each(["アーカイブ", "編集", "復元"])(
    "#506 AC-1: %sの403で権限IDが無ければ、ホームへ移る",
    async (action) => {
      const session = world();
      respondAdminChannels(() => page([itemFor(action)]));
      const lose = () => {
        session.permissions = [];
        return forbidden();
      };
      respondManageWrites({ archive: lose, patch: lose, restore: lose });
      const { user, client } = renderApp("/channel-management");
      await submitAction(user, action);
      await expectHomeWithNotice(client);
    },
  );

  it("#506 AC-1: アーカイブの403で、1件の取得も403ならホームへ移る", async () => {
    world();
    respondAdminChannels(() => page([adminChannel(1)]));
    respondAdminChannel(forbidden);
    respondManageWrites({ archive: forbidden });
    const { user, client } = renderApp("/channel-management");
    const { dialog } = await openArchive(user);
    await user.click(await archiveButton(dialog));
    await expectHomeWithNotice(client);
  });
});

describe("#506 AC-3 S-39 の資格も対象も残る拒否（C-220）", () => {
  it.each(["アーカイブ", "編集"])(
    "#506 AC-3: %sの403でも権限と対象が残れば、ダイアログに文を出して入力を保つ",
    async (action) => {
      const session = world();
      respondAdminChannels(() => page([adminChannel(1)]));
      const checks = respondAdminChannel(() => adminChannel(1));
      respondManageWrites({ archive: forbidden, patch: forbidden });
      const { user } = renderApp("/channel-management");
      const before = () => session.sessions;
      if (action === "アーカイブ") {
        const { dialog, reason } = await openArchive(user);
        const count = before();
        await user.click(await archiveButton(dialog));
        expect(
          (await within(dialog).findByRole("alert")).textContent,
        ).toContain("この操作を行う権限がありません");
        await waitFor(() => expect(checks).toEqual([adminChannelId(1)]));
        expect(reason.value).toBe(REASON);
        expect(session.sessions).toBe(count + 1);
      } else {
        const { dialog, description } = await openEdit(user);
        await user.click(within(dialog).getByRole("button", { name: "保存" }));
        expect(
          (await within(dialog).findByRole("alert")).textContent,
        ).toContain("この操作を行う権限がありません");
        await waitFor(() => expect(checks).toEqual([adminChannelId(1)]));
        expect(description.value).toBe("[UNIT_TEST_506]直した説明");
      }
      expect(screen.getByTestId("path").textContent).toBe(
        "/channel-management",
      );
    },
  );
});

describe("#506 AC-1 S-39 の対象の喪失", () => {
  it.each(["アーカイブ", "編集", "復元"])(
    "#506 AC-1: %sの403で1件の取得が404なら、その対象だけ閉じて画面に残る",
    async (action) => {
      world();
      const calls = respondAdminChannels((_params, call) =>
        call === 1 ? page([itemFor(action)]) : page([adminChannel(2)]),
      );
      respondAdminChannel(notFound);
      respondManageWrites({
        archive: forbidden,
        patch: forbidden,
        restore: forbidden,
      });
      const { user } = renderApp("/channel-management");
      await submitAction(user, action);
      expect(await screen.findByText(GONE)).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(calls.length).toBeGreaterThan(1));
      expect(screen.getByTestId("path").textContent).toBe(
        "/channel-management",
      );
      expect(screen.queryByDisplayValue(/UNIT_TEST_506/)).toBeNull();
    },
  );

  it("#506 AC-1・AC-2: 開いているダイアログの対象の行が取り直しで無くなり、1件の取得が404なら、理由の入力ごと閉じる", async () => {
    world();
    respondAdminChannels((_params, call) =>
      call === 1 ? page([adminChannel(1)]) : page([]),
    );
    const checks = respondAdminChannel(notFound);
    const { user, client } = renderApp("/channel-management");
    await openArchive(user);
    await refetchList(client);
    expect(await screen.findByText(GONE)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue(REASON)).toBeNull();
    expect(document.body.textContent).not.toContain(NAME);
    expect(checks).toEqual([adminChannelId(1)]);
  });

  it("#506 AC-3: 行が無いだけで1件の取得が200なら、ダイアログと入力を保つ（確かめは1回）", async () => {
    world();
    respondAdminChannels((_params, call) =>
      call === 1 ? page([adminChannel(1)]) : page([]),
    );
    const checks = respondAdminChannel(() => adminChannel(1));
    const { user, client } = renderApp("/channel-management");
    const { reason } = await openArchive(user);
    await refetchList(client);
    await waitFor(() => expect(checks).toEqual([adminChannelId(1)]));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(reason.value).toBe(REASON);
    expect(screen.queryByText(GONE)).toBeNull();
  });
});

/** 復元の確認は、資格も対象も残る拒否なら確認の中に文を出して、もう一度押せる */
describe("#506 AC-3 S-39 の復元の拒否（資格も対象も残る）", () => {
  it("#506 AC-3: 確認に文が出て、もう一度押せる", async () => {
    world();
    respondAdminChannels(() => page([archivedAdminChannel(1)]));
    const checks = respondAdminChannel(() => archivedAdminChannel(1));
    const sent = respondManageWrites({ restore: forbidden });
    const { user } = renderApp("/channel-management");
    const dialog = await submitAction(user, "復元");
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この操作を行う権限がありません",
    );
    await waitFor(() => expect(checks).toEqual([adminChannelId(1)]));
    await user.click(within(dialog).getByRole("button", { name: "復元" }));
    await waitFor(() => expect(sent.restores).toHaveLength(2));
  });
});

/** 一覧の応答を、途中から保留する（古い行が残ったまま確かめるため） */
function heldList(first: ReturnType<typeof adminChannel>[]) {
  const gate = deferred();
  const calls = respondAdminChannels(async (_params, call) => {
    if (call > 1) await gate.promise;
    return page(call > 1 ? [] : first);
  });
  return { calls, gate };
}

const conflict = () =>
  HttpResponse.json(
    { code: "CONFLICT", message: "ほかの操作が先に確定しました" },
    { status: 409 },
  );

function expectTargetGone() {
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByDisplayValue(/UNIT_TEST_506/)).toBeNull();
  expect(screen.queryByRole("button", { name: `${NAME}の操作` })).toBeNull();
  expect(document.body.textContent).not.toContain(NAME);
}

describe("#506 AC-1 S-39 の対象の喪失の確定（一覧の取り直しを待たない）", () => {
  it("#506 AC-1: 保存の403で対象が404なら、一覧を待たずに名前・入力・操作を消す", async () => {
    world();
    const { gate } = heldList([adminChannel(1)]);
    respondAdminChannel(notFound);
    respondManageWrites({ patch: forbidden });
    const { user } = renderApp("/channel-management");
    await submitAction(user, "編集");
    expect(await screen.findByText(GONE)).toBeTruthy();
    await waitFor(expectTargetGone);
    await act(async () => {
      gate.release();
    });
  });

  it.each([
    ["404", notFound],
    ["403", forbidden],
  ])(
    "#506 AC-1: 最新の内容の読み込みが%sなら、次の確かめを待たずに片付ける",
    async (status, respond) => {
      world();
      const { gate } = heldList([adminChannel(1)]);
      const later = deferred();
      let reads = 0;
      respondAdminChannel(async () => {
        reads += 1;
        if (reads > 1) await later.promise;
        return reads > 1 ? adminChannel(1) : respond();
      });
      respondManageWrites({ patch: conflict });
      const { user, client } = renderApp("/channel-management");
      const dialog = await submitAction(user, "編集");
      await user.click(
        await within(dialog).findByRole("button", {
          name: "最新の内容を読み込む",
        }),
      );
      if (status === "403") await expectHomeWithNotice(client);
      else {
        expect(await screen.findByText(GONE)).toBeTruthy();
        await waitFor(expectTargetGone);
      }
      await act(async () => {
        later.release();
        gate.release();
      });
    },
  );

  it("#506 AC-1: 喪失した後に、一覧の取り直しが成功して行が戻れば表示する", async () => {
    world();
    let back = false;
    respondAdminChannels((_params, call) =>
      page(call === 1 || back ? [adminChannel(1)] : []),
    );
    respondAdminChannel(notFound);
    respondManageWrites({ patch: forbidden });
    const { user, client } = renderApp("/channel-management");
    await submitAction(user, "編集");
    expect(await screen.findByText(GONE)).toBeTruthy();
    await waitFor(expectTargetGone);
    back = true;
    await refetchList(client);
    await waitFor(() => expect(rowOf()).toBeDefined());
  });

  it("#506 AC-1・AC-2: 送信中に対象を失ったら、後から届いた成功で名前を出さない", async () => {
    world();
    let listCalls = 0;
    server.use(
      http.get("/api/admin/channels", () => {
        listCalls += 1;
        if (listCalls === 1) return HttpResponse.json(page([adminChannel(1)]));
        if (listCalls === 2) return HttpResponse.json(page([]));
        return HttpResponse.json(
          { code: "INTERNAL", message: "[UNIT_TEST_506]一覧の失敗" },
          { status: 500 },
        );
      }),
    );
    respondAdminChannel(notFound);
    const gate = deferred();
    const sent = respondManageWrites({
      archive: async () => {
        await gate.promise;
        return HttpResponse.json({
          id: adminChannelId(1),
          version: 4,
          deletedAt: "2026-11-17T00:00:00.000Z",
        });
      },
    });
    const { user, client } = renderApp("/channel-management");
    await submitAction(user, "アーカイブ");
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    await refetchList(client);
    expect(await screen.findByText(GONE)).toBeTruthy();
    const seen: string[] = [];
    const observer = new MutationRecords(() =>
      seen.push(document.body.textContent ?? ""),
    );
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    await act(async () => {
      gate.release();
    });
    await screen.findByText("[UNIT_TEST_506]一覧の失敗");
    await waitFor(() => expect(client.isMutating()).toBe(0));
    observer.disconnect();
    expect(seen.join()).not.toContain(NAME);
    expect(document.body.textContent).not.toContain(NAME);
  });
});

describe("#506 AC-2 S-39 の一覧の拒否は、通知を待たずに守りへ伝える", () => {
  it.each([
    ["FORBIDDEN", 0],
    ["REAUTH_REQUIRED", 1],
  ])(
    "#506 AC-2: 一覧が%sで確定した直後に再認証が成功したときの送信は%i件",
    async (code, posts) => {
      world({ recent: false });
      let listCalls = 0;
      server.use(
        http.get("/api/admin/channels", () => {
          listCalls += 1;
          return listCalls === 1
            ? HttpResponse.json(page([adminChannel(1)]))
            : HttpResponse.json(
                { code, message: "[UNIT_TEST_506]拒否" },
                { status: 403 },
              );
        }),
      );
      const sent = respondManageWrites();
      const gate = deferred();
      let reauthCalls = 0;
      server.use(
        http.post("/api/auth/reauthenticate", async () => {
          reauthCalls += 1;
          await gate.promise;
          return HttpResponse.json({
            reauthenticatedAt: new Date().toISOString(),
          });
        }),
      );
      const { user, client } = renderApp("/channel-management");
      await submitAction(user, "アーカイブ");
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(reauth).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await user.click(within(reauth).getByRole("button", { name: "再認証" }));
      await waitFor(() => expect(reauthCalls).toBe(1));
      // TanStack Query の購読の通知を止めたまま、一覧の応答を確定させる
      const pending: (() => void)[] = [];
      notifyManager.setScheduler((notify) => pending.push(notify));
      try {
        await act(async () => {
          await client.refetchQueries({ queryKey: ["channels", "admin"] });
        });
        await act(async () => {
          gate.release();
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
        expect(sent.archives).toHaveLength(posts);
      } finally {
        notifyManager.setScheduler((notify) => setTimeout(notify, 0));
        await act(async () => {
          for (const notify of pending.splice(0)) notify();
        });
      }
    },
  );
});

describe("#506 AC-1 S-39 の完了の文の名前（F-29）", () => {
  const done = `チャンネル「${NAME}」をアーカイブしました`;

  async function archive(user: User) {
    const { dialog } = await openArchive(user);
    await user.click(await archiveButton(dialog));
    await screen.findByText(done);
  }

  it("#506 AC-1: 一覧の取り直しが403なら、名前入りの完了の文も消してホームへ移る", async () => {
    world();
    let lost = false;
    respondAdminChannels(() => (lost ? forbidden() : page([adminChannel(1)])));
    respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    await archive(user);
    lost = true;
    await refetchList(client);
    await expectHomeWithNotice(client);
  });

  it("#506 AC-1: セッションから権限が消えたら、名前入りの完了の文も消してホームへ移る", async () => {
    const session = world();
    respondAdminChannels(() => page([adminChannel(1)]));
    respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    await archive(user);
    session.permissions = [];
    await refetchSession(client);
    await expectHomeWithNotice(client);
  });

  it("#506 AC-1: 行が無くなり1件の取得が404なら、完了の文を名前の無い文に替えて画面に残る", async () => {
    world();
    let gone = false;
    respondAdminChannels(() => page(gone ? [] : [adminChannel(1)]));
    respondAdminChannel(notFound);
    respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    await archive(user);
    gone = true;
    await refetchList(client);
    expect(await screen.findByText(GONE)).toBeTruthy();
    expect(document.body.textContent).not.toContain(NAME);
    expect(screen.getByTestId("path").textContent).toBe("/channel-management");
  });

  it("#506 AC-3: 行が無いだけなら（1件の取得が200）、完了の文を残す", async () => {
    world();
    let gone = false;
    respondAdminChannels(() => page(gone ? [] : [adminChannel(1)]));
    const checks = respondAdminChannel(() => adminChannel(1));
    respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    await archive(user);
    gone = true;
    await refetchList(client);
    await waitFor(() => expect(checks.length).toBeGreaterThan(0));
    expect(screen.getByText(done)).toBeTruthy();
  });
});

describe("#506 AC-2 S-39 の遅れた応答と書き込みの片付け", () => {
  it.each([200, 401])(
    "#506 AC-2: 喪失で一覧と1件の通信を中止し、遅れて届いた%sの応答を画面・ログインの移動に使わない",
    async (status) => {
      const session = world();
      const gate = deferred();
      const held: AbortSignal[] = [];
      let listCalls = 0;
      const late = () =>
        status === 200
          ? HttpResponse.json(page([adminChannel(9)]))
          : HttpResponse.json(
              { code: "UNAUTHENTICATED", message: "ログインしてください" },
              { status: 401 },
            );
      server.use(
        http.get("/api/admin/channels", async ({ request }) => {
          listCalls += 1;
          if (listCalls === 1)
            return HttpResponse.json(page([adminChannel(1)]));
          if (listCalls === 2) return HttpResponse.json(page([]));
          held.push(request.signal);
          await gate.promise;
          return late();
        }),
        http.get("/api/admin/channels/:channelId", async ({ request }) => {
          held.push(request.signal);
          await gate.promise;
          return late();
        }),
      );
      const { user, client } = renderApp("/channel-management");
      await openArchive(user);
      await refetchList(client);
      await waitFor(() => expect(held).toHaveLength(1));
      act(() => {
        void client.refetchQueries({ queryKey: ["channels", "admin"] });
      });
      await waitFor(() => expect(held).toHaveLength(2));
      session.permissions = [];
      await refetchSession(client);
      await expectHomeWithNotice(client);
      expect(held.map((signal) => signal.aborted)).toEqual([true, true]);
      await act(async () => {
        gate.release();
        await Promise.resolve();
      });
      expect(document.body.textContent).not.toContain(adminChannelName(9));
      expect(adminQueries(client)).toHaveLength(0);
      expect(unauthenticated).not.toHaveBeenCalled();
    },
  );

  it("#506 AC-2: S-39 から送った書き込み（理由）だけを MutationCache から除き、S-05 の書き込みは残す", async () => {
    const session = world();
    respondAdminChannels(() => page([adminChannel(1)]));
    const gate = deferred();
    const sent = respondManageWrites({
      archive: async () => {
        await gate.promise;
        return HttpResponse.json({
          id: adminChannelId(1),
          version: 4,
          deletedAt: "2026-11-17T00:00:00.000Z",
        });
      },
    });
    const { user, client } = renderApp("/channel-management");
    const { dialog } = await openArchive(user);
    // S-05 の「⋯」から送った書き込み（meta なし）の代わり
    const observer = new MutationObserver(client, {
      mutationKey: archiveChannelMutationKey(adminChannelId(1)),
      mutationFn: async (value: string) => value,
    });
    await act(async () => {
      await observer.mutate("[UNIT_TEST_506]S-05の書き込み");
    });
    await user.click(await archiveButton(dialog));
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    session.permissions = [];
    await refetchSession(client);
    await expectHomeWithNotice(client);
    await act(async () => {
      gate.release();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.variables),
      ).toEqual(["[UNIT_TEST_506]S-05の書き込み"]),
    );
  });
});

const sleep = () => new Promise((resolve) => setTimeout(resolve, 50));

const cachedIds = (client: Client) =>
  client
    .getQueryCache()
    .findAll({ queryKey: channelKeys.adminLists(SHELL_USER.id) })
    .flatMap((query) => {
      const data = query.state.data as
        { pages: ReturnType<typeof page>[] } | undefined;
      return data?.pages.flatMap((p) => p.items.map(({ id }) => id)) ?? [];
    });

const listData = (items: ReturnType<typeof adminChannel>[]) => ({
  pages: [page(items)],
  pageParams: [undefined],
});

describe("#506 AC-2 S-39 の喪失した対象の一覧のキャッシュ", () => {
  it("#506 AC-1・AC-2: 別の絞り込みのキャッシュと取得中の一覧からも除き、ほかの行は残す", async () => {
    world();
    heldList([adminChannel(1), adminChannel(2)]);
    respondAdminChannel(notFound);
    respondManageWrites({ patch: forbidden });
    const { user, client } = renderApp("/channel-management");
    await waitFor(() => expect(rowOf()).toBeDefined());
    client.setQueryData(
      channelKeys.admin(SHELL_USER.id, { state: "active" }),
      listData([adminChannel(1), adminChannel(2)]),
    );
    // 喪失より前に始まり、後から古い行を返す取得
    const old = deferred();
    const archivedKey = channelKeys.admin(SHELL_USER.id, { state: "archived" });
    client.setQueryData(archivedKey, listData([adminChannel(2)]));
    void client
      .fetchQuery({
        queryKey: archivedKey,
        queryFn: async () => {
          await old.promise;
          return listData([adminChannel(1)]);
        },
        staleTime: 0,
      })
      .catch(() => undefined);
    await submitAction(user, "編集");
    expect(await screen.findByText(GONE)).toBeTruthy();
    await act(async () => {
      old.release();
      await sleep();
    });
    expect(cachedIds(client)).not.toContain(adminChannelId(1));
    expect(cachedIds(client)).toContain(adminChannelId(2));
    await user.selectOptions(screen.getByLabelText("状態"), "active");
    await user.click(screen.getByRole("button", { name: "検索" }));
    expect(document.body.textContent).not.toContain(NAME);
    expect(rowOf(adminChannelName(2))).toBeDefined();
  });

  it.each(["アーカイブ", "復元", "編集"])(
    "#506 AC-2: 失った対象への%sの変数（名前・理由）を残さない",
    async (action) => {
      world();
      respondAdminChannels(() => page([itemFor(action)]));
      respondAdminChannel(notFound);
      respondManageWrites({
        archive: forbidden,
        restore: forbidden,
        patch: forbidden,
      });
      const { user, client } = renderApp("/channel-management");
      await submitAction(user, action);
      expect(await screen.findByText(GONE)).toBeTruthy();
      await waitFor(() =>
        expect(client.getMutationCache().getAll()).toHaveLength(0),
      );
    },
  );
});

describe("#506 AC-2 S-39 の通信の復帰を待つ保存", () => {
  afterEach(() => onlineManager.setOnline(true));

  it("#506 AC-2: 画面の資格を失ったら、復帰後も送らず、入力を残さない", async () => {
    world();
    respondAdminChannels(() => page([adminChannel(1)]));
    const sent = respondManageWrites();
    const { user, client } = renderApp("/channel-management");
    const { dialog } = await openEdit(user);
    onlineManager.setOnline(false);
    await user.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(client.isMutating()).toBe(1));
    act(() => {
      client.setQueryData(authKeys.session, (session: object) => ({
        ...session,
        permissions: [],
      }));
    });
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe("/"),
    );
    // 復帰を待たずに、未発行の書き込みの変数（名前・説明）を捨てる
    await waitFor(() =>
      expect(client.getMutationCache().getAll()).toHaveLength(0),
    );
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.patches).toHaveLength(0);
    await waitFor(() =>
      expect(client.getMutationCache().getAll()).toHaveLength(0),
    );
  });
});
