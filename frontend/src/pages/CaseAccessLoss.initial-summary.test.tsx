// #339 AC-2（計画 plan-339 の 3 節「初回の新しい概要」・5 節「決定2・3の4分岐」の画面の2件、計画レビュー2回目の N-2・N-3）：
// 概要を一度も取得していない状態で、S-17 を開いた初回の概要が非参加・404 のとき。
//   決定2（C-206(4)・C-207(6) の置き換え。受け入れ条件への追記）：その案件の部屋・スレッドの取得の実績があれば、片付けたうえで読み込み直す。
//     片付け（非参加は後片付け・404 は中身片付け。スレッドは "room"）→ 入口 → 合図 → その部屋の下書きの消去、を順に1回ずつ。
//     404 は、概要・案件一覧を非参加に書き換えない。
//   実績がなければ、いままでどおり：中身の片付けだけで、入口0・合図0・下書きは残る（#338 P-7・P-7c、#340 D-2 と同じ）。
//   案件一覧の行・案件の詳細・ほかの案件や通常の部屋のスレッドは、実績にしない。
// N-2：初回の概要は S-17 のフックが扱う。全体の見張り（main.tsx と同じく登録する）は、同じ処理をしない（入口・合図・下書きの消去が二重にならない）。
// N-3：実績の判定と部屋の ID の読み取りは、片付けより前。部屋の ID は返信のデータ（parent.roomId）からだけ分かる準備で、
//   片付けが返信のキャッシュを消した後でも、入口・合図・下書きの消去が1回ずつ起きることを確かめる。
// 入口は test/setup.ts の vi.fn（呼ばれた時点のキャッシュ・下書き・合図の数を記録する）。チャンネルはテスト専用の差し替え。
// 実績は、実際の取得（fetchQuery）でキャッシュに入れる。データはすべて架空（testuser_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：features/cases（index）の installCaseAccessLossMonitor(queryClient): () => void。
//   返信の Query のデータ（["messages","thread",親ID]）は ThreadRepliesData に caseId: string | null を足した形。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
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
import { requestAccessLossReload } from "../features/access-loss";
import { authKeys } from "../features/auth";
import { caseKeys, installCaseAccessLossMonitor } from "../features/cases";
import { JoinedChannelsSection } from "../features/channels";
import { TEST_USER } from "../test/auth-handlers";
import {
  CASE_TEXTS,
  caseDetail,
  caseId,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../test/case-handlers";
import { respondTodos } from "../test/case-todo-handlers";
import { channelItem, respondChannels } from "../test/channel-handlers";
import {
  FakeBroadcastChannel,
  flushTasks,
} from "../test/fake-broadcast-channel";
import { apiErrorResponse, message, reply } from "../test/message-handlers";
import { deferred } from "../test/search-handlers";
import { server } from "../test/server";
import { respondUnread } from "../test/unread-handlers";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 3391;
const CASE = caseId(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = "01JTESTROOM339000000000IS2";
const CASE_PATH = `/cases/${CASE}`;
const CHANNEL = "internal-system:access-loss:v1";
const PRIVATE_TEXT = CASE_TEXTS.participantsOnly;

const SUMMARY_KEY = caseKeys.summary(TEST_USER.id, CASE);
const DETAIL_KEY = caseKeys.detail(TEST_USER.id, CASE);
const JOINED_LIST_KEY = caseKeys.list(TEST_USER.id, "joined", "active");
const CASE_PARENT = message(1, { roomId: ROOM }).id;
const OTHER_PARENT = "01JTESTMSG3390000000000IS2";
const OTHER_CASE_PARENT = "01JTESTMSG3390000000000IS3";
const threadKey = (parentId: string) => ["messages", "thread", parentId];

const draftKey = (scope: string) =>
  `internal-system:draft:v1:${TEST_USER.id}:${scope}`;
const CASE_DRAFTS = [
  draftKey(`room:${ROOM}`),
  draftKey(`thread:${ROOM}:${CASE_PARENT}`),
];
const OTHER_DRAFT = draftKey(`room:${OTHER_ROOM}`);
const caseDraftsPresent = () =>
  CASE_DRAFTS.filter((key) => window.localStorage.getItem(key) !== null).length;

const SESSION = {
  user: TEST_USER,
  mustChangePassword: false,
  reauthenticatedAt: null,
  permissions: [],
};

type Opening = "outsider" | "notFound";

function respondCase(opening: Opening) {
  respondTodos([]);
  server.use(
    http.get("/api/auth/session", () => HttpResponse.json(SESSION)),
    http.get("/api/cases/:caseId", () =>
      opening === "outsider"
        ? HttpResponse.json(outsiderSummary(N))
        : apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound),
    ),
    http.get("/api/cases/:caseId/detail", () =>
      opening === "outsider"
        ? apiErrorResponse(403, "FORBIDDEN", PRIVATE_TEXT)
        : apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound),
    ),
    http.get("/api/rooms/:roomId/messages", () =>
      apiErrorResponse(403, "FORBIDDEN", PRIVATE_TEXT),
    ),
  );
}

function repliesData(
  parentId: string,
  roomId: string,
  caseIdValue: string | null,
) {
  const parent = message(1, { id: parentId, roomId, replyCount: 1 });
  return {
    parent,
    replies: [reply(parent, 1, { body: "[UNIT_TEST]339返信" })],
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
    caseRoom: caseIdValue !== null,
    caseId: caseIdValue,
  };
}

async function fetchedReplies(
  client: QueryClient,
  parentId: string,
  roomId: string,
  caseIdValue: string | null,
) {
  await client.fetchQuery({
    queryKey: threadKey(parentId),
    queryFn: () => Promise.resolve(repliesData(parentId, roomId, caseIdValue)),
  });
}

type AtEntry = {
  request: unknown;
  caseThreadCached: boolean;
  caseDrafts: number;
  announced: number;
};
let atEntry: AtEntry[];
let draftsAtAnnounce: number[];
let uninstall: (() => void) | undefined;

const announced = () => FakeBroadcastChannel.sent(CHANNEL);
const entryCalls = () => vi.mocked(requestAccessLossReload).mock.calls;

/** 概要を一度も取得していない QueryClient。prime で、開く前のキャッシュ（実績など）を作る。見張りは main.tsx と同じく登録する */
async function openCase(
  prime: (client: QueryClient) => Promise<void>,
  options: { cachedSummary?: boolean; sidebar?: boolean } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  client.setQueryData(authKeys.session, SESSION);
  uninstall = installCaseAccessLossMonitor(client);
  await prime(client);
  // 既定：概要を一度も取得していない（画面が取る概要は、新しい答え）
  if (options.cachedSummary !== true)
    expect(client.getQueryData(SUMMARY_KEY)).toBeUndefined();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[CASE_PATH]}>
        {options.sidebar === true && (
          <JoinedChannelsSection linkClassName={() => ""} />
        )}
        <Routes>
          <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

it("#431 AC-1・AC-2: 初回の概要が非参加で詳細を片付けても、取得に失敗した未読件数は戻らない", async () => {
  respondCase("outsider");
  const summary = deferred();
  onTestFinished(summary.release);
  const requested = vi.fn();
  server.use(
    http.get(`/api/cases/${CASE}`, async () => {
      requested();
      await summary.promise;
      return HttpResponse.json(outsiderSummary(N));
    }),
  );
  const channel = channelItem("2", {
    name: "[UNIT_TEST]未読を隠す別の部屋",
    joined: true,
  });
  respondChannels([channel]);
  const unread = respondUnread();
  unread.failList = { status: 403, times: 1 };
  const unreadKey = ["unread", "counts"];
  const client = await openCase(
    async (primed) => {
      primed.setQueryData(DETAIL_KEY, caseDetail(N));
      primed.setQueryData(
        unreadKey,
        new Map([
          [ROOM, 4],
          [channel.roomId, 7],
        ]),
      );
    },
    { sidebar: true },
  );
  await waitFor(() => expect(requested).toHaveBeenCalledTimes(1));
  const errorText =
    "未読の件数を取得できません。しばらくすると自動で取り直します";
  await screen.findByText(errorText);
  await screen.findByRole("link", { name: channel.name });
  const before = client.getQueryState(unreadKey);
  expect(before).toMatchObject({ status: "error", error: { status: 403 } });
  expect(client.getQueryData(DETAIL_KEY)).toBeDefined();
  summary.release();
  await waitForOpened("outsider");
  await waitFor(() => expect(client.getQueryState(DETAIL_KEY)).toBeUndefined());
  expect(client.getQueryState(unreadKey)).toBe(before);
  expect(screen.getByText(errorText)).toBeTruthy();
  expect(screen.getByRole("link", { name: channel.name })).toBeTruthy();
  expect(unread.listRequests).toHaveLength(1);
});

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  vi.stubGlobal("reportError", vi.fn());
  FakeBroadcastChannel.clearSent();
  atEntry = [];
  draftsAtAnnounce = [];
  vi.mocked(requestAccessLossReload).mockReset();
  vi.mocked(requestAccessLossReload).mockImplementation((client, request) => {
    atEntry.push({
      request,
      caseThreadCached:
        client.getQueryData(threadKey(CASE_PARENT)) !== undefined,
      caseDrafts: caseDraftsPresent(),
      announced: announced().length,
    });
    return Promise.resolve();
  });
  FakeBroadcastChannel.onPost.mockImplementation(() => {
    draftsAtAnnounce.push(caseDraftsPresent());
  });
  for (const key of [...CASE_DRAFTS, OTHER_DRAFT])
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: "[UNIT_TEST]339書きかけ", updatedAt: Date.now() }),
    );
});
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  FakeBroadcastChannel.onPost.mockReset();
  vi.unstubAllGlobals();
});

async function waitForOpened(opening: Opening) {
  expect(
    await screen.findByText(
      opening === "outsider" ? PRIVATE_TEXT : CASE_TEXTS.notFound,
    ),
  ).toBeTruthy();
}

function joinedRowKept(client: QueryClient): boolean {
  const joined = client.getQueryData<{ pages: { items: { id: string }[] }[] }>(
    JOINED_LIST_KEY,
  );
  return (
    joined?.pages.some((page) => page.items.some((item) => item.id === CASE)) ??
    false
  );
}

describe("#339 AC-2 決定2：部屋・スレッドの取得の実績がある初回の非参加・404", () => {
  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#339 AC-2: 部屋・スレッドの取得実績がある初回非参加は、片付け・入口・合図・下書き消去を順に1回行う（初回が%s）",
    async (_label, opening) => {
      respondCase(opening);
      const client = await openCase(async (primed) => {
        await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
        await fetchedReplies(primed, OTHER_PARENT, OTHER_ROOM, null);
        primed.setQueryData(JOINED_LIST_KEY, {
          pages: [{ items: [caseSummary(N)], nextCursor: null }],
          pageParams: [undefined],
        });
      });
      await waitForOpened(opening);
      await waitFor(() => expect(announced()).toHaveLength(1));
      await waitFor(() => expect(caseDraftsPresent()).toBe(0));
      await flushTasks(10);

      // 入口・合図は1回ずつ（N-2：見張りの側が同じ処理を重ねない）
      expect(entryCalls()).toHaveLength(1);
      expect(atEntry[0]?.request).toEqual({
        ownerId: TEST_USER.id,
        reason: "lost",
        caseId: CASE,
      });
      expect(announced()).toEqual([
        { v: 1, userId: TEST_USER.id, caseId: CASE },
      ]);
      // 順序：入口の時点で片付けは済み（その部屋のスレッドが無い）、合図と下書きの消去はまだ。合図の時点で下書きはまだある
      expect(atEntry[0]?.caseThreadCached).toBe(false);
      expect(atEntry[0]?.announced).toBe(0);
      expect(atEntry[0]?.caseDrafts).toBe(CASE_DRAFTS.length);
      expect(draftsAtAnnounce).toEqual([CASE_DRAFTS.length]);
      // スレッドは "room"：別の部屋のスレッドを巻き込まない。ほかの部屋の下書きは残る
      expect(client.getQueryData(threadKey(OTHER_PARENT))).toBeDefined();
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
      if (opening === "outsider") {
        // 後片付け：参加中の一覧から行を外す
        expect(joinedRowKept(client)).toBe(false);
      } else {
        // 404 は、概要・案件一覧を非参加に書き換えない
        expect(joinedRowKept(client)).toBe(true);
        expect(client.getQueryData(SUMMARY_KEY)).toBeUndefined();
      }
    },
  );

  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#339 AC-2 N-3: 部屋の ID が返信のデータからだけ分かる準備で、片付けが返信のキャッシュを消した後でも、入口・合図・下書きの消去が1回ずつ起きる（初回が%s）",
    async (_label, opening) => {
      respondCase(opening);
      const client = await openCase(async (primed) => {
        await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
      });
      await waitForOpened(opening);
      await waitFor(() => expect(caseDraftsPresent()).toBe(0));
      await flushTasks(10);
      expect(client.getQueryData(threadKey(CASE_PARENT))).toBeUndefined();
      expect(entryCalls()).toHaveLength(1);
      expect(announced()).toHaveLength(1);
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
    },
  );
});

describe("#339 AC-2 決定2：部屋・スレッドの取得の実績がない初回の非参加・404（いままでどおり）", () => {
  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#339 AC-2: 部屋・スレッドの取得実績がない初回非参加は、中身の片付けだけで読み込み直さない（初回が%s。案件一覧の行・詳細・ほかの案件と通常の部屋のスレッドは実績にしない）",
    async (_label, opening) => {
      respondCase(opening);
      const client = await openCase(async (primed) => {
        primed.setQueryData(DETAIL_KEY, {
          sentinel: "[UNIT_TEST]339既存の詳細",
        });
        primed.setQueryData(JOINED_LIST_KEY, {
          pages: [{ items: [caseSummary(N)], nextCursor: null }],
          pageParams: [undefined],
        });
        await fetchedReplies(primed, OTHER_PARENT, OTHER_ROOM, null);
        await fetchedReplies(
          primed,
          OTHER_CASE_PARENT,
          OTHER_ROOM,
          caseId(3399),
        );
      });
      await waitForOpened(opening);
      // 中身の片付けは走る
      await waitFor(() =>
        expect(client.getQueryData(DETAIL_KEY)).toBeUndefined(),
      );
      await flushTasks(10);
      expect(entryCalls()).toHaveLength(0);
      expect(announced()).toEqual([]);
      expect(caseDraftsPresent()).toBe(CASE_DRAFTS.length);
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
    },
  );
});

// ---- コードレビュー1回目の指摘1：古い非参加の概要のキャッシュでは、確定しない（計画 3 節の補足・C-207(6)） ----
type FreshAnswer = "participant" | "outsider" | 404 | 500 | "network";

/** 新しい概要の答え（gate の間は保留する）。参加者なら、詳細と部屋も参加者として返す */
function respondFreshSummary(state: {
  answer: FreshAnswer;
  gate: Promise<void> | null;
  calls: number;
}) {
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      if (state.gate !== null) await state.gate;
      switch (state.answer) {
        case "participant":
          return HttpResponse.json(caseSummary(N));
        case "outsider":
          return HttpResponse.json(outsiderSummary(N));
        case "network":
          return HttpResponse.error();
        default:
          return apiErrorResponse(
            state.answer,
            state.answer === 404 ? "NOT_FOUND" : "INTERNAL_ERROR",
            state.answer === 404 ? CASE_TEXTS.notFound : "[UNIT_TEST]339失敗",
          );
      }
    }),
    http.get("/api/cases/:caseId/detail", () =>
      state.answer === "participant"
        ? HttpResponse.json(caseDetail(N))
        : apiErrorResponse(403, "FORBIDDEN", PRIVATE_TEXT),
    ),
    http.get("/api/rooms/:roomId/messages", () =>
      state.answer === "participant"
        ? HttpResponse.json({ items: [], nextCursor: null, hasMore: false })
        : apiErrorResponse(403, "FORBIDDEN", PRIVATE_TEXT),
    ),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
}

describe("#339 AC-2 古い非参加の概要のキャッシュと、部屋・スレッドの実績がある状態で開く（指摘1）", () => {
  async function openWithStaleOutsider(answer: FreshAnswer) {
    respondCase("outsider");
    let release!: () => void;
    const state = {
      answer,
      gate: new Promise<void>((resolve) => {
        release = resolve;
      }) as Promise<void> | null,
      calls: 0,
    };
    respondFreshSummary(state);
    const client = await openCase(
      async (primed) => {
        await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
        primed.setQueryData(SUMMARY_KEY, outsiderSummary(N));
      },
      { cachedSummary: true },
    );
    // 新しい概要の答えを保留している間：入口・合図・下書きの消去は起きていない
    await waitFor(() => expect(state.calls).toBeGreaterThan(0));
    await flushTasks(3);
    expect(entryCalls()).toHaveLength(0);
    expect(announced()).toEqual([]);
    expect(caseDraftsPresent()).toBe(CASE_DRAFTS.length);
    state.gate = null;
    release();
    return client;
  }

  it("#339 AC-2: 古い非参加の概要のキャッシュだけでは確定しない：新しい答えが参加者なら、入口0・合図0・下書きは残る", async () => {
    const client = await openWithStaleOutsider("participant");
    await waitFor(() =>
      expect(
        client.getQueryData<{ isParticipant: boolean }>(SUMMARY_KEY)
          ?.isParticipant,
      ).toBe(true),
    );
    await waitFor(() =>
      expect(client.isFetching({ queryKey: SUMMARY_KEY })).toBe(0),
    );
    await flushTasks(3);
    expect(entryCalls()).toHaveLength(0);
    expect(announced()).toEqual([]);
    expect(caseDraftsPresent()).toBe(CASE_DRAFTS.length);
  });

  it.each([
    ["非参加", "outsider"],
    ["404", 404],
  ] as const)(
    "#339 AC-2: 古い非参加の概要のキャッシュで開き、新しい答えが%sなら、実績ありの初回の行のとおり、入口・合図・下書きの消去が順に1回ずつ",
    async (_label, answer) => {
      await openWithStaleOutsider(answer);
      await waitFor(() => expect(announced()).toHaveLength(1));
      await waitFor(() => expect(caseDraftsPresent()).toBe(0));
      await flushTasks(5);
      expect(entryCalls()).toHaveLength(1);
      expect(atEntry[0]?.request).toEqual({
        ownerId: TEST_USER.id,
        reason: "lost",
        caseId: CASE,
      });
      expect(atEntry[0]?.caseThreadCached).toBe(false);
      expect(atEntry[0]?.announced).toBe(0);
      expect(atEntry[0]?.caseDrafts).toBe(CASE_DRAFTS.length);
      expect(draftsAtAnnounce).toEqual([CASE_DRAFTS.length]);
    },
  );

  it.each([
    ["500", 500],
    ["通信の失敗", "network"],
  ] as const)(
    "#339 AC-2: 古い非参加の概要のキャッシュで開き、新しい答えが%sなら、この契機からは確定しない：入口0・合図0・下書きは残る",
    async (_label, answer) => {
      const client = await openWithStaleOutsider(answer);
      await waitFor(() =>
        expect(client.getQueryState(SUMMARY_KEY)?.status).toBe("error"),
      );
      await waitFor(() =>
        expect(client.isFetching({ queryKey: SUMMARY_KEY })).toBe(0),
      );
      await flushTasks(3);
      expect(entryCalls()).toHaveLength(0);
      expect(announced()).toEqual([]);
      expect(caseDraftsPresent()).toBe(CASE_DRAFTS.length);
    },
  );
});

// ---- コードレビュー2回目の指摘 C：チャンネルの詳細で分かった部屋の ID を、初回の確定へ渡す（計画 2 節・3 節「初回の新しい概要。実績あり」） ----
describe("#339 AC-2 実績が、チャンネルの詳細と、その部屋のメッセージの正常な取得だけ（指摘C）", () => {
  const OTHER_USER_DRAFT = `internal-system:draft:v1:01JTESTUSER339000000000IS9:room:${ROOM}`;

  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#339 AC-2: チャンネルの詳細（caseId つき）と空の部屋のメッセージだけが実績のとき、初回に取得した答えが%sなら、その部屋の中身が片付き、入口・合図・その部屋の下書きの消去が順に1回ずつ",
    async (_label, opening) => {
      respondCase(opening);
      window.localStorage.setItem(
        OTHER_USER_DRAFT,
        JSON.stringify({ body: "[UNIT_TEST]339他人", updatedAt: Date.now() }),
      );
      const client = await openCase(async (primed) => {
        await primed.fetchQuery({
          queryKey: ["channels", "detail", ROOM],
          queryFn: () =>
            Promise.resolve({
              id: ROOM,
              roomId: ROOM,
              name: "[UNIT_TEST]339チャンネル",
              description: "",
              visibility: "private",
              departmentId: null,
              joined: true,
              isCaseChannel: true,
              moderation: null,
              caseId: CASE,
              canPost: true,
              readOnly: false,
              archived: false,
              version: 1,
              manage: {
                canRename: false,
                canEditDescription: false,
                canArchive: false,
              },
            }),
        });
        await primed.fetchQuery({
          queryKey: ["messages", "room", ROOM],
          queryFn: () => Promise.resolve([]),
        });
      });
      await waitForOpened(opening);
      await waitFor(() => expect(announced()).toHaveLength(1));
      await waitFor(() => expect(caseDraftsPresent()).toBe(0));
      await flushTasks(5);
      expect(entryCalls()).toHaveLength(1);
      expect(atEntry[0]?.request).toEqual({
        ownerId: TEST_USER.id,
        reason: "lost",
        caseId: CASE,
      });
      expect(atEntry[0]?.announced).toBe(0);
      expect(atEntry[0]?.caseDrafts).toBe(CASE_DRAFTS.length);
      expect(draftsAtAnnounce).toEqual([CASE_DRAFTS.length]);
      // その部屋の中身（チャンネルの詳細）が片付いている
      expect(client.getQueryData(["channels", "detail", ROOM])).toBeUndefined();
      // ほかの部屋・ほかの利用者の下書きは残る
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
      expect(window.localStorage.getItem(OTHER_USER_DRAFT)).not.toBeNull();
    },
  );
});

// #151 質問48・静的レビュー（78363700）重大1：実績がある初回の概要の取得を始めた後、応答の前に、別のタブで同じ利用者がログインし直した。
// 古い応答（非参加・404）の確定は、取得を始めた時点のログインの世代と照らす（応答の後に控えた世代を、同じログインの証拠にしない）。
// 別のログインと見分けたら、いまのログインで概要を確かめ直し、喪失が確定したときだけ消す。参加者なら、新しいセッションの下書きを残す。
describe("#151 質問48 重大1：初回の概要の応答の前に、別のタブでログインし直した", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  type Recheck = "participant" | "notFound";
  function respondInitialThenRecheck(opening: Opening, recheck: Recheck) {
    respondCase(opening);
    const initial = deferred();
    onTestFinished(initial.release);
    const calls = { count: 0 };
    server.use(
      http.get(`/api/cases/${CASE}`, async () => {
        calls.count += 1;
        if (calls.count === 1) {
          await initial.promise;
          return opening === "outsider"
            ? HttpResponse.json(outsiderSummary(N))
            : apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
        }
        return recheck === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", CASE_TEXTS.notFound);
      }),
    );
    return { initial, calls };
  }

  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#151 重大1（初回が%s）: いまのログインの確かめ直しが参加者なら、ログインし直した後の部屋の投稿・返信の下書きを消さず、合図も送らない",
    async (_label, opening) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const { initial, calls } = respondInitialThenRecheck(
        opening,
        "participant",
      );
      await openCase(async (primed) => {
        await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
      });
      await waitFor(() => expect(calls.count).toBe(1));
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      initial.release();
      await waitFor(() => expect(calls.count).toBeGreaterThanOrEqual(2));
      await flushTasks(10);
      expect(caseDraftsPresent()).toBe(CASE_DRAFTS.length);
      expect(announced()).toHaveLength(0);
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
    },
  );

  it.each([
    ["非参加", "outsider"],
    ["404", "notFound"],
  ] as const)(
    "#151 重大1（初回が%s）: いまのログインの確かめ直しでも 404 なら、既存の保護どおり、その部屋の投稿・返信の下書きを消し、合図を1回送る",
    async (_label, opening) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const { initial, calls } = respondInitialThenRecheck(opening, "notFound");
      await openCase(async (primed) => {
        await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
      });
      await waitFor(() => expect(calls.count).toBe(1));
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      initial.release();
      await waitFor(() => expect(caseDraftsPresent()).toBe(0));
      await flushTasks(10);
      expect(announced()).toHaveLength(1);
      expect(window.localStorage.getItem(OTHER_DRAFT)).not.toBeNull();
    },
  );

  it("#151 重大1 対照: ログインし直していなければ、確かめ直さず、従来どおり消して合図を1回送る", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { initial, calls } = respondInitialThenRecheck(
      "outsider",
      "participant",
    );
    await openCase(async (primed) => {
      await fetchedReplies(primed, CASE_PARENT, ROOM, CASE);
    });
    await waitFor(() => expect(calls.count).toBe(1));
    initial.release();
    await waitFor(() => expect(caseDraftsPresent()).toBe(0));
    await flushTasks(10);
    expect(announced()).toHaveLength(1);
    expect(calls.count).toBe(1);
  });
});
