// #284 AC-1・AC-2（計画 plan-284 の 10 の画面 T10〜T15・T22〜T25）：同じタブで利用者が A から B に替わっても、A の本人・参加者限定のデータ・入力を、
// どの描画の確定でも出さない。同じ利用者（A）の再ログインでは、キャッシュ・入力を残す（0-2 AC-8 の #120 の読み方）。
// 枠：test/user-switch-harness.tsx（main.tsx と同じ組み立て。データルーター・離脱の確認・401 の処理・切り替えの見張り）。
// 描画の確かめ方：App 全体を Profiler で包み、確定ごとに本文・入力欄の値・aria-label に A の識別の文字列がないかを記録する（test/render-watch.tsx）。
// 切り替えの経路：(i) セッションを直接 B で上書き／(ii) セッションを捨ててから B を入れる／(iii) 実際の取り直し（GET /auth/session が B を返す）。
// B の応答は手で解決する Promise で保留する（固定の時間の待ちは使わない）。範囲外：進行中の操作（#300）・別のタブ（#298）。
// データはすべて架空。A・B の識別の文字列は互いに部分一致しない。
// 【#298（C-209・ADR-0035）の追記】同じタブで別の利用者に替わったら、ページごと読み込み直す（その場の作り直しを置き換える）。
// 枠（user-switch-harness）は main.tsx と同じく、切り替えの読み込み直しの入口 requestUserSwitchReload（test/setup.ts で vi.fn に差し替え）を見張りに渡す。
// T11・T13・T22・T25 に「別の利用者に替わった時点で、読み込み直しが1回求められる」を足した（計画 plan-298 の 8-2・既定の方針2）。
// 「A の内容がどの確定にも出ない」の確かめは、読み込み直すまでの二重の守りとして、そのまま残す。
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse, type HttpResponseResolver } from "msw";
import { useState, useSyncExternalStore, memo } from "react";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestUserSwitchReload } from "./features/access-loss/reload-after-access-loss";
import { authKeys } from "./features/auth";
import { fetchSession } from "./features/auth/api/auth-api";
import { forgetUnreadRoomRow, unreadKeys } from "./features/unread";
import { installDomStubs, type DomStubs } from "./test/app-shell-harness";
import { uploadedId } from "./test/attachment-handlers";
import { TEST_PASSWORD, respondPublicStatus } from "./test/auth-handlers";
import {
  FOLDER_DEPARTMENT,
  FOLDER_PERMISSION,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  folderChannel,
  folderPage,
  respondFolderDepartments,
  respondFolderLists,
} from "./test/channel-folder-handlers";
import { dmDetail, dmItem, dmRoomId } from "./test/dm-handlers";
import { message, reply, type TestMessage } from "./test/message-handlers";
import { createRenderWatch } from "./test/render-watch";
import {
  PERSONAL_FOLDERS,
  PERSONAL_ITEMS,
  channelPersonalItem,
  folderList as personalFolderList,
  itemList as personalItemList,
  personalId,
} from "./test/personal-space-handlers";
import { server } from "./test/server";
import {
  DISPLAY_PRIVATE,
  DISPLAY_SECRET,
  holdDisplayResponse,
  sectionOf,
  watchSidebarLinks,
} from "./test/channel-folder-display-harness";
import { channelItem } from "./test/channel-handlers";
import { respondManageWrites } from "./test/channel-admin-handlers";
import { threadItem } from "./test/thread-handlers";
import { roomSummary } from "./test/unread-handlers";
import {
  disposeUserSwitchApps,
  renderUserSwitchApp,
} from "./test/user-switch-harness";

const USER_A = {
  id: "01JTEST284SESSA00000000001",
  displayName: "testuser_284_a",
  loginId: "testuser_284_a",
};
const USER_B = {
  id: "01JTEST284SESSB00000000001",
  displayName: "testuser_284_b",
  loginId: "testuser_284_b",
};
type TestUser = typeof USER_A;

const A_MARK = "[E2E_TEST]284A";
const B_MARK = "[E2E_TEST]284B";
const markOf = (user: TestUser) => (user === USER_A ? A_MARK : B_MARK);

const CHANNEL_ID = "01JTEST284CHANA00000000001";
const PARENT_ID = message(1).id;
const DM_ROOM_ID = dmRoomId(1);
/** 未読の件数（A と B で違う値。読み上げの名前・本文の「未読 n件」で探す） */
const UNREAD = {
  notifications: { a: 73, b: 5 },
  room: { a: 74, b: 2 },
} as const;

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function sessionOf(user: TestUser, mustChangePassword = false) {
  return {
    user,
    permissions: [],
    mustChangePassword,
    reauthenticatedAt: null,
  };
}

/**
 * 模擬のサーバー。いまの利用者（user）に合わせて、その利用者のデータを返す（user が null なら 401）。
 * hold を置くと、セッション以外の応答をその Promise が解けるまで保留する。sessionHold はセッションの取得だけを保留する。
 * セッションの取得は、要求を受けた時点の利用者（その時点の Cookie に当たる）を覚え、保留が解けたときにその利用者を返す（sessionServed に記録する）。
 */
type World = {
  user: TestUser | null;
  mustChangePassword: boolean;
  hold: Promise<void> | null;
  sessionHold: Promise<void> | null;
  /** 返したセッションの応答（保留したかどうかと、返した利用者） */
  sessionServed: { held: boolean; userId: string | null }[];
  /** 保留中のセッションの取得の数 */
  sessionHeld: number;
  /** 届いた要求のパス（セッションを除く） */
  requests: string[];
};

function unauthenticated() {
  return HttpResponse.json(
    { code: "UNAUTHENTICATED", message: "ログインしてください" },
    { status: 401 },
  );
}

function roomMessage(user: TestUser): TestMessage {
  return message(1, {
    body: `${markOf(user)}の本文`,
    roomId: CHANNEL_ID,
    replyCount: 1,
    author: { id: user.id, displayName: user.displayName },
  });
}

function respondWorld(initialUser: TestUser | null): World {
  const world: World = {
    user: initialUser,
    mustChangePassword: false,
    hold: null,
    sessionHold: null,
    sessionServed: [],
    sessionHeld: 0,
    requests: [],
  };
  // ログイン画面の部品（サーバーの状態・初回セットアップへのリンク）の応答
  respondPublicStatus();
  /** セッション以外の応答の共通：記録し、保留があれば待ち、いまの利用者のデータを作る */
  const serve =
    (
      make: (user: TestUser, params: Record<string, string>) => unknown,
    ): HttpResponseResolver =>
    async ({ request, params }) => {
      world.requests.push(new URL(request.url).pathname);
      const hold = world.hold;
      if (hold !== null) await hold;
      const user = world.user;
      if (user === null) return unauthenticated();
      const plain = Object.fromEntries(
        Object.entries(params).map(([key, value]) => [key, String(value)]),
      );
      const body = make(user, plain);
      if (body === null) return new HttpResponse(null, { status: 204 });
      return HttpResponse.json(body);
    };

  server.use(
    http.get("/api/auth/session", async () => {
      // 要求を受けた時点の利用者と保留を覚える（後から world を替えても、この要求の応答は変わらない）
      const user = world.user;
      const hold = world.sessionHold;
      if (hold !== null) {
        world.sessionHeld += 1;
        await hold;
        world.sessionHeld -= 1;
      }
      world.sessionServed.push({
        held: hold !== null,
        userId: user?.id ?? null,
      });
      if (user === null) return unauthenticated();
      return HttpResponse.json(sessionOf(user, world.mustChangePassword));
    }),
    http.get(
      "/api/channels",
      serve((user) => ({
        items: [
          {
            id: CHANNEL_ID,
            roomId: CHANNEL_ID,
            name: `${markOf(user)}の部屋`,
            visibility: "public",
            departmentId: null,
            departmentName: null,
            joined: true,
          },
        ],
        nextCursor: null,
      })),
    ),
    http.get(
      "/api/channels/:channelId",
      serve((user, params) => ({
        id: params.channelId,
        roomId: params.channelId,
        name: `${markOf(user)}の部屋`,
        description: `${markOf(user)}の説明`,
        visibility: "public",
        departmentId: null,
        isCaseChannel: false,
        moderation: null,
        caseId: null,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        readOnly: false,
        archived: false,
        joined: true,
        canPost: true,
        memberCount: 1,
        members: [{ id: user.id, displayName: user.displayName }],
      })),
    ),
    http.get("/api/rooms/:roomId/messages", async (info) => {
      const after = new URL(info.request.url).searchParams.get("after");
      return serve((user) =>
        after === null
          ? { items: [roomMessage(user)], nextCursor: null, hasMore: false }
          : { items: [], nextCursor: null, hasMore: false },
      )(info);
    }),
    http.put(
      "/api/rooms/:roomId/read-position",
      serve(() => null),
    ),
    http.get("/api/messages/:messageId/replies", async (info) => {
      const after = new URL(info.request.url).searchParams.get("after");
      return serve((user) => {
        const parent = roomMessage(user);
        const replies =
          after === null
            ? [
                reply(parent, 1, {
                  body: `${markOf(user)}の返信`,
                  author: { id: user.id, displayName: user.displayName },
                }),
              ]
            : [];
        return {
          items: replies,
          nextCursor: null,
          hasMore: false,
          parent,
          replyBlockedReason: null,
          caseRoom: false,
          caseId: null,
          joined: true,
          roomWritable: true,
        };
      })(info);
    }),
    http.put(
      "/api/messages/:messageId/thread-read-position",
      serve(() => null),
    ),
    http.get(
      "/api/me/threads",
      serve((user) => ({
        items: [
          threadItem(1, {
            parent: { body: `${markOf(user)}の親` },
            room: {
              kind: "channel",
              id: CHANNEL_ID,
              name: `${markOf(user)}の部屋`,
            },
          }),
        ],
        nextCursor: null,
      })),
    ),
    http.get(
      "/api/me/notifications/unread-count",
      serve((user) => ({
        count:
          user === USER_A ? UNREAD.notifications.a : UNREAD.notifications.b,
      })),
    ),
    http.get(
      "/api/me/notifications",
      serve(() => ({ items: [], nextCursor: null })),
    ),
    http.get(
      "/api/me/unread",
      serve((user) => ({
        items: [
          {
            roomId: CHANNEL_ID,
            count: user === USER_A ? UNREAD.room.a : UNREAD.room.b,
          },
        ],
        nextCursor: null,
      })),
    ),
    http.get(
      "/api/dms",
      serve((user) => ({
        items: [
          dmItem(1, {
            partner: {
              id: "01JTEST284DMPARTNER0000001",
              displayName: `${markOf(user)}の相手`,
              isActive: true,
              status: { kind: "available", returnAt: null },
            },
          }),
        ],
        nextCursor: null,
      })),
    ),
    http.get(
      "/api/dms/:roomId",
      serve((user) =>
        dmDetail(1, { partner: { displayName: `${markOf(user)}の相手` } }),
      ),
    ),
    http.get(
      "/api/me/profile",
      serve((user) => ({
        id: user.id,
        loginId: user.loginId,
        displayName: user.displayName,
        legalName: `${markOf(user)}の氏名`,
        avatarVersion: null,
        email: `${user.loginId}@example.com`,
        extension: null,
        jobTitle: `${markOf(user)}の役職`,
        department: null,
        status: { kind: "available", returnAt: null, message: null },
      })),
    ),
    http.get(
      "/api/channel-requests/mine",
      serve((user) => ({
        items: [
          {
            id: "01JTEST284CHREQ00000000001",
            departmentId: null,
            name: `${markOf(user)}の申請`,
            visibility: "public",
            status: "pending",
            rejectReason: null,
            createdAt: "2026-11-12T00:00:00.000Z",
            decidedAt: null,
            channelId: null,
          },
        ],
        nextCursor: null,
      })),
    ),
    http.post("/api/auth/login", async ({ request }) => {
      const { loginId } = (await request.json()) as { loginId: string };
      const user = [USER_A, USER_B].find((u) => u.loginId === loginId);
      if (user === undefined)
        return HttpResponse.json(
          {
            code: "INVALID_CREDENTIALS",
            message: "ユーザーIDまたはパスワードが違います",
          },
          { status: 401 },
        );
      world.user = user;
      return HttpResponse.json(sessionOf(user, world.mustChangePassword));
    }),
  );
  return world;
}

/** userEvent.type は [ をキーの指定として読むため、文字として入力するときは [[ に逃がす */
const literal = (text: string) => text.replaceAll("[", "[[");

/** 本文か読み上げの名前（aria-label）に出ているか */
function shows(text: string): boolean {
  if (document.body.textContent?.includes(text)) return true;
  return [...document.querySelectorAll("[aria-label]")].some((element) =>
    element.getAttribute("aria-label")?.includes(text),
  );
}

type App = ReturnType<typeof renderUserSwitchApp>;
type Route = "direct" | "remove-then-set" | "refetch";

/** world を B にし、B の応答を gate で保留してから、指定の経路でセッションを B に替える */
async function switchToB(
  app: App,
  world: World,
  route: Route,
  gate: ReturnType<typeof deferred>,
) {
  world.user = USER_B;
  world.hold = gate.promise;
  if (route === "direct") {
    act(() => {
      app.client.setQueryData(authKeys.session, sessionOf(USER_B));
    });
  } else if (route === "remove-then-set") {
    act(() => {
      app.client.removeQueries({ queryKey: authKeys.session, exact: true });
      app.client.setQueryData(authKeys.session, sessionOf(USER_B));
    });
  } else {
    await act(async () => {
      await app.client.refetchQueries({
        queryKey: authKeys.session,
        exact: true,
      });
    });
  }
}

/** 枠（main）が出て、A のデータが出るまで待つ */
async function findMainWith(text: string) {
  await waitFor(() => expect(shows(text)).toBe(true));
  return screen.getByRole("main");
}

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
beforeEach(() => {
  // #298：差し替えの vi.fn の呼び出しの記録を、前のテストから持ち越さない
  vi.mocked(requestUserSwitchReload).mockClear();
});
afterEach(() => {
  disposeUserSwitchApps();
  stubs.restore();
});

describe("#284 T24: 描画の見張り（render-watch）の検出力", () => {
  it("#284（T24）: A の文字列を一度だけ描画し、次の描画で消す誤った部品は、記録が1件以上になる（最後の画面には A がない）", () => {
    const watch = createRenderWatch([A_MARK]);
    let setShow!: (show: boolean) => void;
    function Wrong() {
      const [show, set] = useState(false);
      setShow = set;
      return <p>{show ? `${A_MARK}の本文` : `${B_MARK}の本文`}</p>;
    }
    render(
      <watch.Watch>
        <Wrong />
      </watch.Watch>,
    );
    watch.arm();
    act(() => setShow(true));
    act(() => setShow(false));
    expect(shows(A_MARK)).toBe(false);
    expect(watch.hits.length).toBeGreaterThanOrEqual(1);
  });

  it("#284（T24）: 入力欄の value に A の文字列を一度だけ入れる誤った部品も、記録が1件以上になる", () => {
    const watch = createRenderWatch([A_MARK]);
    let setValue!: (value: string) => void;
    function WrongInput() {
      const [value, set] = useState("");
      setValue = set;
      return (
        <input aria-label="返信" value={value} onChange={() => undefined} />
      );
    }
    render(
      <watch.Watch>
        <WrongInput />
      </watch.Watch>,
    );
    watch.arm();
    act(() => setValue(`${A_MARK}の下書き`));
    act(() => setValue(""));
    expect(watch.hits.some((hit) => hit.where === "input")).toBe(true);
  });

  it("#284（T24）: 見張りに近い部品は再描画されず、深い子の部品だけが一度 A を表示する誤った見本も、記録が1件以上になる", () => {
    const watch = createRenderWatch([A_MARK]);
    let current = `${B_MARK}の本文`;
    const listeners = new Set<() => void>();
    const store = {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      get: () => current,
      set: (next: string) => {
        current = next;
        for (const listener of listeners) listener();
      },
    };
    let shallowRenders = 0;
    function DeepChild() {
      const text = useSyncExternalStore(store.subscribe, store.get);
      return <p>{text}</p>;
    }
    const Shallow = memo(function Shallow() {
      shallowRenders += 1;
      return (
        <section>
          <div>
            <DeepChild />
          </div>
        </section>
      );
    });
    render(
      <watch.Watch>
        <Shallow />
      </watch.Watch>,
    );
    const shallowBefore = shallowRenders;
    watch.arm();
    act(() => store.set(`${A_MARK}の本文`));
    act(() => store.set(`${B_MARK}の本文`));
    expect(shallowRenders).toBe(shallowBefore);
    expect(watch.hits.length).toBeGreaterThanOrEqual(1);
  });

  it("#284（T24）: B の内容だけを描画する部品では、確定があっても記録は0件", () => {
    const watch = createRenderWatch([A_MARK]);
    let setCount!: (count: number) => void;
    function Right() {
      const [count, set] = useState(0);
      setCount = set;
      return <p>{`${B_MARK}の本文${count}`}</p>;
    }
    render(
      <watch.Watch>
        <Right />
      </watch.Watch>,
    );
    watch.arm();
    act(() => setCount(1));
    expect(watch.commits()).toBeGreaterThanOrEqual(1);
    expect(watch.hits).toEqual([]);
  });
});

describe("#284 AC-1（T10）: スレッドを開いたチャンネルで、A から B に替わる", () => {
  it.each([
    { route: "direct" as const, label: "(i) 直接の上書き" },
    { route: "remove-then-set" as const, label: "(ii) 捨ててから入れる" },
    { route: "refetch" as const, label: "(iii) 実際の取り直し" },
  ])(
    "#284 AC-1（T10）$label: URL の ?thread= は保たれ、B の応答の保留の間と後に、A の本文・返信・返信の入力がどの確定にも出ない",
    async ({ route }) => {
      const world = respondWorld(USER_A);
      const gate = deferred();
      const app = renderUserSwitchApp(
        `/channels/${CHANNEL_ID}?thread=${PARENT_ID}`,
        { needles: [A_MARK] },
      );
      const main = await findMainWith(`${A_MARK}の返信`);
      const pane = within(main).getByRole("region", { name: "スレッド" });
      await app.user.type(
        await within(pane).findByRole("textbox", { name: "返信" }),
        literal(`${A_MARK}の返信の下書き`),
      );

      app.watch.arm();
      const before = world.requests.length;
      await switchToB(app, world, route, gate);
      expect(app.watch.hits).toEqual([]);
      await waitFor(() =>
        expect(world.requests.length).toBeGreaterThan(before),
      );
      expect(app.watch.hits).toEqual([]);

      gate.release();
      await waitFor(() => expect(shows(`${B_MARK}の返信`)).toBe(true));
      expect(app.router.state.location.search).toContain(`thread=${PARENT_ID}`);
      expect(app.watch.commits()).toBeGreaterThan(0);
      expect(app.watch.hits).toEqual([]);
    },
  );
});

describe("#481 AC-3: 利用者を切り替えた画面の依頼", () => {
  it.each([false, true])(
    "#481 AC-3: 詳細の取得中=%s でも別の利用者には印と中身を出さない",
    async (pending) => {
      const world = respondWorld(USER_A);
      const oldRequest = deferred();
      const switched = deferred();
      const mark = "編集が依頼されています";
      const reason = "[UNIT_TEST_481]切り替え前の依頼の理由";
      const requester = "testuser_481_before_switch";
      let reads = 0;
      server.use(
        http.get(`/api/rooms/${CHANNEL_ID}/change-request-marks`, () =>
          HttpResponse.json({
            items:
              world.user === USER_A
                ? [{ messageId: PARENT_ID, kind: "edit" }]
                : [],
            nextCursor: null,
          }),
        ),
        http.get(`/api/messages/${PARENT_ID}/change-requests`, async () => {
          reads += 1;
          if (pending) await oldRequest.promise;
          return HttpResponse.json({
            items: [
              {
                id: "01JTEST0000000000000000481",
                kind: "edit",
                reason,
                requestedBy: { id: USER_A.id, displayName: requester },
                createdAt: "2026-12-09T00:00:00.000Z",
              },
            ],
          });
        }),
      );
      const app = renderUserSwitchApp(
        `/channels/${CHANNEL_ID}?thread=${PARENT_ID}`,
        { needles: [reason, requester, mark] },
      );
      try {
        const pane = within(
          await screen.findByRole("region", { name: "スレッド" }),
        );
        await app.user.click(await pane.findByRole("button", { name: mark }));
        await waitFor(() => expect(reads).toBe(1));
        if (!pending) await pane.findByText(reason);
        app.watch.arm();
        await switchToB(app, world, "direct", switched);
        await act(async () => {
          oldRequest.release();
          switched.release();
        });
        await findMainWith(`${B_MARK}の返信`);
        expect(app.watch.hits).toEqual([]);
        expect(
          app.client.getQueryCache().findAll({
            queryKey: ["change-request-detail", CHANNEL_ID, PARENT_ID],
          }),
        ).toEqual([]);
      } finally {
        oldRequest.release();
        switched.release();
      }
    },
  );
});

it("#482 AC-1: 利用者が替わると緊急削除の理由・申請者・取消の確認を破棄する", async () => {
  const world = respondWorld(USER_A);
  const switched = deferred();
  const mark = "緊急削除が申請中です";
  const reason = "[UNIT_TEST_482] 切り替え前の申請の理由";
  const requester = "testuser_482_before_switch";
  const confirmation = "この申請を取り消しますか？";
  server.use(
    http.get(`/api/rooms/${CHANNEL_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items:
          world.user === USER_A
            ? [{ messageId: PARENT_ID, kind: "emergency_deletion" }]
            : [],
        nextCursor: null,
      }),
    ),
    http.get("/api/emergency-deletion-requests", () =>
      HttpResponse.json({
        items: [
          {
            id: "01JTEST0000000000000000482",
            status: "pending",
            reason,
            requestedBy: { id: USER_A.id, displayName: requester },
            createdAt: "2026-12-09T00:00:00.000Z",
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  const app = renderUserSwitchApp(
    `/channels/${CHANNEL_ID}?thread=${PARENT_ID}`,
    {
      needles: [reason, requester, confirmation],
    },
  );
  try {
    const pane = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    await app.user.click(await pane.findByRole("button", { name: mark }));
    await pane.findByText(reason);
    await app.user.click(pane.getByRole("button", { name: "申請を取り消す" }));
    expect(pane.getByText(confirmation)).toBeDefined();
    app.watch.arm();
    await switchToB(app, world, "direct", switched);
    await act(() => switched.release());
    await findMainWith(`${B_MARK}の返信`);
    expect(app.watch.hits).toEqual([]);
    expect(
      app.client
        .getQueryCache()
        .findAll({ queryKey: ["emergency-deletion-detail"] }),
    ).toEqual([]);
  } finally {
    switched.release();
  }
});

describe("#284 AC-1（T25）: 遅れた通知が届く前の描画", () => {
  it("#284 AC-1（T25）: セッションを B で上書きした同じ同期の区間の確定で、A の枠（A の名前）のまま子だけが B になる確定がなく、A の表示もない", async () => {
    const world = respondWorld(USER_A);
    const gate = deferred();
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [A_MARK, USER_A.displayName],
    });
    await findMainWith(`${A_MARK}の本文`);
    // 見張りの文字列が、切り替えの前には実際に出ていること（検出の前提）
    await waitFor(() => expect(shows(USER_A.displayName)).toBe(true));

    world.user = USER_B;
    world.hold = gate.promise;
    app.watch.arm();
    const commitsBefore = app.watch.commits();
    act(() => {
      app.client.setQueryData(authKeys.session, sessionOf(USER_B));
    });
    // 同期の区間（act の中）で、少なくとも1回は確定している
    expect(app.watch.commits()).toBeGreaterThan(commitsBefore);
    expect(app.watch.hits).toEqual([]);
    // #298：別の利用者に替わった時点で、読み込み直しが1回求められる
    expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);

    gate.release();
    await waitFor(() => expect(shows(`${B_MARK}の本文`)).toBe(true));
    expect(app.watch.hits).toEqual([]);
  });
});

describe("#284 AC-1（T11）: 入力中・離れる前の確認が有効なまま、A から B に替わる", () => {
  it("#284 AC-1（T11）: 切り替えの前は確認が出る。B に替えた後は、A の下書きが入力欄に出ず、離れるときの確認も残らない", async () => {
    const world = respondWorld(USER_A);
    const gate = deferred();
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [A_MARK],
    });
    const main = await findMainWith(`${A_MARK}の本文`);
    await app.user.type(
      within(main).getByRole("textbox", { name: "メッセージ" }),
      literal(`${A_MARK}の下書き`),
    );
    // 枠の働きの確認：離れようとすると確認が出る
    await app.user.click(
      within(
        screen.getByRole("navigation", { name: "メインメニュー" }),
      ).getByRole("link", { name: "チャンネルを探す" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "入力した内容は失われます",
    });
    await app.user.click(
      within(confirm).getByRole("button", { name: "編集を続ける" }),
    );
    expect(app.router.state.location.pathname).toBe(`/channels/${CHANNEL_ID}`);

    app.watch.arm();
    await switchToB(app, world, "direct", gate);
    expect(app.watch.hits).toEqual([]);
    // #298：別の利用者に替わった時点で、読み込み直しが1回求められる
    expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);
    gate.release();
    await waitFor(() => expect(shows(`${B_MARK}の本文`)).toBe(true));
    expect(app.watch.hits).toEqual([]);

    // A の確認が残っていない：離れても確認を出さずに移る
    await app.user.click(
      within(
        screen.getByRole("navigation", { name: "メインメニュー" }),
      ).getByRole("link", { name: "チャンネルを探す" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/channels"),
    );
    expect(
      screen.queryByRole("dialog", { name: "入力した内容は失われます" }),
    ).toBeNull();
    expect(app.watch.hits).toEqual([]);
  });
});

describe("#284 AC-1（T12）: 各画面で A から B に替わる", () => {
  it.each([
    {
      name: "スレッド一覧",
      path: "/threads",
      aText: `${A_MARK}の親`,
      bText: `${B_MARK}の親`,
      extra: [] as string[],
    },
    {
      name: "通知（ヘッダーの未読数）",
      path: "/notifications",
      aText: `未読 ${UNREAD.notifications.a}件`,
      bText: `未読 ${UNREAD.notifications.b}件`,
      extra: [`未読 ${UNREAD.notifications.a}件`],
    },
    {
      name: "チャンネル一覧（サイドバーの未読数）",
      path: "/channels",
      aText: `未読 ${UNREAD.room.a}件`,
      bText: `未読 ${UNREAD.room.b}件`,
      extra: [`未読 ${UNREAD.room.a}件`],
    },
    {
      name: "DM の一覧",
      path: "/dms",
      aText: `${A_MARK}の相手`,
      bText: `${B_MARK}の相手`,
      extra: [] as string[],
    },
    {
      name: "DM",
      path: `/dms/${DM_ROOM_ID}`,
      aText: `${A_MARK}の相手`,
      bText: `${B_MARK}の相手`,
      extra: [] as string[],
    },
    {
      name: "プロフィール",
      path: "/profile",
      aText: `${A_MARK}の氏名`,
      bText: `${B_MARK}の氏名`,
      extra: [] as string[],
    },
    {
      name: "チャンネル作成の申請",
      path: "/channel-requests",
      aText: `${A_MARK}の申請`,
      bText: `${B_MARK}の申請`,
      extra: [] as string[],
    },
  ])(
    "#284 AC-1（T12）$name（$path）: B の応答を待つ間も後も、A の内容がどの確定にも出ず、応答の後は B だけを出す",
    async ({ path, aText, bText, extra }) => {
      const world = respondWorld(USER_A);
      const gate = deferred();
      const app = renderUserSwitchApp(path, { needles: [A_MARK, ...extra] });
      await findMainWith(aText);

      app.watch.arm();
      const before = world.requests.length;
      await switchToB(app, world, "direct", gate);
      expect(app.watch.hits).toEqual([]);
      await waitFor(() =>
        expect(world.requests.length).toBeGreaterThan(before),
      );
      expect(app.watch.hits).toEqual([]);

      gate.release();
      await waitFor(() => expect(shows(bText)).toBe(true));
      expect(shows(aText)).toBe(false);
      expect(app.watch.hits).toEqual([]);
    },
  );
});

it("#505 C-240-2: S-35 で取得に失敗した後に利用者を切り替えても、前の利用者の親を描かない", async () => {
  const world = respondWorld(USER_A);
  const app = renderUserSwitchApp("/threads", { needles: [`${A_MARK}の親`] });
  await findMainWith(`${A_MARK}の親`);
  server.use(
    http.get("/api/me/threads", () =>
      world.user === USER_A
        ? HttpResponse.json(
            { code: "TEST_ERROR", message: "[UNIT_TEST_505]一覧取得に失敗" },
            { status: 500 },
          )
        : undefined,
    ),
  );
  await act(() =>
    app.client.refetchQueries({ queryKey: ["threads", "list"], exact: true }),
  );
  await screen.findByText("[UNIT_TEST_505]一覧取得に失敗");
  expect(shows(`${A_MARK}の親`)).toBe(false);
  const gate = deferred();
  app.watch.arm();
  try {
    await switchToB(app, world, "direct", gate);
    expect(shows(`${A_MARK}の親`)).toBe(false);
    gate.release();
    await waitFor(() => expect(shows(`${B_MARK}の親`)).toBe(true));
    expect(app.watch.commits()).toBeGreaterThan(0);
    expect(app.watch.hits).toEqual([]);
  } finally {
    gate.release();
  }
});

it("#505 C-240-5: A の DM の閲覧拒否後に B へ替えても、A の相手と本文を描かない", async () => {
  const world = respondWorld(USER_A);
  const app = renderUserSwitchApp(`/dms/${DM_ROOM_ID}`, { needles: [A_MARK] });
  await findMainWith(`${A_MARK}の相手`);
  server.use(
    http.get(`/api/dms/${DM_ROOM_ID}`, () =>
      world.user === USER_A
        ? HttpResponse.json(
            { code: "NOT_FOUND", message: "[UNIT_TEST] 閲覧拒否" },
            { status: 404 },
          )
        : undefined,
    ),
    http.get("/api/dms", () =>
      world.user === USER_A
        ? HttpResponse.json({ items: [], nextCursor: null })
        : undefined,
    ),
  );
  await act(() =>
    app.client.refetchQueries({
      queryKey: ["dms", "detail", DM_ROOM_ID],
      exact: true,
    }),
  );
  const notice = await screen.findByText(
    "この DM を表示できなくなったため、DM の一覧に移りました",
  );
  expect(notice.textContent).not.toContain(A_MARK);
  const gate = deferred();
  app.watch.arm();
  try {
    await switchToB(app, world, "direct", gate);
    gate.release();
    await findMainWith(`${B_MARK}の相手`);
    expect(app.watch.commits()).toBeGreaterThan(0);
    expect(app.watch.hits).toEqual([]);
  } finally {
    gate.release();
  }
});

it("#505 C-240-5: A が見つけられなかったチャンネルでも、B が閲覧できるなら同じURLで中身を出す", async () => {
  const world = respondWorld(USER_A);
  server.use(
    http.get(`/api/channels/${CHANNEL_ID}`, () =>
      world.user === USER_A
        ? HttpResponse.json(
            { code: "NOT_FOUND", message: "[UNIT_TEST] 閲覧拒否" },
            { status: 404 },
          )
        : undefined,
    ),
  );
  const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
    needles: [A_MARK],
  });
  await screen.findByText("チャンネルが見つかりません");
  const gate = deferred();
  app.watch.arm();
  try {
    await switchToB(app, world, "direct", gate);
    gate.release();
    await findMainWith(`${B_MARK}の本文`);
    expect(screen.queryByText("チャンネルが見つかりません")).toBeNull();
    expect(app.watch.hits).toEqual([]);
  } finally {
    gate.release();
  }
});

it.each([
  { screenName: "S-05", path: `/channels/${CHANNEL_ID}?thread=${PARENT_ID}` },
  { screenName: "S-35", path: `/threads?thread=${PARENT_ID}` },
])(
  "#505 C-240-5: $screenName でスレッドが見つからない A から B に替わると、拒否を持ち越さず同じURLで中身を出す",
  async ({ path }) => {
    const world = respondWorld(USER_A);
    server.use(
      http.get(`/api/messages/${PARENT_ID}/replies`, () =>
        world.user === USER_A
          ? HttpResponse.json(
              { code: "NOT_FOUND", message: "[UNIT_TEST] 閲覧拒否" },
              { status: 404 },
            )
          : undefined,
      ),
    );
    const app = renderUserSwitchApp(path, { needles: [A_MARK] });
    await screen.findByText("スレッドが見つかりません");
    const gate = deferred();
    try {
      await switchToB(app, world, "direct", gate);
      gate.release();
      const pane = within(
        await screen.findByRole("region", { name: "スレッド" }),
      );
      expect(await pane.findByText(`${B_MARK}の返信`)).toBeTruthy();
      expect(pane.queryByText("スレッドが見つかりません")).toBeNull();
    } finally {
      gate.release();
    }
  },
);

it.each(["取得済み", "失敗中"] as const)(
  "#505 レビュー3: %s の S-05 で利用者が替わっても前の編集・本文・添付を描かない",
  async (phase) => {
    const world = respondWorld(USER_A);
    const attachment = `${A_MARK}添付.pdf`;
    const original = roomMessage(USER_A);
    const draft = `${A_MARK}編集の入力`;
    let fail = false;
    server.use(
      http.get(`/api/rooms/${CHANNEL_ID}/messages`, () => {
        if (world.user !== USER_A) return undefined;
        if (fail)
          return HttpResponse.json(
            { code: "TEST_ERROR", message: "[UNIT_TEST_505]本文取得に失敗" },
            { status: 500 },
          );
        return HttpResponse.json({
          items: [
            {
              ...original,
              attachments: [
                {
                  id: uploadedId(505),
                  name: attachment,
                  kind: "document",
                  contentType: "application/pdf",
                  size: 10,
                },
              ],
            },
          ],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [A_MARK],
    });
    const row = (await screen.findByText(original.body ?? "")).closest("li");
    if (row === null) throw new Error("投稿の行がありません");
    expect(within(row).getByRole("link", { name: attachment })).toBeTruthy();
    await app.user.click(
      await within(row).findByRole("button", { name: "編集" }),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "メッセージの編集" }),
      { target: { value: draft } },
    );
    if (phase === "失敗中") {
      fail = true;
      await act(() =>
        app.client.refetchQueries({
          queryKey: ["messages", "room", CHANNEL_ID],
          exact: true,
        }),
      );
      await screen.findByText("[UNIT_TEST_505]本文取得に失敗");
    }
    expect(screen.getByDisplayValue(draft)).toBeTruthy();
    const gate = deferred();
    app.watch.arm();
    try {
      await switchToB(app, world, "direct", gate);
      expect(screen.queryByDisplayValue(draft)).toBeNull();
      expect(screen.queryByRole("link", { name: attachment })).toBeNull();
      gate.release();
      await screen.findByText(`${B_MARK}の本文`);
      expect(
        screen.queryByRole("textbox", { name: "メッセージの編集" }),
      ).toBeNull();
      expect(app.watch.commits()).toBeGreaterThan(0);
      expect(app.watch.hits).toEqual([]);
    } finally {
      gate.release();
    }
  },
);

/** 通常の API を 401 にして、401 の共通の処理で /login へ移す */
async function expireSession(app: App, world: World) {
  world.user = null;
  await act(async () => {
    await app.client.invalidateQueries({
      predicate: (query) => query.queryKey[0] !== authKeys.session[0],
    });
  });
  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/login"),
  );
  await screen.findByLabelText("ユーザーID");
}

async function logIn(app: App, user: TestUser) {
  await app.user.type(screen.getByLabelText("ユーザーID"), user.loginId);
  await app.user.type(screen.getByLabelText("パスワード"), TEST_PASSWORD);
  await app.user.click(screen.getByRole("button", { name: "ログイン" }));
}

describe("#284 AC-1（T13）: 401 の後に、別の利用者がログインする", () => {
  it("#284 AC-1（T13）: A の画面で通常の API が 401 になり /login へ移った後、B でログインしても、A の内容がどの確定にも出ない", async () => {
    const world = respondWorld(USER_A);
    const gate = deferred();
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [A_MARK],
    });
    await findMainWith(`${A_MARK}の本文`);

    await expireSession(app, world);
    world.hold = gate.promise;
    app.watch.arm();
    await logIn(app, USER_B);
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    expect(app.watch.hits).toEqual([]);
    // #298：401 の後でも、文書の利用者 A と違う B がログインしたら、読み込み直しが1回求められる（ログインの後の移動と重なっても1回）
    expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);

    gate.release();
    await waitFor(() => expect(shows(`${B_MARK}の部屋`)).toBe(true));
    expect(app.watch.hits).toEqual([]);
  });
});

describe("#284 AC-1（T22）: 初回のパスワード変更の画面で、A から B に替わる", () => {
  it("#284 AC-1（T22）: A が全欄に入力して表示に切り替えた後、変更が必要な B に替わると、パスワードの欄が全部空で、表示の切り替えも初期に戻る", async () => {
    const world = respondWorld(USER_A);
    world.mustChangePassword = true;
    const A_PASSWORD = "TestPass284A!";
    const app = renderUserSwitchApp("/", { needles: [A_PASSWORD] });
    const current = await screen.findByLabelText("現在のパスワード");
    await app.user.type(current, A_PASSWORD);
    await app.user.type(
      screen.getByLabelText("新しいパスワード"),
      `${A_PASSWORD}new`,
    );
    await app.user.type(
      screen.getByLabelText("新しいパスワード（確認）"),
      `${A_PASSWORD}new`,
    );
    for (const toggle of screen.getAllByRole("button", {
      name: "パスワードを表示",
    }))
      await app.user.click(toggle);
    expect(
      screen.getAllByRole("button", { name: "パスワードを隠す" }),
    ).toHaveLength(3);

    world.user = USER_B;
    app.watch.arm();
    act(() => {
      app.client.setQueryData(authKeys.session, sessionOf(USER_B, true));
    });
    // #298：別の利用者に替わった時点で、読み込み直しが1回求められる
    expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(
        (screen.getByLabelText("現在のパスワード") as HTMLInputElement).value,
      ).toBe(""),
    );
    for (const label of [
      "現在のパスワード",
      "新しいパスワード",
      "新しいパスワード（確認）",
    ]) {
      const field = screen.getByLabelText(label);
      if (!(field instanceof HTMLInputElement))
        throw new Error(`${label}の欄が input ではありません`);
      expect(field.value).toBe("");
      expect(field.type).toBe("password");
    }
    expect(
      screen.getAllByRole("button", { name: "パスワードを表示" }),
    ).toHaveLength(3);
    expect(
      screen.queryByRole("button", { name: "パスワードを隠す" }),
    ).toBeNull();
    expect(app.watch.hits).toEqual([]);
  });
});

describe("#284 AC-1（T23）: ログイン画面で、A のセッションの取得が遅れて返る", () => {
  it("#284 AC-1（T23）: /login で A の GET /auth/session を保留したまま B でログインし、A の応答を後から返しても、B のまま。A の内容がどの確定にも出ない", async () => {
    const world = respondWorld(null);
    // 最初の取得（未ログインの確認）を返してから、A のセッションの取得を保留する
    const app = renderUserSwitchApp("/login", {
      needles: [A_MARK, USER_A.displayName],
    });
    await screen.findByLabelText("ユーザーID");
    const sessionGate = deferred();
    world.user = USER_A;
    world.sessionHold = sessionGate.promise;
    let aFetch: Promise<unknown> = Promise.resolve();
    act(() => {
      // 401 の処理でセッションのクエリは捨てられているため、取得そのものを始める（useSession と同じ取得の関数）
      aFetch = app.client
        .fetchQuery({ queryKey: authKeys.session, queryFn: fetchSession })
        .then(
          () => "settled",
          () => "settled",
        );
    });

    // 保留するのは、B のログインの前に出た A の取得だけ。ログインの後に出る取得は B を返す
    await waitFor(() => expect(world.sessionHeld).toBe(1));
    world.sessionHold = null;

    app.watch.arm();
    // ログインの応答（POST /auth/login）は保留しない。world.user は B になる
    await logIn(app, USER_B);
    await waitFor(() => expect(shows(USER_B.displayName)).toBe(true));

    // 保留した A の取得を解放する。この要求は B のログインの前に出たので、A を返す
    sessionGate.release();
    await act(async () => {
      await aFetch;
    });
    // 古い取得の応答が、実際に A を返して解放されたこと（取り消さない誤った実装なら、この A がキャッシュに入る）
    await waitFor(() =>
      expect(world.sessionServed).toContainEqual({
        held: true,
        userId: USER_A.id,
      }),
    );

    await waitFor(() =>
      expect(
        app.client
          .getQueryCache()
          .find({ queryKey: authKeys.session, exact: true })?.state.fetchStatus,
      ).toBe("idle"),
    );
    expect(
      (
        app.client.getQueryData(authKeys.session) as ReturnType<
          typeof sessionOf
        >
      ).user.id,
    ).toBe(USER_B.id);
    expect(shows(USER_B.displayName)).toBe(true);
    expect(app.watch.hits).toEqual([]);
  });
});

describe("#284 AC-2（T14・T15）: 同じ利用者（A）の再ログイン", () => {
  it("#284 AC-2（T14）: 401 の後に A で再ログインすると、取り直しを保留している間も、前の一覧（サイドバーの参加中のチャンネル）が出る", async () => {
    const world = respondWorld(USER_A);
    const gate = deferred();
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    await findMainWith(`${A_MARK}の部屋`);

    await expireSession(app, world);
    world.hold = gate.promise;
    const before = world.requests.length;
    await logIn(app, USER_A);
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    await waitFor(() => expect(world.requests.length).toBeGreaterThan(before));
    const menu = await screen.findByRole("navigation", {
      name: "メインメニュー",
    });
    expect(
      within(menu).getByRole("link", {
        name: (name) => name.includes(`${A_MARK}の部屋`),
      }),
    ).toBeTruthy();
    gate.release();
  });

  it("#284 AC-2（T15）: /channels/:id で A が入力した後、401 → A で再ログインして同じチャンネルへ戻ると、端末の下書きが戻る", async () => {
    const world = respondWorld(USER_A);
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    const main = await findMainWith(`${A_MARK}の本文`);
    await app.user.type(
      within(main).getByRole("textbox", { name: "メッセージ" }),
      literal(`${A_MARK}の下書き`),
    );

    await expireSession(app, world);
    await logIn(app, USER_A);
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    await act(async () => {
      await app.router.navigate(`/channels/${CHANNEL_ID}`);
    });

    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", { name: "メッセージ" }) as
            HTMLTextAreaElement | HTMLInputElement
        ).value,
      ).toBe(`${A_MARK}の下書き`),
    );
  });
});

describe("#298 AC-4（計画 8-1 の AC-4 (ii)・(iii)）: 401 の後のログインと、切り替えの読み込み直しの回数", () => {
  it("#298 AC-4 (ii)（0-2 AC-8）: 401 → A で再ログイン：読み込み直しは求めない（0回）", async () => {
    const world = respondWorld(USER_A);
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    await findMainWith(`${A_MARK}の部屋`);
    await expireSession(app, world);
    world.user = USER_A;
    await logIn(app, USER_A);
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    await waitFor(() =>
      expect(
        app.client.getQueryState(authKeys.session)?.fetchStatus ?? "idle",
      ).toBe("idle"),
    );
    expect(requestUserSwitchReload).not.toHaveBeenCalled();
  });

  it("#298 AC-4 (iii): 401 → B でログイン：読み込み直しを1回求める（同じ画面で続けて取り直しが起きても1回）", async () => {
    const world = respondWorld(USER_A);
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    await findMainWith(`${A_MARK}の部屋`);
    await expireSession(app, world);
    await logIn(app, USER_B);
    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    await waitFor(() => expect(shows(`${B_MARK}の部屋`)).toBe(true));
    await act(async () => {
      await app.client.refetchQueries({ queryKey: authKeys.session });
    });
    expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);
  });
});

describe("#418 2-7 AC-1・AC-3: FE-09 S-32 の利用者切り替え", () => {
  it.each([
    { label: "一般社員", permissions: [] },
    { label: "自部署のオーナー", permissions: [FOLDER_PERMISSION] },
  ])(
    "#418 2-7 AC-1・AC-3: S-32 全体管理者から$labelへ替わると、旧scope・ダイアログ・入力・非公開一覧がどの確定にも描かれない",
    async ({ permissions }) => {
      stubs.setDesktop(true);
      const world = respondWorld(USER_A);
      const gate = deferred();
      const adminFolderName = "[UNIT_TEST_418]管理者のフォルダ";
      const privateName = "[UNIT_TEST_418]管理者だけの非公開";
      const draft = "[UNIT_TEST_418]管理者の入力中";
      const ownerFolderName = "[UNIT_TEST_418]切替後の自部署";
      const needles = [
        adminFolderName,
        privateName,
        draft,
        OTHER_FOLDER_DEPARTMENT.name,
      ];
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            ...sessionOf(world.user ?? USER_B),
            permissions:
              world.user === USER_A
                ? [FOLDER_PERMISSION, "perm.workspace.create"]
                : permissions,
          }),
        ),
        http.get("/api/me/profile", async () => {
          const user = world.user ?? USER_B;
          if (user === USER_B) await gate.promise;
          return HttpResponse.json({
            ...user,
            legalName: "testuser_418_switch",
            avatarVersion: null,
            email: "testuser_418_switch@example.com",
            department: FOLDER_DEPARTMENT,
            jobTitle: null,
            extension: null,
            status: { kind: "available", returnAt: null, message: null },
          });
        }),
      );
      respondFolderDepartments();
      const reads = respondFolderLists({
        normal: async () => {
          if (world.user === USER_B) await gate.promise;
          return folderPage();
        },
        manage: async () => {
          if (world.user === USER_A)
            return folderPage([
              channelFolder(1, {
                name: adminFolderName,
                channels: [
                  folderChannel(1, {
                    name: privateName,
                    visibility: "private",
                    joined: false,
                  }),
                ],
              }),
            ]);
          await gate.promise;
          return folderPage([channelFolder(2, { name: ownerFolderName })]);
        },
      });
      const app = renderUserSwitchApp("/channel-folders?scope=company", {
        needles,
      });
      await screen.findByRole("region", {
        name: `フォルダ「${adminFolderName}」`,
      });
      await app.user.selectOptions(
        screen.getByLabelText("管理対象"),
        OTHER_FOLDER_DEPARTMENT.id,
      );
      await waitFor(() =>
        expect(
          reads
            .filter((url) => url.searchParams.get("view") === "manage")
            .at(-1)?.pathname,
        ).toBe(
          `/api/departments/${OTHER_FOLDER_DEPARTMENT.id}/channel-folders`,
        ),
      );
      await app.user.click(
        screen.getByRole("button", {
          name: `フォルダ「${adminFolderName}」の名前を変更`,
        }),
      );
      const dialog = await screen.findByRole("dialog", {
        name: `フォルダ「${adminFolderName}」の名前を変更`,
      });
      const input = within(dialog).getByRole<HTMLInputElement>("textbox", {
        name: "フォルダ名",
      });
      await app.user.clear(input);
      await app.user.type(input, literal(draft));
      expect(input.value).toBe(draft);
      expect(shows(privateName)).toBe(true);

      // 確定ごとの見張りに加え、同じ区間に追加後すぐ消えたノードも記録する。
      const addedOldContent: string[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (!(node instanceof Element)) continue;
            const fields = node.querySelectorAll("input, textarea");
            const values = [...fields].flatMap((field) =>
              field instanceof HTMLInputElement ||
              field instanceof HTMLTextAreaElement
                ? [field.value]
                : [],
            );
            if (
              node instanceof HTMLInputElement ||
              node instanceof HTMLTextAreaElement
            )
              values.push(node.value);
            const text = [
              node.textContent ?? "",
              ...values,
              node.getAttribute("aria-label") ?? "",
            ].join("\n");
            for (const needle of needles)
              if (text.includes(needle)) addedOldContent.push(needle);
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      try {
        world.user = USER_B;
        world.hold = gate.promise;
        app.watch.arm();
        act(() => {
          app.client.setQueryData(authKeys.session, {
            ...sessionOf(USER_B),
            permissions,
          });
        });
        expect(app.watch.hits).toEqual([]);
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);
        gate.release();
        if (permissions.length === 0) {
          await screen.findByRole("heading", {
            name: "ページが見つかりません",
          });
          expect(
            screen.queryByRole("heading", { name: "共通フォルダ" }),
          ).toBeNull();
          expect(
            screen.queryByRole("button", { name: "フォルダを作成" }),
          ).toBeNull();
          expect(
            screen.queryByRole("combobox", { name: "管理対象" }),
          ).toBeNull();
        } else {
          await screen.findByRole("region", {
            name: `フォルダ「${ownerFolderName}」`,
          });
          const scope = screen.getByRole("combobox", {
            name: "管理対象",
          });
          if (!(scope instanceof HTMLSelectElement))
            throw new Error("管理対象の欄が select ではありません");
          expect(scope.value).toBe(FOLDER_DEPARTMENT.id);
          expect(
            [...scope.options].map((option) => option.textContent),
          ).toEqual([FOLDER_DEPARTMENT.name]);
          expect(app.router.state.location.search).toContain(
            `scope=${FOLDER_DEPARTMENT.id}`,
          );
          await app.user.click(
            screen.getByRole("button", { name: "フォルダを作成" }),
          );
          const newDialog = await screen.findByRole("dialog", {
            name: "フォルダを作成",
          });
          expect(
            within(newDialog).getByRole<HTMLInputElement>("textbox", {
              name: "フォルダ名",
            }).value,
          ).toBe("");
        }
        await waitFor(() => expect(app.client.isFetching()).toBe(0));
        expect(app.watch.commits()).toBeGreaterThan(0);
        expect(app.watch.hits).toEqual([]);
        expect(addedOldContent).toEqual([]);
      } finally {
        gate.release();
        observer.disconnect();
      }
    },
  );
});

it.each(["direct", "remove-then-set", "refetch"] as const)(
  "#419 2-7 AC-3: FE-15 %sの利用者切り替えで前の自部署と参加中の非公開が次の利用者のどの確定にも出ない",
  async (route) => {
    stubs.setDesktop(true);
    const world = respondWorld(USER_A);
    const gate = deferred();
    const aDepartment = {
      id: FOLDER_DEPARTMENT.id,
      name: "[UNIT_TEST]切替前の部署",
    };
    const bDepartment = {
      id: OTHER_FOLDER_DEPARTMENT.id,
      name: "[UNIT_TEST]切替後の部署",
    };
    const aFolderName = "[UNIT_TEST]切替前のフォルダ";
    const bFolderName = "[UNIT_TEST]切替後のフォルダ";
    const needles = [
      aDepartment.name,
      aFolderName,
      DISPLAY_PRIVATE.name,
      DISPLAY_SECRET.name,
    ];
    server.use(
      http.get("/api/me/profile", async () => {
        const user = world.user ?? USER_B;
        if (user === USER_B) await gate.promise;
        return HttpResponse.json({
          ...user,
          legalName: "testuser_419_switch",
          avatarVersion: null,
          email: "testuser_419_switch@example.com",
          jobTitle: null,
          extension: null,
          department: user === USER_A ? aDepartment : bDepartment,
          status: { kind: "available", returnAt: null, message: null },
        });
      }),
    );
    const reads = respondFolderLists({
      normal: async () => {
        const user = world.user;
        if (user === USER_B) await gate.promise;
        return folderPage(
          [
            channelFolder(4191, {
              name: user === USER_A ? aFolderName : bFolderName,
              channels: user === USER_A ? [DISPLAY_PRIVATE] : [],
            }),
          ],
          [],
          { canManage: false },
        );
      },
      manage: () => folderPage([], [DISPLAY_SECRET]),
    });
    const app = renderUserSwitchApp("/", { needles });
    await screen.findByRole("link", { name: DISPLAY_PRIVATE.name });
    await within(
      screen.getByRole("navigation", { name: "メインメニュー" }),
    ).findByText(`自部署のチャンネル（${aDepartment.name}）`);
    await waitFor(() => expect(app.client.isFetching()).toBe(0));
    try {
      app.watch.arm();
      await switchToB(app, world, route, gate);
      expect(app.watch.hits).toEqual([]);
      expect(shows(DISPLAY_PRIVATE.name)).toBe(false);
      gate.release();
      await within(
        screen.getByRole("navigation", { name: "メインメニュー" }),
      ).findByText(`自部署のチャンネル（${bDepartment.name}）`);
      await within(
        screen.getByRole("navigation", { name: "メインメニュー" }),
      ).findByText(bFolderName);
      await waitFor(() => expect(app.client.isFetching()).toBe(0));
      expect(app.watch.commits()).toBeGreaterThan(0);
      expect(app.watch.hits).toEqual([]);
      expect(document.body.innerHTML).not.toContain(DISPLAY_PRIVATE.id);
      expect(
        reads.every((url) => url.searchParams.get("view") !== "manage"),
      ).toBe(true);
    } finally {
      gate.release();
    }
  },
);

it("#420 2-8 AC-4: S-33 の利用者が替わると他人の名前と登録を一度も描かない", async () => {
  stubs.setDesktop(true);
  const world = respondWorld(USER_A);
  const gate = deferred();
  const folderName = "[UNIT_TEST] 切り替え前だけのフォルダ";
  const itemName = "[UNIT_TEST] 切り替え前だけのチャンネル";
  server.use(
    http.get(PERSONAL_FOLDERS, async () => {
      if (world.user === USER_A)
        return personalFolderList(
          [{ id: personalId(37), name: folderName, itemCount: 0 }],
          1,
        );
      await gate.promise;
      return personalFolderList();
    }),
    http.get(PERSONAL_ITEMS, () =>
      personalItemList(
        world.user === USER_A ? [channelPersonalItem(itemName)] : [],
      ),
    ),
  );
  const app = renderUserSwitchApp("/personal-space", {
    needles: [folderName, itemName],
  });
  try {
    await screen.findByText(folderName, { exact: false });
    await screen.findByRole("link", { name: /切り替え前だけのチャンネル/ });
    app.watch.arm();
    await switchToB(app, world, "direct", gate);
    gate.release();
    await screen.findByText(/まだ登録したものがありません/);
    expect(app.watch.commits()).toBeGreaterThan(0);
    expect(app.watch.hits).toEqual([]);
    expect(shows(folderName)).toBe(false);
    expect(shows(itemName)).toBe(false);
  } finally {
    gate.release();
    await app.client.cancelQueries();
  }
});

it.each(["review", "mine"] as const)(
  "#482 AC-2: %s の取得済みの申請を利用者の切り替えと同時に破棄する",
  async (scope) => {
    const world = respondWorld(USER_A);
    const reason = "[UNIT_TEST_482] 切り替え前の申請理由";
    const rejectReason = "[UNIT_TEST_482] 切り替え前の却下理由";
    const createdAt = "2026-12-09T00:00:00.000Z";
    const gate = deferred();
    server.use(
      http.get("/api/auth/session", () => {
        const user = world.user;
        if (user === null) return unauthenticated();
        return HttpResponse.json({
          ...sessionOf(user),
          permissions:
            user === USER_A && scope === "review"
              ? ["perm.announcement.edit_delete"]
              : [],
        });
      }),
      http.get("/api/emergency-deletion-requests", async ({ request }) => {
        const requestedScope = new URL(request.url).searchParams.get("scope");
        if (world.user !== USER_A) {
          await gate.promise;
          return HttpResponse.json({
            scope: requestedScope,
            items: [],
            nextCursor: null,
          });
        }
        return HttpResponse.json({
          scope: requestedScope,
          nextCursor: null,
          items: [
            {
              id: "test_482_request_a",
              status: "rejected",
              reason,
              rejectReason,
              requestedBy: USER_A,
              decidedBy: USER_A,
              decidedAt: createdAt,
              createdAt,
              message: {
                id: PARENT_ID,
                channelId: CHANNEL_ID,
                channelName: "[UNIT_TEST_482] お知らせ",
                parentMessageId: null,
                author: USER_A,
                body: "[UNIT_TEST_482] 投稿",
                deleted: false,
              },
            },
          ],
        });
      }),
    );
    const app = renderUserSwitchApp(
      `/emergency-deletion-requests?status=rejected${scope === "mine" ? "&view=mine" : ""}`,
      { needles: [reason, rejectReason] },
    );
    try {
      await screen.findByText(rejectReason);
      const previous = app.client.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes(scope),
      })[0]?.queryKey;
      if (previous === undefined)
        throw new Error("切り替え前の申請一覧がありません");
      app.watch.arm();
      await switchToB(app, world, "direct", gate);
      gate.release();
      await screen.findByText("該当する申請はありません");
      expect(app.watch.hits).toEqual([]);
      expect(
        app.client.getQueryCache().findAll({ queryKey: previous, exact: true }),
      ).toHaveLength(0);
    } finally {
      gate.release();
      await app.client.cancelQueries();
    }
  },
);

it("#430 AC-1: T-21 利用者切り替え後、参加中の一覧が出た確定から新しい自部署のリンクが1件あり、前の利用者の行は出ない", async () => {
  stubs.setDesktop(true);
  const world = respondWorld(USER_A);
  const departments = {
    a: { id: FOLDER_DEPARTMENT.id, name: "[UNIT_TEST]切替前の所属" },
    b: { id: OTHER_FOLDER_DEPARTMENT.id, name: "[UNIT_TEST]切替後の所属" },
  };
  const aFolder = channelFolder(430, {
    name: "[UNIT_TEST]切替前の並び",
    channels: [DISPLAY_PRIVATE],
  });
  const bChannel = folderChannel(431, { name: "[UNIT_TEST]切替後の参加中" });
  const bFolder = channelFolder(431, {
    name: "[UNIT_TEST]切替後の並び",
    channels: [bChannel],
  });
  const company = channelItem("432", {
    name: "[UNIT_TEST]切替後の全社",
    joined: true,
  });
  const bJoined = channelItem("431", {
    ...bChannel,
    roomId: bChannel.id,
    departmentId: departments.b.id,
    departmentName: departments.b.name,
  });
  const firstJoined = holdDisplayResponse(() =>
    HttpResponse.json({ items: [bJoined, company], nextCursor: null }),
  );
  const folders = holdDisplayResponse(() => folderPage([bFolder]));
  server.use(
    http.get("/api/me/profile", () => {
      const user = world.user;
      if (user === null) return unauthenticated();
      return HttpResponse.json({
        ...user,
        legalName: "testuser_430_switch",
        avatarVersion: null,
        email: "testuser_430_switch@example.com",
        jobTitle: null,
        extension: null,
        department: user === USER_A ? departments.a : departments.b,
        status: { kind: "available", returnAt: null, message: null },
      });
    }),
    http.get("/api/channels", () =>
      world.user === USER_B
        ? firstJoined.respond()
        : HttpResponse.json({
            items: [
              channelItem("430", {
                ...DISPLAY_PRIVATE,
                roomId: DISPLAY_PRIVATE.id,
                departmentId: departments.a.id,
                departmentName: departments.a.name,
              }),
            ],
            nextCursor: null,
          }),
    ),
  );
  respondFolderLists({
    normal: (url) =>
      url.pathname.includes(departments.b.id)
        ? folders.respond()
        : folderPage([aFolder]),
    manage: () => folderPage(),
  });
  const menuName = "メインメニュー";
  const links = watchSidebarLinks(company.name, [bChannel.name], menuName);
  const app = renderUserSwitchApp("/", {
    needles: [departments.a.name, aFolder.name, DISPLAY_PRIVATE.name],
    linkWatch: links,
  });
  const switchGate = deferred();
  const ownLabel = `自部署のチャンネル（${departments.b.name}）`;
  const menu = () => screen.getByRole("navigation", { name: menuName });
  try {
    await screen.findByRole("navigation", { name: menuName });
    await within(menu()).findByText(aFolder.name);
    await within(
      sectionOf(`自部署のチャンネル（${departments.a.name}）`, menu()),
    ).findByRole("link", {
      name: DISPLAY_PRIVATE.name,
    });
    await waitFor(() => expect(app.client.isFetching()).toBe(0));

    app.watch.arm();
    await switchToB(app, world, "refetch", switchGate);
    switchGate.release();
    await waitFor(() =>
      expect(within(menu()).getByText(ownLabel)).toBeTruthy(),
    );
    await waitFor(() => expect(folders.requests()).toBe(1));

    firstJoined.release();
    const joined = within(sectionOf("参加中のチャンネル", menu()));
    await joined.findByRole("link", { name: company.name });
    expect(joined.getByRole("link", { name: bChannel.name })).toBeTruthy();

    folders.release();
    const own = within(sectionOf(ownLabel, menu()));
    await own.findByRole("link", { name: bChannel.name });
    expect(joined.queryByRole("link", { name: bChannel.name })).toBeNull();
    await waitFor(() => expect(app.client.isFetching()).toBe(0));
    expect(links.commits()).toBeGreaterThan(0);
    expect(links.violations).toEqual([]);
    expect(app.watch.commits()).toBeGreaterThan(0);
    expect(app.watch.hits).toEqual([]);
  } finally {
    folders.release();
    firstJoined.release();
    switchGate.release();
    await app.client.cancelQueries();
  }
});

it("#240 AC-1-b T-38: 利用者が替わると前の非公開チャンネルと DM は残らず、新しい利用者の同じ部屋は表示する", async () => {
  const world = respondWorld(USER_A);
  const a = roomSummary(1, { name: "[UNIT_TEST]240前のチャンネル", count: 51 });
  const aDm = {
    ...roomSummary(2, { name: "[UNIT_TEST]240前の DM", count: 52 }),
    kind: "direct",
  } as const;
  const b = { ...a, name: "[UNIT_TEST]240次の利用者の同じ部屋", count: 1 };
  const gate = deferred();
  server.use(
    http.get("/api/me/unread/rooms", async () => {
      const user = world.user;
      if (user === USER_B) await gate.promise;
      return HttpResponse.json({
        items: user === USER_A ? [a, aDm] : [b],
        nextCursor: null,
      });
    }),
  );
  const app = renderUserSwitchApp("/notifications", {
    needles: [a.name, aDm.name, "未読 51件", "未読 52件"],
  });
  try {
    await screen.findByText(a.name);
    await screen.findByText(aDm.name);
    await act(async () => forgetUnreadRoomRow(app.client, a.roomId));
    await waitFor(() => expect(screen.queryByText(a.name)).toBeNull());

    app.watch.arm();
    await switchToB(app, world, "direct", gate);
    await waitFor(() => expect(screen.queryByText(aDm.name)).toBeNull());
    expect(app.client.getQueryData(unreadKeys.rooms)).toBeUndefined();
    gate.release();
    await screen.findByText(b.name);
    expect(app.watch.commits()).toBeGreaterThan(0);
    expect(app.watch.hits).toEqual([]);
  } finally {
    gate.release();
  }
});

// #501 C1-確認（PR-C 計画 4.4・T21 のうち、人数の取得と再認証の後の取得の時点。軽微6）：アーカイブの確認画面が人数を取っている途中で、
// 本人が替わる・セッションが切れる。A の人数を B の画面に出さず、A の確定を送らない。共通の処理（401・409 SESSION_USER_MISMATCH）に任せ、
// 読み込み直しを二重に求めない。書き込み中の報告（PUT）の時点は C1-報告の担当で、ここでは扱わない。
describe("#501 C1-確認 T21: 確認画面の人数の取得の途中で、本人が替わる・セッションが切れる", () => {
  const COUNT_TEXT = "書き込み中の人が3人";
  const DIALOG = `チャンネル「${A_MARK}の部屋」をアーカイブしますか`;

  /** A がアーカイブできる詳細にし、人数の取得（GET …/composers）を、届いた時点の利用者とともに記録する */
  function arrangeArchive(
    world: World,
    answer: (call: number) => Response | Promise<Response>,
  ) {
    const counts: { userId: string | null }[] = [];
    server.use(
      http.get(`/api/channels/${CHANNEL_ID}`, () => {
        const user = world.user;
        if (user === null) return unauthenticated();
        return HttpResponse.json({
          id: CHANNEL_ID,
          roomId: CHANNEL_ID,
          name: `${markOf(user)}の部屋`,
          description: `${markOf(user)}の説明`,
          visibility: "public",
          departmentId: null,
          isCaseChannel: false,
          moderation: null,
          caseId: null,
          version: 1,
          manage: {
            canRename: false,
            canEditDescription: false,
            canArchive: true,
          },
          readOnly: false,
          archived: false,
          joined: true,
          canPost: true,
          memberCount: 1,
          members: [{ id: user.id, displayName: user.displayName }],
        });
      }),
      http.get(`/api/channels/${CHANNEL_ID}/composers`, () => {
        counts.push({ userId: world.user?.id ?? null });
        return answer(counts.length);
      }),
    );
    return counts;
  }

  async function openArchive(app: App) {
    await findMainWith(`${A_MARK}の本文`);
    await app.user.click(
      await screen.findByRole("button", { name: `${A_MARK}の部屋の操作` }),
    );
    await app.user.click(
      await screen.findByRole("menuitem", { name: "アーカイブ" }),
    );
    return screen.findByRole("dialog", { name: DIALOG });
  }

  async function passReauth(app: App) {
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    await app.user.type(
      within(reauth).getByLabelText("パスワード"),
      TEST_PASSWORD,
    );
    await app.user.click(
      within(reauth).getByRole("button", { name: "再認証" }),
    );
  }

  it("#501 軽微6（T21）: 開いた時の人数の取得の途中で B に替わると、A の人数をどの確定にも出さず、B として人数を取らず、送らない。読み込み直しは1回", async () => {
    const world = respondWorld(USER_A);
    const countHeld = deferred();
    const switched = deferred();
    const counts = arrangeArchive(world, async () => {
      await countHeld.promise;
      return HttpResponse.json({ count: 3 });
    });
    const sent = respondManageWrites();
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [A_MARK, COUNT_TEXT],
    });
    try {
      await openArchive(app);
      await waitFor(() => expect(counts).toEqual([{ userId: USER_A.id }]));
      app.watch.arm();
      await switchToB(app, world, "direct", switched);
      await act(async () => {
        countHeld.release();
        switched.release();
      });
      await findMainWith(`${B_MARK}の本文`);
      expect(app.watch.hits).toEqual([]);
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull();
      expect(requestUserSwitchReload).toHaveBeenCalledTimes(1);
      expect(counts.filter(({ userId }) => userId === USER_B.id)).toEqual([]);
      expect(sent.archives).toHaveLength(0);
    } finally {
      countHeld.release();
      switched.release();
    }
  });

  it("#501 軽微6（T21）: 再認証の後の送る直前の取得が 409 SESSION_USER_MISMATCH（別のタブで B に替わった）なら、A の確定を送らない。読み込み直しは1回", async () => {
    const world = respondWorld(USER_A);
    const counts = arrangeArchive(world, () =>
      world.user === USER_A
        ? HttpResponse.json({ count: 0 })
        : HttpResponse.json(
            {
              code: "SESSION_USER_MISMATCH",
              message: "[UNIT_TEST_501]別の利用者のセッションです",
            },
            { status: 409 },
          ),
    );
    const sent = respondManageWrites();
    server.use(
      http.post("/api/auth/reauthenticate", () => {
        sent.reauths += 1;
        // 再認証の応答の直後に、別のタブで B がログインした（Cookie が B に替わった）
        world.user = USER_B;
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    const dialog = await openArchive(app);
    await waitFor(() => expect(counts.length).toBeGreaterThanOrEqual(1));
    await app.user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await passReauth(app);
    await waitFor(() =>
      expect(counts.some(({ userId }) => userId === USER_B.id)).toBe(true),
    );
    await waitFor(() =>
      expect(requestUserSwitchReload).toHaveBeenCalledTimes(1),
    );
    expect(sent.reauths).toBe(1);
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 軽微6（T21）: 再認証の後の送る直前の取得が 401 なら、A の確定を送らず、共通の処理でログイン画面へ移る", async () => {
    const world = respondWorld(USER_A);
    const counts = arrangeArchive(world, () =>
      world.user === null ? unauthenticated() : HttpResponse.json({ count: 0 }),
    );
    const sent = respondManageWrites();
    server.use(
      http.post("/api/auth/reauthenticate", () => {
        sent.reauths += 1;
        // 再認証の応答の直後に、セッションが切れた
        world.user = null;
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
    const app = renderUserSwitchApp(`/channels/${CHANNEL_ID}`, {
      needles: [],
    });
    const dialog = await openArchive(app);
    await waitFor(() => expect(counts.length).toBeGreaterThanOrEqual(1));
    await app.user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await passReauth(app);
    await waitFor(() =>
      expect(counts.some(({ userId }) => userId === null)).toBe(true),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/login"),
    );
    expect(sent.reauths).toBe(1);
    expect(sent.archives).toHaveLength(0);
  });
});
