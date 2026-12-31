// #501 C1-確認 補い4回目（コードレビュー2回目の統括判断 2026-12-28）：送る直前の確かめの後、送信の関数を呼ぶまでのすき間（重大1）、
// 保護中に捨てた応答の後の取り直し（重大2）、試験のなかった保護（S-39 の3つの保護・S-05 の利用者の切り替え中・復元が先に外れる順）。
// S-05 と S-39 の両方を、実際の部品・保護の境界（AccessLossBoundary）・main.tsx と同じ守りの組み立て（test/page-restore-harness.tsx）で描画する。
//
// すき間の作り方（重大1）：非同期の回数を決め打ちしない。同じ試験の中で、まず何も入らない対照を流して送信1件を確かめ、
// 「送る直前の人数の応答が apiClient.get から返ってから、送信の関数（archiveChannel の apiClient.post）が呼ばれるまで」のマイクロタスクの区切りを測る。
// 本番では、作り直した同じ画面で、送信の関数が呼ばれる直前の区切り（測った数の1つ前）で状態を切り替える。
// 本体の内側の作りが変わって区切りの数が変わっても、測り直すので「送信を呼ぶ直前の最後の機会」という意味は変わらない。
// この経路にタスク（setTimeout など）が入る作りになったら、測る段階の確かめ（区切りが上限内で見つかる）で落ちて知らせる。
//
// 再読み込み待ち・利用者の切り替え中は、本物の入口だと同じ文書の中で idle に戻らない（試験の間で状態が残る）ため、
// このファイルでは入口の公開の読み取り口（getAccessLossReloadState・isUserSwitchReloadRequested）が返す値を試験から切り替える。
// 本物の requestUserSwitchReload は、旗を立てて waiting に入る（reload-after-access-loss.ts）ので、切り替え中は「旗あり・waiting」とする。
// 復元の確認（page-restore-guard）は本物を使い、pagehide・pageshow を合成する（実際の bfcache の証拠ではない）。
// データはすべて架空（testuser_001・E2E_TEST_143b管理001・[E2E_TEST]・[UNIT_TEST_501]）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AxiosRequestConfig } from "axios";
import { HttpResponse, http } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  AccessLossBoundary,
  getAccessLossReloadState,
  isUserSwitchReloadRequested,
} from "./features/access-loss";
import { getPageRestoreState } from "./features/access-loss/page-restore-guard";
import { authKeys } from "./features/auth";
import { ReauthProvider } from "./features/auth/ReauthProvider";
import { fetchSession } from "./features/auth/api/auth-api";
import {
  ChannelAdminAccessGuard,
  ChannelDetailView,
} from "./features/channels";
import { ChannelManagePage } from "./pages/ChannelManagePage";
import { ChannelsPage } from "./pages/ChannelsPage";
import { apiClient } from "./services/api-client";
import { SHELL_USER } from "./test/app-shell-harness";
import { TEST_PASSWORD } from "./test/auth-handlers";
import {
  CHANNEL_DELETE_PERMISSION,
  CHANNEL_EDIT_PERMISSION,
  adminChannel,
  adminChannelId,
  adminChannelName,
  respondAdminChannel,
  respondAdminChannels,
  respondManageWrites,
} from "./test/channel-admin-handlers";
import { respondChannels } from "./test/channel-handlers";
import { respondMessages } from "./test/message-handlers";
import {
  cacheParticipantSummary,
  firePageHide,
  firePageShow,
  gate,
  installRestoreGuardLikeMain,
  respondRestoreWorld,
} from "./test/page-restore-harness";
import { server } from "./test/server";

/** 再読み込みの入口の状態（試験から切り替える）。本物の入口の関数は呼ばない */
const reloadFake = vi.hoisted(() => ({
  state: "idle" as "idle" | "waiting" | "reloading",
  switching: false,
}));
vi.mock(
  "./features/access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getAccessLossReloadState: () => reloadFake.state,
    isUserSwitchReloadRequested: () => reloadFake.switching,
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
    requestUserSwitchReload: vi.fn(),
  }),
);

const ID = adminChannelId(1);
const NAME = adminChannelName(1);
const VERSION = 3;
const DIALOG = `チャンネル「${NAME}」をアーカイブしますか`;
const UNKNOWN = "書き込み中の人数を確認できませんでした";
const RETRY = "もう一度読み込む";
const DONE = /アーカイブしました/;
const PERMISSIONS = [CHANNEL_EDIT_PERMISSION, CHANNEL_DELETE_PERMISSION];
const OTHER_USER = {
  id: "01JTESTUSER501000000000OT1",
  displayName: "testuser_501_other",
  loginId: "testuser_501_other",
} as const;
/** 応答の到着から送信の関数までの区切りを探す上限（タスクを挟む作りなら、ここで見つからずに落ちる） */
const STEP_LIMIT = 2000;

const ENTRANCES = ["S-05", "S-39"] as const;
type Entrance = (typeof ENTRANCES)[number];

type Answer = { count: number } | { body: Record<string, unknown> };

function sessionData(user: {
  id: string;
  displayName: string;
  loginId: string;
}) {
  return {
    user: { ...user },
    permissions: PERMISSIONS,
    mustChangePassword: false,
    // 再認証は有効期間内（確定はすぐ送る直前の確認へ進む）
    reauthenticatedAt: new Date().toISOString(),
  };
}

/** 人数の取得。answer は届いた順の番号（1〜）で決める。hold() の後に届いた要求は、返した関数を呼ぶまで保留する */
function respondCounts(answer: (call: number) => Answer) {
  let held: Promise<void> | null = null;
  const calls: string[] = [];
  server.use(
    http.get("/api/channels/:channelId/composers", async ({ params }) => {
      calls.push(String(params.channelId));
      const call = calls.length;
      const waiting = held;
      if (waiting !== null) await waiting;
      const decided = answer(call);
      return HttpResponse.json("body" in decided ? decided.body : decided);
    }),
  );
  return {
    calls,
    hold: () => {
      const paused = gate();
      held = paused.promise;
      onTestFinished(() => paused.release());
      return () => {
        if (held === paused.promise) held = null;
        paused.release();
      };
    },
  };
}

/** S-05 の詳細（参加中・投稿可・アーカイブできる通常のチャンネル） */
function respondDetail() {
  server.use(
    http.get("/api/channels/:channelId", ({ params }) =>
      String(params.channelId) === ID
        ? HttpResponse.json({
            id: ID,
            roomId: ID,
            name: NAME,
            description: "[E2E_TEST]説明",
            visibility: "public",
            departmentId: "01JTESTDEPT000000000000S01",
            isCaseChannel: false,
            moderation: null,
            caseId: null,
            joined: true,
            canPost: true,
            readOnly: false,
            archived: false,
            memberCount: 1,
            members: [
              { id: SHELL_USER.id, displayName: SHELL_USER.displayName },
            ],
            version: VERSION,
            manage: {
              canRename: true,
              canEditDescription: true,
              canArchive: true,
            },
          })
        : HttpResponse.json(
            { code: "NOT_FOUND", message: "[UNIT_TEST_501]なし" },
            { status: 404 },
          ),
    ),
  );
  respondMessages([]);
  respondChannels([]);
}

/**
 * 入口を描画する。セッションは同じ利用者・管理の権限あり・再認証は有効期間内。
 * session.held に約束を入れると、それ以後のセッションの問い合わせ（復元の確かめを含む）を保留する
 */
function arrangeWorld(entrance: Entrance) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client.setQueryDefaults(authKeys.session, { queryFn: fetchSession });
  client.setQueryData(authKeys.session, sessionData(SHELL_USER));
  // 復元の確かめの対象（参加中の案件1件）と、その概要の応答
  respondRestoreWorld().addCase(1);
  cacheParticipantSummary(client, 1, SHELL_USER.id);
  const session = { held: null as Promise<void> | null };
  server.use(
    http.get("/api/auth/session", async () => {
      const waiting = session.held;
      if (waiting !== null) await waiting;
      return HttpResponse.json(sessionData(SHELL_USER));
    }),
  );
  const sent = respondManageWrites();
  respondDetail();
  if (entrance === "S-39") {
    respondAdminChannels(() => ({
      items: [adminChannel(1)],
      nextCursor: null,
    }));
    respondAdminChannel(() => adminChannel(1));
  }
  const wiring = installRestoreGuardLikeMain(client);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <QueryClientProvider client={client}>
      <AccessLossBoundary>
        <MemoryRouter
          initialEntries={[
            entrance === "S-05" ? `/channels/${ID}` : "/channel-management",
          ]}
        >
          <ReauthProvider>
            <Routes>
              <Route
                path="/channels/:channelId"
                element={<ChannelDetailView channelId={ID} />}
              />
              <Route path="/channels" element={<ChannelsPage />} />
              <Route
                path="/channel-management"
                element={
                  <ChannelAdminAccessGuard fallback={null}>
                    <ChannelManagePage />
                  </ChannelAdminAccessGuard>
                }
              />
            </Routes>
          </ReauthProvider>
        </MemoryRouter>
      </AccessLossBoundary>
    </QueryClientProvider>,
  );
  return { client, session, sent, wiring, user };
}
type World = ReturnType<typeof arrangeWorld>;

async function openArchive(user: World["user"]) {
  await user.click(
    await screen.findByRole("button", { name: `${NAME}の操作` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "アーカイブ" }));
  return screen.findByRole("dialog", { name: DIALOG });
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/**
 * タブを裏・表にする（visibilitychange を出す）。その試験で初めて呼んだ時に document の visibilityState・hidden の
 * 元の定義を控え、試験の終わりに元へ戻す（元が document 自身になければ、足した定義だけを外す）。戻す時は通知を出さない
 */
let visibilityKept = false;
function setVisibility(state: "visible" | "hidden") {
  if (!visibilityKept) {
    visibilityKept = true;
    const kept = (["visibilityState", "hidden"] as const).map(
      (name) =>
        [name, Object.getOwnPropertyDescriptor(document, name)] as const,
    );
    onTestFinished(() => {
      for (const [name, descriptor] of kept) {
        if (descriptor) Object.defineProperty(document, name, descriptor);
        else Reflect.deleteProperty(document, name);
      }
      visibilityKept = false;
    });
  }
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state === "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function spyReportError() {
  // reportError は試験の実行環境で未処理の誤りとして扱われるため、この試験の中だけ差し替える（先例 #506）
  const report = vi
    .spyOn(globalThis, "reportError")
    .mockImplementation(() => undefined);
  onTestFinished(() => report.mockRestore());
  return report;
}

/** 合成した pagehide・pageshow を、act を使わずにその場で出す（マイクロタスクの区切りの中から呼ぶため） */
function pageTransition(type: "pagehide" | "pageshow") {
  const event =
    typeof PageTransitionEvent === "function"
      ? new PageTransitionEvent(type, { persisted: true })
      : Object.assign(new Event(type), { persisted: true });
  window.dispatchEvent(event);
}

/**
 * 送信の関数（apiClient.post の /delete）の呼び出しと、次に出す人数の要求の応答が apiClient.get から返った時を見る。
 * arm で渡した関数は、その後に出た最初の人数の要求の応答が返った時に1回だけ呼ぶ（アプリの続きより先に呼ぶ）
 */
function watchApi() {
  const realGet = apiClient.get.bind(apiClient);
  let armed: (() => void) | null = null;
  const get = vi.spyOn(apiClient, "get").mockImplementation(((
    url: string,
    config?: AxiosRequestConfig,
  ) => {
    const pending = realGet(url, config);
    if (armed !== null && url.endsWith("/composers")) {
      const onArrive = armed;
      armed = null;
      void pending.then(onArrive, onArrive);
    }
    return pending;
  }) as unknown as typeof apiClient.get);
  const post = vi.spyOn(apiClient, "post");
  onTestFinished(() => {
    get.mockRestore();
    post.mockRestore();
  });
  return {
    arm: (onArrive: () => void) => {
      armed = onArrive;
    },
    archives: () =>
      post.mock.calls.filter(([url]) => String(url).endsWith("/delete")).length,
    clear: () => post.mockClear(),
  };
}

/**
 * 0人の確認画面で「アーカイブ」を押す。送る直前の人数の要求の応答が返った時から、マイクロタスクの区切りを1つずつ進め、
 * 送信の関数が呼ばれた区切りを probe.firstPost に記録する。enterAt を渡せば、その区切りで（送信の関数の呼び出しを見る前に）enter を呼ぶ
 */
async function confirmWithProbe(
  api: ReturnType<typeof watchApi>,
  entrance: Entrance,
  enterAt?: { step: number; enter: (world: World) => void },
) {
  const counts = respondCounts(() => ({ count: 0 }));
  const world = arrangeWorld(entrance);
  const dialog = await openArchive(world.user);
  const button = await within(dialog).findByRole("button", {
    name: "アーカイブ",
  });
  const probe = {
    firstPost: undefined as number | undefined,
    postsAtEnter: undefined as number | undefined,
  };
  api.arm(() => {
    void (async () => {
      for (let step = 0; step < STEP_LIMIT; step += 1) {
        if (enterAt?.step === step) {
          probe.postsAtEnter = api.archives();
          enterAt.enter(world);
        }
        if (api.archives() > 0) {
          probe.firstPost = step;
          return;
        }
        await Promise.resolve();
      }
    })();
  });
  await world.user.click(button);
  return { world, probe, counts, dialog };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  reloadFake.state = "idle";
  reloadFake.switching = false;
  vi.useRealTimers();
});

/** 送る直前の確認の後に入る出来事（重大1）。enter はマイクロタスクの区切りの中から同期で呼ぶ */
const GAP_EVENTS = [
  {
    label: "同じ利用者 ID の新しいセッション",
    enter: (world: World) => {
      const same = world.client.getQueryData(authKeys.session);
      world.client.removeQueries({ queryKey: authKeys.session, exact: true });
      world.client.setQueryData(authKeys.session, same);
    },
    entered: () => undefined,
  },
  {
    label: "別の利用者のセッション",
    enter: (world: World) => {
      world.client.setQueryData(authKeys.session, sessionData(OTHER_USER));
    },
    entered: () => undefined,
  },
  {
    label: "復元の確認（本人の確かめを保留）",
    enter: (world: World) => {
      const held = gate();
      onTestFinished(() => held.release());
      world.session.held = held.promise;
      pageTransition("pagehide");
      pageTransition("pageshow");
    },
    entered: () => expect(getPageRestoreState()).toBe("verifying"),
  },
  {
    label: "資格の喪失による再読み込み待ち",
    enter: () => {
      reloadFake.state = "waiting";
    },
    entered: () => expect(getAccessLossReloadState()).toBe("waiting"),
  },
  {
    label: "利用者の切り替え",
    enter: () => {
      reloadFake.switching = true;
      reloadFake.state = "waiting";
    },
    entered: () => expect(isUserSwitchReloadRequested()).toBe(true),
  },
] as const;

describe.each(ENTRANCES)("#501 C1-確認 補い4回目 %s", (entrance) => {
  describe("重大1 送る直前の確かめの後、送信の関数を呼ぶまでのすき間", () => {
    it.each(GAP_EVENTS.map((event) => [event.label, event] as const))(
      "#501 重大1: 何も入らなければ送信1件（対照）。送信の関数を呼ぶ直前の区切りで「%s」が入ったら、送信も完了の知らせも0件",
      async (_label, { enter, entered }) => {
        const api = watchApi();
        // 対照：何も入らない時は、送信1件と完了の知らせ。応答の到着から送信の関数までの区切りを測る
        const control = await confirmWithProbe(api, entrance);
        await waitFor(() =>
          expect(control.world.sent.archives).toHaveLength(1),
        );
        expect(await screen.findByText(DONE)).toBeTruthy();
        const firstPost = control.probe.firstPost;
        expect(firstPost).toBeGreaterThan(0);
        control.world.wiring.dispose();
        cleanup();
        api.clear();
        // 本番：作り直した同じ画面で、送信の関数を呼ぶ直前の区切りで状態を切り替える
        const { world, probe } = await confirmWithProbe(api, entrance, {
          step: (firstPost ?? 0) - 1,
          enter,
        });
        await advance(1000);
        expect(probe.postsAtEnter).toBe(0);
        entered();
        expect(api.archives()).toBe(0);
        expect(world.sent.archives).toHaveLength(0);
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );
  });

  describe("重大2 保護中に捨てた応答の後、保護が外れたら取り直せる", () => {
    /** 復元の確認に入る（本人の確かめを保留）。返した関数で確かめを通し、idle に戻るまで待つ */
    async function enterRestore(world: World) {
      const held = gate();
      onTestFinished(() => held.release());
      world.session.held = held.promise;
      firePageHide();
      firePageShow();
      expect(getPageRestoreState()).toBe("verifying");
      return async () => {
        world.session.held = null;
        held.release();
        await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
      };
    }

    it("#501 重大2（手動の取り直し）: 形の違う応答の後の「もう一度読み込む」の応答を保護中に捨てたら、保護が外れても自動では取らず、押せる「もう一度読み込む」で1件だけ取り、正しい応答なら周期に戻る", async () => {
      spyReportError();
      const counts = respondCounts((call) =>
        call === 1 ? { body: { count: -1 } } : { count: 0 },
      );
      const world = arrangeWorld(entrance);
      const dialog = await openArchive(world.user);
      await within(dialog).findByText(UNKNOWN);
      const release = counts.hold();
      await world.user.click(
        await within(dialog).findByRole("button", { name: RETRY }),
      );
      await waitFor(() => expect(counts.calls).toHaveLength(2));
      const finishRestore = await enterRestore(world);
      release();
      await advance(500);
      await finishRestore();
      await advance(6000);
      act(() => setVisibility("hidden"));
      act(() => setVisibility("visible"));
      await advance(50);
      expect(counts.calls).toHaveLength(2);
      const retry = await within(dialog).findByRole("button", { name: RETRY });
      expect(retry).toHaveProperty("disabled", false);
      await world.user.click(retry);
      await waitFor(() => expect(counts.calls).toHaveLength(3));
      await advance(50);
      expect(counts.calls).toHaveLength(3);
      expect(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      ).toBeTruthy();
      await advance(2100);
      await waitFor(() => expect(counts.calls).toHaveLength(4));
      expect(world.sent.archives).toHaveLength(0);
    });

    it("#501 重大2（送る直前の確認）: 形の違う応答の後に「そのまま進む」で確定し、直前の応答を保護中に捨てたら、前の確定は送らない。保護が外れても自動では取らず、押せる「もう一度読み込む」で1件だけ取り、正しい応答なら周期に戻る", async () => {
      spyReportError();
      const counts = respondCounts((call) =>
        call === 1 ? { body: { count: -1 } } : { count: 0 },
      );
      const world = arrangeWorld(entrance);
      const dialog = await openArchive(world.user);
      await within(dialog).findByText(UNKNOWN);
      const release = counts.hold();
      await world.user.click(
        await within(dialog).findByRole("button", { name: "そのまま進む" }),
      );
      await waitFor(() => expect(counts.calls).toHaveLength(2));
      const finishRestore = await enterRestore(world);
      release();
      await advance(500);
      await finishRestore();
      await advance(6000);
      expect(counts.calls).toHaveLength(2);
      expect(world.sent.archives).toHaveLength(0);
      const retry = await within(dialog).findByRole("button", { name: RETRY });
      expect(retry).toHaveProperty("disabled", false);
      await world.user.click(retry);
      await waitFor(() => expect(counts.calls).toHaveLength(3));
      await advance(50);
      expect(counts.calls).toHaveLength(3);
      await advance(2100);
      await waitFor(() => expect(counts.calls).toHaveLength(4));
      expect(world.sent.archives).toHaveLength(0);
      expect(screen.queryByText(DONE)).toBeNull();
    });
  });

  describe("残す保護 送る直前の人数の応答を待つ間に保護に入る", () => {
    /** 0人で確定し、送る直前の人数の要求を保留する。返した関数で0人を返す */
    async function holdBeforeSend() {
      const counts = respondCounts(() => ({ count: 0 }));
      const world = arrangeWorld(entrance);
      const dialog = await openArchive(world.user);
      const button = await within(dialog).findByRole("button", {
        name: "アーカイブ",
      });
      const opened = counts.calls.length;
      const release = counts.hold();
      await world.user.click(button);
      await waitFor(() => expect(counts.calls.length).toBeGreaterThan(opened));
      return { counts, world, release };
    }

    it("#501 残す保護: 復元の確認が先に外れてから（同じ本人と対象）古い0人が届いても送らず、通常の取得だけが戻る", async () => {
      const { counts, world, release } = await holdBeforeSend();
      const held = gate();
      onTestFinished(() => held.release());
      world.session.held = held.promise;
      firePageHide();
      firePageShow();
      expect(getPageRestoreState()).toBe("verifying");
      world.session.held = null;
      held.release();
      await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
      release();
      await advance(1000);
      expect(world.sent.archives).toHaveLength(0);
      const before = counts.calls.length;
      await advance(2100);
      await waitFor(() => expect(counts.calls.length).toBeGreaterThan(before));
      expect(world.sent.archives).toHaveLength(0);
      expect(screen.queryByText(DONE)).toBeNull();
    });

    // S-05 の復元の確認中・再読み込み待ちは channel-archive-protect.test.tsx が受け持つ
    it.each(
      entrance === "S-39"
        ? (["復元の確認", "再読み込み待ち", "利用者の切り替え"] as const)
        : (["利用者の切り替え"] as const),
    )(
      "#501 残す保護: 送る直前の人数の応答を待つ間に「%s」に入ったら、0人が届いても送らない",
      async (kind) => {
        const { world, release } = await holdBeforeSend();
        if (kind === "復元の確認") {
          const held = gate();
          onTestFinished(() => held.release());
          world.session.held = held.promise;
          firePageHide();
          firePageShow();
          expect(getPageRestoreState()).toBe("verifying");
        } else {
          reloadFake.state = "waiting";
          reloadFake.switching = kind === "利用者の切り替え";
        }
        release();
        await advance(1000);
        expect(world.sent.archives).toHaveLength(0);
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );
  });
});

// #501 C1-確認 補い5回目（コードレビュー3回目の軽微2）：送信の関数を呼ぶ直前の区切りで止めた確定が、止めたままにならないこと。
// 画面が残る2つの例（同じ利用者 ID のセッションの交代・本人の確かめを通して画面を残す復元の確認）で、失敗の案内と確定のボタンの再有効化を待つ。
// 旧い確定の送信は0件のまま。もう一度押すと、新しい人数の要求を1件出してから、送信を1件だけ出す
const FAILED = "エラーが発生しました。時間をおいて、もう一度お試しください";

describe.each(ENTRANCES)("#501 C1-確認 補い5回目 %s", (entrance) => {
  it.each([
    "同じ利用者 ID の新しいセッション",
    "復元の確認（本人の確かめを通して画面を残す）",
  ] as const)(
    "#501 軽微2: 送信の関数を呼ぶ直前の区切りで「%s」が入って止めた後、失敗の案内が出て「アーカイブ」がまた押せる。旧い確定は送らず、押し直すと新しい人数を確かめて1件だけ送る",
    async (kind) => {
      const api = watchApi();
      const control = await confirmWithProbe(api, entrance);
      await waitFor(() => expect(control.world.sent.archives).toHaveLength(1));
      const firstPost = control.probe.firstPost;
      expect(firstPost).toBeGreaterThan(0);
      control.world.wiring.dispose();
      cleanup();
      api.clear();
      const restore = { release: () => undefined as void };
      const { world, probe, counts, dialog } = await confirmWithProbe(
        api,
        entrance,
        {
          step: (firstPost ?? 0) - 1,
          enter: (current) => {
            if (kind === "同じ利用者 ID の新しいセッション") {
              const same = current.client.getQueryData(authKeys.session);
              current.client.removeQueries({
                queryKey: authKeys.session,
                exact: true,
              });
              current.client.setQueryData(authKeys.session, same);
              return;
            }
            const held = gate();
            onTestFinished(() => held.release());
            current.session.held = held.promise;
            restore.release = () => {
              current.session.held = null;
              held.release();
            };
            pageTransition("pagehide");
            pageTransition("pageshow");
          },
        },
      );
      await advance(1000);
      expect(probe.postsAtEnter).toBe(0);
      expect(api.archives()).toBe(0);
      if (kind !== "同じ利用者 ID の新しいセッション") {
        expect(getPageRestoreState()).toBe("verifying");
        restore.release();
        await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
      }
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        FAILED,
      );
      const button = await within(dialog).findByRole("button", {
        name: "アーカイブ",
      });
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      // 人数の取得は周期に戻る。旧い確定は送らない
      const polled = counts.calls.length;
      await advance(2100);
      await waitFor(() => expect(counts.calls.length).toBeGreaterThan(polled));
      await advance(1000);
      expect(api.archives()).toBe(0);
      expect(world.sent.archives).toHaveLength(0);
      expect(screen.queryByText(DONE)).toBeNull();
      // 押し直すと、新しい人数の要求の後に、送信を1件だけ出す
      const order: string[] = [];
      const onStart = ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        if (path === `/api/channels/${ID}/composers`) order.push("人数");
        else if (path === `/api/channels/${ID}/delete`)
          order.push("アーカイブ");
      };
      server.events.on("request:start", onStart);
      onTestFinished(() =>
        server.events.removeListener("request:start", onStart),
      );
      await world.user.click(
        within(dialog).getByRole("button", { name: "アーカイブ" }),
      );
      await waitFor(() => expect(world.sent.archives).toHaveLength(1));
      await advance(1000);
      expect(order).toEqual(["人数", "アーカイブ"]);
      expect(api.archives()).toBe(1);
      expect(world.sent.archives).toHaveLength(1);
      expect(await screen.findByText(DONE)).toBeTruthy();
    },
  );
});

// #501 C1-確認 補い8回目（重い検査の3回目の案2・案4の保護の側）。期待は設計書 docs/design/channels.md
// 「確定1回ごとの状態」の「失効させる出来事……最初の理由だけを残す」「失効の後：ApiError の理由（拒否・本人の食い違い）はそのまま、ほかは中止で
// beforeSend が失敗する」、「送る直前の確認」の「403・404・409 などは ApiError のまま失敗で決着し、確定画面の onError へ届く……失敗の文だけを出す」、
// 「取得の進み方」の「保護中・セッションが替わった後に届いた応答は、結果として反映しない」「復元の確認が済んで保護が外れたら……通常の取得を戻す」から決める
const DENIED_MESSAGE = "[UNIT_TEST_501]補い8回目の拒否の文";

type CountAnswer =
  { count: number } | { status: number; code: string; message: string };

/** 人数の取得（失敗の応答も返せる）。answer は届いた順の番号（1〜）で決める。hold() の後に届いた要求は、返した関数を呼ぶまで保留する */
function respondCountsWith(answer: (call: number) => CountAnswer) {
  let held: Promise<void> | null = null;
  const calls: string[] = [];
  server.use(
    http.get("/api/channels/:channelId/composers", async ({ params }) => {
      calls.push(String(params.channelId));
      const call = calls.length;
      const waiting = held;
      if (waiting !== null) await waiting;
      const decided = answer(call);
      return "count" in decided
        ? HttpResponse.json({ count: decided.count })
        : HttpResponse.json(
            { code: decided.code, message: decided.message },
            { status: decided.status },
          );
    }),
  );
  return {
    calls,
    hold: () => {
      const paused = gate();
      held = paused.promise;
      onTestFinished(() => paused.release());
      return () => {
        if (held === paused.promise) held = null;
        paused.release();
      };
    },
  };
}

/** 復元の確認に入る（本人の確かめを保留）。返した関数で確かめを通す */
function enterRestore(world: World) {
  const held = gate();
  onTestFinished(() => held.release());
  world.session.held = held.promise;
  firePageHide();
  firePageShow();
  expect(getPageRestoreState()).toBe("verifying");
  return () => {
    world.session.held = null;
    held.release();
  };
}

/** S-05 のチャンネルの詳細の取り直し（入口の確かめ）の回数 */
function watchDetailRequests() {
  let requests = 0;
  const onStart = ({ request }: { request: Request }) => {
    if (
      request.method === "GET" &&
      new URL(request.url).pathname === `/api/channels/${ID}`
    )
      requests += 1;
  };
  server.events.on("request:start", onStart);
  onTestFinished(() => server.events.removeListener("request:start", onStart));
  return () => requests;
}

describe("#501 C1-確認 補い8回目 S-05 失効の理由と、保護中に届いた失敗", () => {
  it.each([
    "復元の確認（入って、確かめを通して外れる）",
    "同じ利用者 ID の新しいセッション",
  ] as const)(
    "#501 案2: 再認証を待つ間に定期の取得が 409 CONFLICT（API の文つき）で決着し、続けて「%s」が起きても、再認証の後に確認画面へ出るのは最初の理由の API の文で、一般の文ではない。送らない",
    async (kind) => {
      const counts = respondCountsWith((call) =>
        call === 2
          ? { status: 409, code: "CONFLICT", message: DENIED_MESSAGE }
          : { count: 0 },
      );
      const world = arrangeWorld("S-05");
      // この試験では再認証を求める（再認証を待つ間に、拒否と次の出来事を順に起こすため）
      const needsReauth = {
        ...sessionData(SHELL_USER),
        reauthenticatedAt: null,
      };
      server.use(
        http.get("/api/auth/session", async () => {
          const waiting = world.session.held;
          if (waiting !== null) await waiting;
          return HttpResponse.json(needsReauth);
        }),
      );
      act(() => {
        world.client.setQueryData(authKeys.session, needsReauth);
      });
      const dialog = await openArchive(world.user);
      await world.user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await screen.findByRole("dialog", { name: "再認証" });
      await advance(2100);
      await waitFor(() => expect(counts.calls).toHaveLength(2));
      expect(await within(dialog).findByText(UNKNOWN)).toBeTruthy();
      if (kind === "同じ利用者 ID の新しいセッション") {
        act(() => {
          const same = world.client.getQueryData(authKeys.session);
          world.client.removeQueries({
            queryKey: authKeys.session,
            exact: true,
          });
          world.client.setQueryData(authKeys.session, same);
        });
      } else {
        // 保護の間は画面が隠れて操作できないため、確かめを通して外れてから再認証を通す
        const release = enterRestore(world);
        release();
        await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
      }
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await world.user.type(
        within(reauth).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await world.user.click(
        within(reauth).getByRole("button", { name: "再認証" }),
      );
      await waitFor(() => expect(world.sent.reauths).toBe(1));
      expect(await within(dialog).findByText(DENIED_MESSAGE)).toBeTruthy();
      expect(within(dialog).queryByText(FAILED)).toBeNull();
      await advance(1000);
      expect(world.sent.archives).toHaveLength(0);
      expect(screen.queryByText(DONE)).toBeNull();
      expect(within(dialog).getByText(DENIED_MESSAGE)).toBeTruthy();
      expect(within(dialog).queryByText(FAILED)).toBeNull();
    },
  );

  it("#501 案4（保護中）: 人数の要求を待つ間に復元の確認で保護が始まると、遅れて届いた 403 FORBIDDEN は結果にせず、「確認できませんでした」も詳細の取り直しも出さない。保護が外れた後の次の応答だけを出す", async () => {
    const counts = respondCountsWith((call) => {
      if (call === 1) return { count: 0 };
      if (call === 2)
        return { status: 403, code: "FORBIDDEN", message: DENIED_MESSAGE };
      return { count: 1 };
    });
    const world = arrangeWorld("S-05");
    const dialog = await openArchive(world.user);
    await within(dialog).findByRole("button", { name: "アーカイブ" });
    const details = watchDetailRequests();
    const releaseCount = counts.hold();
    await advance(2100);
    await waitFor(() => expect(counts.calls).toHaveLength(2));
    const releaseRestore = enterRestore(world);
    releaseCount();
    await advance(3000);
    expect(counts.calls).toHaveLength(2);
    expect(within(dialog).queryByText(UNKNOWN)).toBeNull();
    expect(within(dialog).queryByText(DENIED_MESSAGE)).toBeNull();
    expect(details()).toBe(0);
    // 保護の間は画面が隠れる（AccessLossBoundary の hidden・inert）。0人の確定のボタンは残っている
    expect(
      within(dialog).getByRole("button", { name: "アーカイブ", hidden: true }),
    ).toBeTruthy();
    // 保護が外れた後の最初の要求も保留し、それが3件目であることを確かめてから応答を返す（後の周期の件数では縛らない）
    const releaseThird = counts.hold();
    releaseRestore();
    await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
    await waitFor(() => expect(counts.calls).toHaveLength(3));
    expect(within(dialog).queryByText(/書き込み中の人が1人います/)).toBeNull();
    releaseThird();
    expect(
      await within(dialog).findByText(/書き込み中の人が1人います/),
    ).toBeTruthy();
    expect(within(dialog).queryByText(UNKNOWN)).toBeNull();
  });
});
