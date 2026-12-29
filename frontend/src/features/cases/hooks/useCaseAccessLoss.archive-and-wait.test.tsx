// #551（151-b の仕上げ。変異検査2回目の見逃し A1・A2・A3・A4・A9・A10・A11）：S-17 の喪失の見張り（useCaseAccessLoss）が、
// 消してはいけない場面で下書きを消さず、消すべき場面で次の独立した取得の答えを見落とさないことを、画面の結果
// （アーカイブの印・ダイアログを閉じる onLost・中身のキャッシュ・下書きの残り・合図・読み込み直しの要求）で固定する。
//   A1・A2：アーカイブは喪失ではない（#151。C-245(3)）。確かめが archived を返したら、中身と一覧の行を取り除き、ダイアログを閉じて
//           「アーカイブされました」を出す。部屋の ID は詳細 → 概要 → 最後に分かった部屋の順で決める。読み込み直し・合図・下書きの消去はしない。
//   A3：表示の保護だけの非参加の後の待ち（次の独立した取得の答え）は、別の利用者に替わった後・古い参加の期間の答えでは確定しない。
//   A4・A9：待ちは、確かめられない答え・使わない古い答えでは消えず、暫定の喪失で残したら、次の参加の期間でも次の取得の答えを受ける。
//   A10：確かめの答えの前に画面を離れたとき、参加者のままなら読み込み直さない。確かめられない答えは、進行中のいまのログインでの
//        確かめ直しの競合として合流させる（参加者の答えで取り下げず、もう一度確かめ直す）。
//   A11：参加者として見始めたときのログインの世代は、参加者の描き直しで取り直さない（別のタブのログインし直しの後の喪失で、新しいセッションの下書きを消さない）。
// 概要の取得は Query の既定の queryFn で、答える順を手で決める。画面の外の直接の確かめ（verifyBySummaryFetch）だけを差し替える。
// キーは本番の関数を使わず、リテラルで独立に書く。データはすべて架空（[UNIT_TEST]・テスト用の利用者）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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
const USER = TEST_USER.id;
const OTHER_USER = "01JTESTUSER552200000000AW2";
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
  user: TEST_USER,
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

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);
const announced = () => FakeBroadcastChannel.sent(CHANNEL);
const draftsAllKept = () =>
  present([...ROOM_DRAFTS, OTHER_ROOM_DRAFT]).length === ROOM_DRAFTS.length + 1;
const reloads = () => vi.mocked(requestAccessLossReload).mock.calls.length;

/** 下書きは、どの喪失の根拠よりも前に書かれている（futureDated なら、どの根拠よりも後に書かれている） */
function saveDrafts({ futureDated = false }: { futureDated?: boolean } = {}) {
  for (const key of [...ROOM_DRAFTS, OTHER_ROOM_DRAFT])
    window.localStorage.setItem(
      key,
      JSON.stringify({
        body: "[UNIT_TEST]5522書きかけ",
        updatedAt: Date.now() + (futureDated ? 3_600_000 : -3_600_000),
      }),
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

/** 概要を取得する（答えは answerSummary で返す）。取得を始めた時点の開始の組を返す */
function startSummaryFetch(): {
  done: Promise<unknown>;
  evidence: LossEvidence | null;
} {
  const done = client
    .fetchQuery({ queryKey: SUMMARY_KEY, staleTime: 0 })
    .catch(() => undefined);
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
  await done;
  if (evidence?.id === undefined)
    throw new Error("[UNIT_TEST]見張りが取得の開始を控えていない");
  return evidence;
}

/** TODO の一覧の取り直しが 403 → 画面の確かめ（概要の取り直し）が始まる */
async function denyTodos() {
  const before = summaryCalls.length;
  await act(async () => {
    await client
      .fetchQuery({
        queryKey: TODOS_KEY,
        queryFn: () => Promise.reject(forbidden),
        staleTime: 0,
      })
      .catch(() => undefined);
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

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  vi.restoreAllMocks();
});

describe("#551 A1・A2 開いている画面の確かめがアーカイブを返す", () => {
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
    "#551 A1・A2: 中身・その部屋のスレッド・一覧の行を取り除き、ダイアログを閉じてアーカイブの印を出す。読み込み直し・合図・下書きの消去をしない（%s）",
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

  it("#551 A1・A2: 確かめの答えの前に画面を離れていたら、アーカイブの片付けだけをして、離れた画面のダイアログには触れない", async () => {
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

  it("#551 A1・A2: 概要が archived を返して描き直したとき、詳細も概要の部屋も無くても、最後に分かった部屋の中身と一覧の行を取り除き、読み込み直し・合図・下書きの消去をしない", async () => {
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

  it("#551 A2: 詳細も概要の部屋も無くなった画面でも、最後に分かった部屋のメッセージの拒否を受け、確かめの答えでダイアログを閉じる", async () => {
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
      await client
        .fetchQuery({
          queryKey: ROOM_MESSAGES_KEY,
          queryFn: () => Promise.reject(forbidden),
          staleTime: 0,
        })
        .catch(() => undefined);
    });
    // 部屋の拒否は、この画面の確かめ（概要の取り直し）で扱う（画面の外の直接の確かめにしない）
    await waitFor(() => expect(summaryCalls.length).toBe(before + 1));
    expect(verifyBySummaryFetch).not.toHaveBeenCalled();

    await answerSummary(before, { data: archivedAnswer() });

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(view.result.current.archived).toBe(true);
  });
});

describe("#551 A1・A3・A9 表示の保護だけの非参加の後の、次の独立した取得の答え", () => {
  it("#551 A1: 次の取得の答えがアーカイブなら、読み込み直し・合図・下書きの消去をしない", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);

    await fetchSummary({ data: archivedAnswer() });

    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551 A3: 別の利用者に替わった後に届いた前の利用者の非参加では、確定しない", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);
    client.setQueryData(["auth", "session"], {
      ...SESSION,
      user: { ...TEST_USER, id: OTHER_USER },
    });

    await fetchSummary({ data: outsiderSummary(N) });

    expect(reloads()).toBe(0);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551 A3: 待ちを設けた後に参加の期間が進み、その証明より後と言えない取得の非参加では、確定しない", async () => {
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

  it("#551 A9: 確かめられない答えでは待ちを消さず、次の取得の非参加で1回だけ確定する（入口・合図・その部屋の下書きの消去）", async () => {
    saveDrafts();
    const view = openAsParticipant();
    await settleTasks();
    await drawManualOutsider(view);

    await fetchSummary(serverError);
    expect(reloads()).toBe(0);
    expect(draftsAllKept()).toBe(true);

    await fetchSummary({ data: outsiderSummary(N) });

    expect(reloads()).toBe(1);
    expect(announced()).toHaveLength(1);
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);

    // 確定した後の取得の非参加は、もう一度は受けない
    await fetchSummary({ data: outsiderSummary(N) });
    expect(reloads()).toBe(1);
    expect(announced()).toHaveLength(1);
  });

  it("#551 A4・A9: 世代を読めない取得の非参加を暫定の喪失として残したら、次の参加の期間でも次の取得の非参加を受け、1回だけ合図・消去する", async () => {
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
    await provisional.done;

    // 暫定の喪失：消さず・合図せず・残っている印も付けない
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
    expect(noteDraftsRemain).not.toHaveBeenCalled();

    // さらに参加の期間が進む（暫定の喪失は決着できないまま持ち越す）
    startCaseParticipationPeriod(client, USER, CASE, secondProof);

    await fetchSummary({ data: outsiderSummary(N) });

    expect(announced()).toHaveLength(1);
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("#551 A10 確かめの答えの前に画面を離れた", () => {
  it("#551 A10: 参加者のままなら、読み込み直さず、何も取り除かない", async () => {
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
    "#551 A10: いまのログインでの確かめ直しの最中に、離れた画面の再試行の答えが%sなら、確かめ直しの参加者の答えで取り下げるかを分ける",
    async (_label, retryAnswer, rechecks, withdrawn) => {
      // 根拠より後に書かれた下書きがあるので、非参加の確定の前に、いまのログインで確かめ直す
      saveDrafts({ futureDated: true });
      primeContent();
      const view = openAsParticipant();
      await settleTasks();
      const index = await denyTodos();
      await answerSummary(index, { data: outsiderSummary(N) });
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);

      // 再試行を押してから画面を離れ、その答えが届く
      act(() => view.result.current.retry());
      await waitFor(() => expect(summaryCalls.length).toBe(index + 2));
      view.unmount();
      await answerSummary(index + 1, retryAnswer);

      answerVerification(0, "participant");
      await settleTasks();

      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(rechecks);
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawn);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
    },
  );
});

describe("#551 A11 参加者として見始めたときのログインの世代", () => {
  it("#551 A11: 参加者の描き直しで世代を取り直さない：別のタブのログインし直しの後に、たどれない取得の非参加を描いても、いまのログインで確かめ直すまで消さない", async () => {
    saveDrafts();
    // 見張りを入れる前に始めた取得（開始の組をたどれない）
    const index = summaryCalls.length;
    const untraced = client
      .fetchQuery({ queryKey: SUMMARY_KEY, staleTime: 0 })
      .catch(() => undefined);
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
    await untraced;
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
  });
});
