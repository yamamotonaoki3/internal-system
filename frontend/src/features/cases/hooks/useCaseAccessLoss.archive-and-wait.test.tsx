// #551（151-b の仕上げ）：S-17 の喪失の見張り（useCaseAccessLoss）が、消してはいけない場面で下書きを消さず、消すべき場面で
// 次の独立した取得の答えを見落とさないことを、画面の結果（アーカイブの印・ダイアログを閉じる onLost・中身のキャッシュ・下書きの残り・
// 合図・読み込み直しの要求）で固定する（資格の喪失は C-207・C-208・C-210、アーカイブは 5-1 AC-22・C-245 D-2・D-3）。
//   アーカイブは喪失ではない。確かめが archived を返したら、中身と一覧の行を取り除き、ダイアログを閉じて
//   「アーカイブされました」を出す。部屋の ID は詳細 → 概要 → 最後に分かった部屋の順で決める。読み込み直し・合図・下書きの消去はしない。
//   表示の保護だけの非参加の後の待ち（次の独立した取得の答え）は、別の利用者に替わった後・古い参加の期間の答えでは確定しない。
//   待ちは、確かめられない答え・使わない古い答えでは消えず、暫定の喪失で残したら、次の参加の期間でも次の取得の答えを受ける。
//   確かめの答えの前に画面を離れたとき、参加者のままなら読み込み直さない。確かめられない答えは、進行中のいまのログインでの
//   確かめ直しの競合として合流させる（参加者の答えで取り下げず、もう一度確かめ直す）。
//   参加者として見始めたときのログインの世代は、参加者の描き直しで取り直さない（別のタブのログインし直しの後の喪失で、新しいセッションの下書きを消さない）。
// 概要の取得は Query の既定の queryFn で、答える順を手で決める。画面の外の直接の確かめ（verifyBySummaryFetch）だけを差し替える。
// キーは本番の関数を使わず、リテラルで独立に書く。データはすべて架空（[UNIT_TEST]・テスト用の利用者）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdAccessLossReload,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../../access-loss/reload-after-access-loss";
import { TEST_USER } from "../../../test/auth-handlers";
import {
  caseDetail,
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../../../test/case-handlers";
import { FakeBroadcastChannel } from "../../../test/fake-broadcast-channel";
import {
  confirmCaseAccessLossOnce,
  currentLossPeriod,
  evidenceAtSummaryFetch,
  startCaseParticipationPeriod,
  type LossEvidence,
} from "../case-access-loss-monitor";
import {
  verifyBySummaryFetch,
  type CaseAccessVerdict,
} from "../case-access-verification";
import { useCaseAccessLoss } from "./useCaseAccessLoss";

vi.mock("../case-access-verification", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyBySummaryFetch: vi.fn(),
}));
vi.mock(
  "../../access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
    noteDraftsRemain: vi.fn(),
    holdAccessLossReload: vi.fn(() => () => undefined),
    withdrawAccessLoss: vi.fn(),
  }),
);

const N = 5522;
// 利用者 ID は API の形式（Crockford の Base32 の26文字）に合う架空の値。セッション・キーをこの利用者にそろえる
const MEMBER = { ...TEST_USER, id: "01JTESTMEMBER5522000000001" };
const USER = MEMBER.id;
const OTHER_USER = "01JTESTMEMBER5522000000002";
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = caseRoomId(N + 1);
const PARENT = "01JTESTMSG5522000000000AW1";
const OTHER_PARENT = "01JTESTMSG5522000000000AW2";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const OLD_LOGIN = "unit-test-generation-5522-old";
const NEW_LOGIN = "unit-test-generation-5522-new";

const SUMMARY_KEY = ["cases", "summary", USER, CASE];
const DETAIL_KEY = ["cases", "detail", USER, CASE];
const TODOS_KEY = ["cases", "todos", USER, CASE];
const JOINED_LIST_KEY = ["cases", "list", USER, "joined", "active"];
const ROOM_MESSAGES_KEY = ["messages", "room", ROOM];
const THREAD_KEY = ["messages", "thread", PARENT];
const OTHER_THREAD_KEY = ["messages", "thread", OTHER_PARENT];
const SESSION = {
  user: MEMBER,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};
const ROOM_DRAFTS = [
  `internal-system:draft:v1:${USER}:room:${ROOM}`,
  `internal-system:draft:v1:${USER}:thread:${ROOM}:${PARENT}`,
];
const OTHER_ROOM_DRAFT = `internal-system:draft:v1:${USER}:room:${OTHER_ROOM}`;
const SECRET = "[UNIT_TEST]5522参加者だけの中身 testuser_5522_member";

const archivedAnswer = () => ({
  ...outsiderSummary(N, { canManage: true }),
  archived: true,
});

type Outcome = { data: unknown } | { error: unknown };
const serverError = {
  error: { status: 503, code: "UNAVAILABLE", message: "[UNIT_TEST]5522" },
};
const forbidden = {
  status: 403,
  code: "FORBIDDEN",
  message: "[UNIT_TEST]5522拒否",
};

let client: QueryClient;
/** 概要の取得（既定の queryFn）の、呼ばれた順の答え口 */
let summaryCalls: ((outcome: Outcome) => void)[];
/** 差し替えた画面の外の直接の確かめの、呼ばれた順の答え口 */
let verifications: ((verdict: CaseAccessVerdict) => void)[];
let onLost: ReturnType<typeof vi.fn<() => void>>;
let reported: ReturnType<typeof vi.fn>;
/** 読み込み直しの保留ごとの解除（後始末で、すべての保留が解けるまで待つ） */
let releases: ReturnType<typeof vi.fn>[];

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);
const announced = () => FakeBroadcastChannel.sent(CHANNEL);
const DRAFT_BODY = "[UNIT_TEST]5522書きかけ";
const REWRITTEN_BODY = "[UNIT_TEST]5522消えた後に書き直した下書き";
const draftBody = (key: string) => {
  const stored = window.localStorage.getItem(key);
  return stored === null ? null : (JSON.parse(stored) as { body: string }).body;
};
/** どの下書きも、本文ごと残っている */
const draftsAllKept = () =>
  [...ROOM_DRAFTS, OTHER_ROOM_DRAFT].every(
    (key) => draftBody(key) === DRAFT_BODY,
  );
const reloads = () => vi.mocked(requestAccessLossReload).mock.calls.length;

/** 下書きは、どの喪失の根拠よりも前に書かれている（futureDated なら、どの根拠よりも後に書かれている） */
function saveDrafts({ futureDated = false }: { futureDated?: boolean } = {}) {
  for (const key of [...ROOM_DRAFTS, OTHER_ROOM_DRAFT])
    window.localStorage.setItem(
      key,
      JSON.stringify({
        body: DRAFT_BODY,
        updatedAt: Date.now() + (futureDated ? 3_600_000 : -3_600_000),
      }),
    );
}

/** その利用者・案件の喪失を入口へ求め（回数は reloadRequests）、合図を1回だけ送り、その案件の部屋の下書きだけを消した（別の部屋の下書きは本文ごと残る） */
function expectErasedOnce(reloadRequests = 1) {
  expect(requestAccessLossReload).toHaveBeenCalledTimes(reloadRequests);
  expect(requestAccessLossReload).toHaveBeenCalledWith(
    client,
    expect.objectContaining({ ownerId: USER, reason: "lost", caseId: CASE }),
  );
  expect(announced()).toEqual([{ v: 1, userId: USER, caseId: CASE }]);
  expect(present(ROOM_DRAFTS)).toEqual([]);
  expect(draftBody(OTHER_ROOM_DRAFT)).toBe(DRAFT_BODY);
}

/** 消えた後に、その部屋の下書きを書き直す（この後に始めた取得の根拠より前の時刻。二度目の消去があれば消える） */
function rewriteRoomDrafts() {
  for (const key of ROOM_DRAFTS)
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: REWRITTEN_BODY, updatedAt: Date.now() - 1_000 }),
    );
}

/** 参加者だけの中身（詳細・TODO・部屋のメッセージ・この部屋のスレッド）と、別の部屋のスレッド・参加中の一覧の行 */
function primeContent() {
  client.setQueryData(DETAIL_KEY, caseDetail(N, { description: SECRET }));
  client.setQueryData(TODOS_KEY, { items: [], secret: SECRET });
  client.setQueryData(ROOM_MESSAGES_KEY, [{ roomId: ROOM, body: SECRET }]);
  client.setQueryData(THREAD_KEY, {
    parent: { id: PARENT, roomId: ROOM, body: SECRET },
    replies: [],
  });
  client.setQueryData(OTHER_THREAD_KEY, {
    parent: { id: OTHER_PARENT, roomId: OTHER_ROOM, body: "[UNIT_TEST]別" },
    replies: [],
  });
  client.setQueryData(JOINED_LIST_KEY, {
    pages: [{ items: [caseSummary(N)], nextCursor: null }],
    pageParams: [undefined],
  });
}

const contentGone = () =>
  [DETAIL_KEY, TODOS_KEY, ROOM_MESSAGES_KEY, THREAD_KEY].every(
    (key) => client.getQueryData(key) === undefined,
  );
const joinedIds = () =>
  (
    client.getQueryData<{ pages: { items: { id: string }[] }[] }>(
      JOINED_LIST_KEY,
    )?.pages ?? []
  ).flatMap((page) => page.items.map((item) => item.id));

type Props = {
  isParticipant: boolean;
  outsider?: boolean;
  roomId: string | null;
  participantRoomId?: string | null;
  archivedSummary?: boolean;
  summaryAnswer?: unknown;
};

function render(initialProps: Props) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    (props: Props) =>
      useCaseAccessLoss({ caseId: CASE, userId: USER, onLost, ...props }),
    { wrapper, initialProps },
  );
}

/** 答えの後の処理（then・finally の連なり・効果）が終わるまで、タスクを進める */
async function settleTasks() {
  await act(async () => {
    for (let i = 0; i < 3; i += 1)
      await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function answerSummary(index: number, outcome: Outcome) {
  await waitFor(() => expect(summaryCalls.length).toBeGreaterThan(index));
  await act(async () => {
    summaryCalls[index]?.(outcome);
  });
  await settleTasks();
}

function answerVerification(index: number, verdict: CaseAccessVerdict) {
  const answer = verifications[index];
  if (answer === undefined)
    throw new Error(`[UNIT_TEST]${index + 1}回目の確かめが始まっていない`);
  answer(verdict);
}

/**
 * 概要を取得する（答えは answerSummary で返す）。取得を始めた時点の開始の組と、取得の結果を返す。
 * 結果は成功・失敗のどちらも捨てずに受け取り、呼ぶ側が答えた内容と照らす（意図しない拒否を成功扱いにしない）
 */
function startSummaryFetch(): {
  done: Promise<Outcome>;
  evidence: LossEvidence | null;
} {
  const done = client.fetchQuery({ queryKey: SUMMARY_KEY, staleTime: 0 }).then(
    (data): Outcome => ({ data }),
    (error: unknown): Outcome => ({ error }),
  );
  const query = client
    .getQueryCache()
    .find({ queryKey: SUMMARY_KEY, exact: true });
  return {
    done,
    evidence: query === undefined ? null : evidenceAtSummaryFetch(query),
  };
}

/** 概要を取得して、答えを返し終える */
async function fetchSummary(outcome: Outcome): Promise<LossEvidence> {
  const index = summaryCalls.length;
  const { done, evidence } = startSummaryFetch();
  await answerSummary(index, outcome);
  expect(await done).toEqual(outcome);
  if (evidence?.id === undefined)
    throw new Error("[UNIT_TEST]見張りが取得の開始を控えていない");
  return evidence;
}

/** TODO の一覧の取り直しが 403 → 画面の確かめ（概要の取り直し）が始まる */
async function denyTodos() {
  const before = summaryCalls.length;
  await act(async () => {
    await expect(
      client.fetchQuery({
        queryKey: TODOS_KEY,
        queryFn: () => Promise.reject(forbidden),
        staleTime: 0,
      }),
    ).rejects.toBe(forbidden);
  });
  await waitFor(() => expect(summaryCalls.length).toBe(before + 1));
  return before;
}

/**
 * 参加者として見ていた画面に、手で書いた非参加（見張りの暫定の非参加など）を描く：表示の保護だけにして、次の独立した取得の答えを待つ
 */
async function drawManualOutsider(
  view: ReturnType<typeof render>,
  roomId: string | null = ROOM,
) {
  client.setQueryData(SUMMARY_KEY, outsiderSummary(N));
  const written = client.getQueryData(SUMMARY_KEY);
  view.rerender({
    isParticipant: false,
    outsider: true,
    roomId,
    summaryAnswer: written,
  });
  await settleTasks();
  expect(onLost).toHaveBeenCalledTimes(1);
  // 表示の保護だけ：この答えでは、読み込み直し・合図・消去をしない
  expect(reloads()).toBe(0);
  expect(announced()).toHaveLength(0);
  expect(draftsAllKept()).toBe(true);
}

/**
 * 別のタブでログインし直した後に、前のログインで始めた取得の非参加の確定が、この画面とは別の経路（画面の外の確かめなど）から届き、
 * いまのログインで確かめ直しを始める（その答えは answerVerification で返す）
 */
function startRecheckFromOtherLogin() {
  const before = vi.mocked(verifyBySummaryFetch).mock.calls.length;
  const period = currentLossPeriod(client, USER, CASE);
  window.localStorage.setItem(GENERATION_KEY, NEW_LOGIN);
  confirmCaseAccessLossOnce(client, {
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    period,
    login: OLD_LOGIN,
    since: Date.now() - 60_000,
    evidenceId: undefined,
  });
  expect(verifyBySummaryFetch).toHaveBeenCalledTimes(before + 1);
}

/** 参加者として開いた画面（概要は手で書いた参加者） */
function openAsParticipant(props: Partial<Props> = {}) {
  client.setQueryData(SUMMARY_KEY, caseSummary(N));
  return render({
    isParticipant: true,
    outsider: false,
    roomId: ROOM,
    summaryAnswer: client.getQueryData(SUMMARY_KEY),
    ...props,
  });
}

beforeEach(() => {
  reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  FakeBroadcastChannel.clearSent();
  window.localStorage.setItem(GENERATION_KEY, OLD_LOGIN);
  summaryCalls = [];
  verifications = [];
  onLost = vi.fn<() => void>();
  const verifySummary: (caseId: string) => Promise<CaseAccessVerdict> =
    verifyBySummaryFetch;
  vi.mocked(verifySummary).mockReset();
  vi.mocked(verifySummary).mockImplementation(
    () =>
      new Promise<CaseAccessVerdict>((resolve) => {
        verifications.push(resolve);
      }),
  );
  vi.mocked(requestAccessLossReload).mockClear();
  vi.mocked(noteDraftsRemain).mockClear();
  vi.mocked(withdrawAccessLoss).mockClear();
  releases = [];
  vi.mocked(holdAccessLossReload).mockReset();
  vi.mocked(holdAccessLossReload).mockImplementation(() => {
    const release = vi.fn();
    releases.push(release);
    return release;
  });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  client.setQueryDefaults(SUMMARY_KEY, {
    queryFn: () =>
      new Promise((resolve, reject) => {
        summaryCalls.push((outcome) =>
          "data" in outcome ? resolve(outcome.data) : reject(outcome.error),
        );
      }),
  });
});

afterEach(async () => {
  try {
    // 途中で期待が外れた試験でも、保留中の直接の確かめ・概要の取得を解き（解いた後の答えは何もしない種類・参加者）、
    // 取得が終わり、確かめ直しが持った読み込み直しの保留がすべて解けるまで待ってから、予期しない標準の報告が0件かを照らす
    for (const answer of verifications) answer("switched");
    for (const answer of summaryCalls) answer({ data: caseSummary(N) });
    await vi.waitFor(() => {
      expect(client.isFetching()).toBe(0);
      expect(
        releases.filter((release) => release.mock.calls.length === 0),
      ).toEqual([]);
    });
    expect(reported).not.toHaveBeenCalled();
  } finally {
    client.clear();
    vi.unstubAllGlobals();
    vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
    vi.restoreAllMocks();
  }
});

describe("#551 開いている画面の確かめがアーカイブを返す", () => {
  it.each([
    ["詳細の部屋の ID", { roomId: ROOM }, null],
    [
      "概要の部屋の ID（詳細が無い）",
      { roomId: null, participantRoomId: ROOM },
      null,
    ],
    [
      "最後に分かった部屋の ID（詳細も概要の部屋も無くなった）",
      { roomId: ROOM },
      { roomId: null, participantRoomId: null },
    ],
  ] as const)(
    "#551: 中身・その部屋のスレッド・一覧の行を取り除き、ダイアログを閉じてアーカイブの印を出す。読み込み直し・合図・下書きの消去をしない（%s）",
    async (_label, first, later) => {
      saveDrafts();
      primeContent();
      const view = openAsParticipant(first);
      if (later !== null)
        view.rerender({
          isParticipant: true,
          outsider: false,
          summaryAnswer: client.getQueryData(SUMMARY_KEY),
          ...later,
        });
      await settleTasks();

      const index = await denyTodos();
      await answerSummary(index, { data: archivedAnswer() });

      expect(view.result.current.archived).toBe(true);
      expect(view.result.current.unverified).toBe(false);
      expect(onLost).toHaveBeenCalledTimes(1);
      expect(contentGone()).toBe(true);
      expect(joinedIds()).not.toContain(CASE);
      // 別の部屋のスレッドは巻き込まない
      expect(client.getQueryData(OTHER_THREAD_KEY)).toBeDefined();
      expect(reloads()).toBe(0);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
      expect(verifyBySummaryFetch).not.toHaveBeenCalled();
    },
  );

  it("#551: 確かめの答えの前に画面を離れていたら、アーカイブの片付けだけをして、離れた画面のダイアログには触れない", async () => {
    saveDrafts();
    primeContent();
    const view = openAsParticipant();
    await settleTasks();
    const index = await denyTodos();
    view.unmount();

    await answerSummary(index, { data: archivedAnswer() });

    expect(onLost).not.toHaveBeenCalled();
    expect(contentGone()).toBe(true);
    expect(joinedIds()).not.toContain(CASE);
    expect(client.getQueryData(OTHER_THREAD_KEY)).toBeDefined();
    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551: 概要が archived を返して描き直したとき、詳細も概要の部屋も無くても、最後に分かった部屋の中身と一覧の行を取り除き、読み込み直し・合図・下書きの消去をしない", async () => {
    saveDrafts();
    primeContent();
    const view = openAsParticipant();
    await settleTasks();
    // 概要の取り直しが archived を返した描画（非参加として描かれ、部屋の ID は詳細にも概要にも無い）
    client.setQueryData(SUMMARY_KEY, archivedAnswer());
    view.rerender({
      isParticipant: false,
      outsider: false,
      roomId: null,
      participantRoomId: null,
      archivedSummary: true,
      summaryAnswer: client.getQueryData(SUMMARY_KEY),
    });
    await settleTasks();

    expect(view.result.current.archived).toBe(true);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(contentGone()).toBe(true);
    expect(joinedIds()).not.toContain(CASE);
    expect(client.getQueryData(OTHER_THREAD_KEY)).toBeDefined();
    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551: 詳細も概要の部屋も無くなった画面でも、最後に分かった部屋のメッセージの拒否を受け、確かめの答えでダイアログを閉じる", async () => {
    saveDrafts();
    primeContent();
    const view = openAsParticipant();
    view.rerender({
      isParticipant: true,
      outsider: false,
      roomId: null,
      participantRoomId: null,
      summaryAnswer: client.getQueryData(SUMMARY_KEY),
    });
    await settleTasks();
    const before = summaryCalls.length;
    await act(async () => {
      await expect(
        client.fetchQuery({
          queryKey: ROOM_MESSAGES_KEY,
          queryFn: () => Promise.reject(forbidden),
          staleTime: 0,
        }),
      ).rejects.toBe(forbidden);
    });
    // 部屋の拒否は、この画面の確かめ（概要の取り直し）で扱う（画面の外の直接の確かめにしない）
    await waitFor(() => expect(summaryCalls.length).toBe(before + 1));
    expect(verifyBySummaryFetch).not.toHaveBeenCalled();

    await answerSummary(before, { data: archivedAnswer() });

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(view.result.current.archived).toBe(true);
  });
});

describe("#551 表示の保護だけの非参加の後の、次の独立した取得の答え", () => {
  it("#551: 次の取得の答えがアーカイブなら、読み込み直し・合図・下書きの消去をしない", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);

    await fetchSummary({ data: archivedAnswer() });

    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551: 前の利用者で始めた取得の非参加が、取得中に別の利用者に替わった後に届いても、確定しない（どちらの利用者の下書きも残す）", async () => {
    saveDrafts();
    const otherUserDraft = `internal-system:draft:v1:${OTHER_USER}:room:${ROOM}`;
    const otherUserBody = "[UNIT_TEST]5522替わった後の利用者の書きかけ";
    window.localStorage.setItem(
      otherUserDraft,
      JSON.stringify({
        body: otherUserBody,
        updatedAt: Date.now() - 3_600_000,
      }),
    );
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);

    // 前の利用者のまま取得を始め、始まったことを確かめてから利用者を替え、その後に前の取得の答えを返す
    const index = summaryCalls.length;
    const { done, evidence } = startSummaryFetch();
    await waitFor(() => expect(summaryCalls.length).toBe(index + 1));
    expect(evidence?.id).toEqual(expect.any(Number));
    client.setQueryData(["auth", "session"], {
      ...SESSION,
      user: { ...MEMBER, id: OTHER_USER },
    });
    await answerSummary(index, { data: outsiderSummary(N) });
    expect(await done).toEqual({ data: outsiderSummary(N) });

    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
    expect(draftBody(otherUserDraft)).toBe(otherUserBody);
  });

  it("#551: 待ちを設けた後に参加の期間が進み、その証明より後と言えない取得の非参加では、確定しない", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);
    // 参加者に戻ったと分かった（証明の取得をたどれない）
    startCaseParticipationPeriod(client, USER, CASE);

    await fetchSummary({ data: outsiderSummary(N) });

    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551: 確かめられない答えでは待ちを消さず、次の取得の非参加で1回だけ確定する（入口・合図・その部屋の下書きの消去）", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);

    await fetchSummary(serverError);
    expect(reloads()).toBe(0);
    expect(draftsAllKept()).toBe(true);

    await fetchSummary({ data: outsiderSummary(N) });

    expectErasedOnce();

    // 確定した後の取得の非参加は、もう一度は受けない（消えた後に書き直した下書きを、同じ参加の期間で二度目に消さない）
    rewriteRoomDrafts();
    await fetchSummary({ data: outsiderSummary(N) });
    expect(reloads()).toBe(1);
    expect(announced()).toHaveLength(1);
    expect(ROOM_DRAFTS.map(draftBody)).toEqual(
      ROOM_DRAFTS.map(() => REWRITTEN_BODY),
    );
    expect(draftBody(OTHER_ROOM_DRAFT)).toBe(DRAFT_BODY);
  });

  it("#551: 世代を読めない取得の非参加を暫定の喪失として残したら、次の参加の期間でも次の取得の非参加を受け、1回だけ合図・消去する", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    const firstProof = await fetchSummary({ data: caseSummary(N) });
    const secondProof = await fetchSummary({ data: caseSummary(N) });
    await drawManualOutsider(view);
    // 待ちを設けた後に、参加者に戻ったと分かる（証明は待ちより前に始めた参加者の取得）
    startCaseParticipationPeriod(client, USER, CASE, firstProof);

    // 証明の後に始めた、世代を読めない取得の非参加（いまのログインと見分けられない）
    const getItem = Storage.prototype.getItem;
    let denied = 0;
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (key === GENERATION_KEY && denied === 0) {
          denied += 1;
          throw new DOMException(
            "[UNIT_TEST]5522保存先の読み取りの拒否",
            "SecurityError",
          );
        }
        return getItem.call(this, key);
      });
    const index = summaryCalls.length;
    const provisional = startSummaryFetch();
    spy.mockRestore();
    expect(denied).toBe(1);
    await answerSummary(index, { data: outsiderSummary(N) });
    expect(await provisional.done).toEqual({ data: outsiderSummary(N) });

    // 暫定の喪失：消さず・合図せず・残っている印も付けない
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
    expect(noteDraftsRemain).not.toHaveBeenCalled();

    // さらに参加の期間が進む（暫定の喪失は決着できないまま持ち越す）
    startCaseParticipationPeriod(client, USER, CASE, secondProof);

    await fetchSummary({ data: outsiderSummary(N) });

    // 入口へは、暫定の喪失のときと確定のときの2回求める（暫定の喪失も読み込み直しは行う）
    expectErasedOnce(2);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });
});

describe("#551 確かめの答えの前に画面を離れた", () => {
  it("#551: 参加者のままなら、読み込み直さず、何も取り除かない", async () => {
    saveDrafts();
    primeContent();
    const view = openAsParticipant();
    await settleTasks();
    const index = await denyTodos();
    view.unmount();

    await answerSummary(index, { data: caseSummary(N) });

    expect(reloads()).toBe(0);
    expect(client.getQueryData(DETAIL_KEY)).toBeDefined();
    expect(client.getQueryData(THREAD_KEY)).toBeDefined();
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it.each([
    ["確かめられない", serverError, 2, 0],
    ["対照：参加者のまま", { data: caseSummary(N) }, 1, 1],
  ] as const)(
    "#551: フックの単体の確かめ：確かめられない答えの後にフックの再試行を呼び、その応答を待つ間にいまのログインでの確かめ直しが始まり、画面を離れた後の再試行の答えが%sなら、確かめ直しの参加者の答えで取り下げるかを分ける",
    async (_label, retryAnswer, rechecks, withdrawn) => {
      saveDrafts();
      primeContent();
      const view = openAsParticipant();
      await settleTasks();
      const index = await denyTodos();
      await answerSummary(index, serverError);
      // 確かめられない：フックは unverified を返す。ここでは再試行の関数を直接呼ぶ単体の確かめで、
      // 画面に再試行が出て押せる条件（本人の操作の結果を待たせ、入口が動いていない間）は pages/CaseArchive.realEntry.test.tsx が受け持つ
      expect(view.result.current.unverified).toBe(true);

      act(() => view.result.current.retry());
      await waitFor(() => expect(summaryCalls.length).toBe(index + 2));
      // 再試行の応答を待つ間に、別の経路の根拠から、いまのログインで確かめ直しが始まる
      startRecheckFromOtherLogin();
      view.unmount();
      await answerSummary(index + 1, retryAnswer);

      answerVerification(0, "participant");
      await settleTasks();

      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(rechecks);
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawn);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);

      if (rechecks === 2) {
        // もう一度の確かめ直しが参加者なら、そこで1回だけ取り下げる
        answerVerification(1, "participant");
        await settleTasks();
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      }
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
    },
  );

  it.each([
    ["画面を離れた後に届く", true],
    ["開いている画面に届く", false],
  ] as const)(
    "#551: いまのログインでの確かめ直しの最中の確かめられない答え（%s）は、取得の開始の組のまま競合として控え、その後に始めたいまのログインの参加者を描いたら、確かめ直しの答えの前に1回だけ取り下げる",
    async (_label, leave) => {
      saveDrafts();
      primeContent();
      const view = openAsParticipant();
      await settleTasks();
      startRecheckFromOtherLogin();
      const index = await denyTodos();
      if (leave) view.unmount();
      await answerSummary(index, serverError);
      expect(withdrawAccessLoss).not.toHaveBeenCalled();

      // 確かめられない答えの取得より後に始めた、いまのログインの参加者の取得を描く
      const rejoin = await fetchSummary({ data: caseSummary(N) });
      startCaseParticipationPeriod(client, USER, CASE, rejoin);

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);

      // 期間を進めた後の、確かめ直しの古い答えでは消さない
      answerVerification(0, "lost");
      await settleTasks();
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
    },
  );
});

describe("#551 参加者として見始めたときのログインの世代", () => {
  it("#551: 参加者の描き直しで世代を取り直さない：別のタブのログインし直しの後に、たどれない取得の非参加を描いても、いまのログインで確かめ直すまで消さない", async () => {
    saveDrafts();
    // 見張りを入れる前に始めた取得（開始の組をたどれない）
    const index = summaryCalls.length;
    const untraced = client.fetchQuery({ queryKey: SUMMARY_KEY, staleTime: 0 });
    await waitFor(() => expect(summaryCalls.length).toBe(index + 1));
    client.setQueryData(SUMMARY_KEY, caseSummary(N));
    const view = render({
      isParticipant: true,
      outsider: false,
      roomId: ROOM,
      summaryAnswer: client.getQueryData(SUMMARY_KEY),
    });
    await settleTasks();
    window.localStorage.setItem(GENERATION_KEY, NEW_LOGIN);
    // 参加者のまま、描き直す（別の答えのオブジェクト）
    client.setQueryData(
      SUMMARY_KEY,
      caseSummary(N, { title: "[UNIT_TEST]5522改" }),
    );
    view.rerender({
      isParticipant: true,
      outsider: false,
      roomId: ROOM,
      summaryAnswer: client.getQueryData(SUMMARY_KEY),
    });
    await settleTasks();

    await answerSummary(index, { data: outsiderSummary(N) });
    await expect(untraced).resolves.toEqual(outsiderSummary(N));
    view.rerender({
      isParticipant: false,
      outsider: true,
      roomId: ROOM,
      summaryAnswer: client.getQueryData(SUMMARY_KEY),
    });
    await settleTasks();

    // 前のログインの根拠：合図・消去の前に、いまのログインで確かめ直す
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);

    // 確かめ直しがいまのログインで参加者と答えたら、その案件の知らせだけを取り下げ、何も消さない
    answerVerification(0, "participant");
    await settleTasks();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });
});
