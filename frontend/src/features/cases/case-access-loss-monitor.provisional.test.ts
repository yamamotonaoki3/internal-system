// #551（151-b の仕上げ）：アクセスを失ったときの見張りが、消してはいけない場面で下書きを消さず、
// 消すべき場面で取り下げ・決着を落とさないことを、見張りの公開関数だけを通して固定する（資格の喪失は C-207・C-208・C-210、
// アーカイブは 5-1 AC-22・C-245 D-2・D-3）。
//   アーカイブは喪失ではない。画面の外の確かめ・いまのログインでの確かめ直しが archived を返したら、
//   読み込み直し・合図・下書きの消去をせず、画面の外ではアーカイブの片付け（中身と一覧の行を取り除く）だけをする。
//   2つ以上前の参加の期間で始めた取得の非参加は、いまの期間の喪失として使わない（受理した参加の証明より後に始めていても）。
//   受理した参加の証明の後に届いた、いまのログインと見分けられない非参加（暫定の喪失）は、消さず・合図せず・旧方式の
//   「残っている」の印も付けず、後のいまのログインの参加者の取得で、その案件の分だけ取り下げる。
// 取得の番号は、見張りを入れた QueryClient で概要を実際に取得し、見張りが控えた開始の組から読む（番号を手で決めない）。
// 概要の直接の確かめ（verifyBySummaryFetch）だけを差し替え、答える順を手で決める。合図はチャンネルの送信、消去は保存先の残り、
// 取り下げ・残っている印・読み込み直しの要求は入口の差し替えへの呼び出しで数える。データはすべて架空（[UNIT_TEST]・テスト用の利用者）。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdAccessLossReload,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../access-loss/reload-after-access-loss";
import { TEST_USER } from "../../test/auth-handlers";
import {
  caseDetail,
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../../test/case-handlers";
import { FakeBroadcastChannel } from "../../test/fake-broadcast-channel";
import { message, reply } from "../../test/message-handlers";
import {
  confirmCaseAccessLossOnce,
  currentLossPeriod,
  evidenceAtSummaryFetch,
  installCaseAccessLossMonitor,
  noteParticipantAnswer,
  noteUnresolvedDenial,
  startCaseParticipationPeriod,
  type LossEvidence,
} from "./case-access-loss-monitor";
import {
  verifyBySummaryFetch,
  type CaseAccessVerdict,
} from "./case-access-verification";

vi.mock("./case-access-verification", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  verifyBySummaryFetch: vi.fn(),
}));
// 読み込み直しを起こさず、要求・取り下げ・残っている印・保留の呼び出しだけを数える
vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  noteDraftsRemain: vi.fn(),
  holdAccessLossReload: vi.fn(() => () => undefined),
  withdrawAccessLoss: vi.fn(),
}));

const N = 5521;
// 利用者 ID は API の形式（Crockford の Base32 の26文字）に合う架空の値。セッション・キー・投稿者をこの利用者にそろえる
const MEMBER = { ...TEST_USER, id: "01JTESTMEMBER5521000000001" };
const USER = MEMBER.id;
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = caseRoomId(N + 1);
const PARENT = "01JTESTMSG5521000000000PV1";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const OLD_LOGIN = "unit-test-generation-5521-old";
const NEW_LOGIN = "unit-test-generation-5521-new";
// キーは本番の関数を使わず、リテラルで独立に書く
const SUMMARY_KEY = ["cases", "summary", USER, CASE];
const DETAIL_KEY = ["cases", "detail", USER, CASE];
const JOINED_LIST_KEY = ["cases", "list", USER, "joined", "active"];
const THREAD_KEY = ["messages", "thread", PARENT];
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
/** 別の案件の部屋の下書き（その案件の部屋だけを扱うことの対照） */
const OTHER_ROOM_DRAFT = `internal-system:draft:v1:${USER}:room:${OTHER_ROOM}`;

let client: QueryClient;
let uninstall: () => void;
let clock: { now: number };
let reported: ReturnType<typeof vi.fn>;
/** この試験で起きてよい標準の報告の回数（例外を入れた試験だけが指定する。後始末で、最後の回数を照らす） */
let expectedReports: number;
/** 読み込み直しの保留ごとの解除（後始末で、すべての保留が解けるまで待つ） */
let releases: ReturnType<typeof vi.fn>[];
/** 差し替えた直接の確かめの、呼ばれた順の答え口（失敗させる口も） */
let verifications: ((verdict: CaseAccessVerdict) => void)[];
let verificationFailures: ((error: unknown) => void)[];

/** 例外を入れた試験だけが、標準の報告の回数を指定する */
function expectReported(times: number) {
  expectedReports = times;
  expect(reported).toHaveBeenCalledTimes(times);
}

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);
const announced = () => FakeBroadcastChannel.sent(CHANNEL);
/** どの下書きも、本文ごと残っている（キーだけを残して本文を空にする・書き換える退行も見分ける） */
const draftsAllKept = () =>
  [...ROOM_DRAFTS, OTHER_ROOM_DRAFT].every(
    (key) => draftBody(key) === DRAFT_BODY,
  );

const DRAFT_BODY = "[UNIT_TEST]5521書きかけ";
const REWRITTEN_BODY = "[UNIT_TEST]5521消えた後に書き直した下書き";
const draftBody = (key: string) => {
  const stored = window.localStorage.getItem(key);
  return stored === null ? null : (JSON.parse(stored) as { body: string }).body;
};

function saveDrafts() {
  for (const key of [...ROOM_DRAFTS, OTHER_ROOM_DRAFT])
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: DRAFT_BODY, updatedAt: Date.now() }),
    );
}

/** その利用者・案件への合図を1回だけ送り、その案件の部屋の下書きだけを消した（別の部屋の下書きは本文ごと残る） */
function expectErasedOnce() {
  expect(announced()).toEqual([{ v: 1, userId: USER, caseId: CASE }]);
  expect(present(ROOM_DRAFTS)).toEqual([]);
  expect(draftBody(OTHER_ROOM_DRAFT)).toBe(DRAFT_BODY);
}

/** 消えた後に、その部屋の下書きを書き直す（この後に始めた取得の根拠より前の時刻。二度目の消去があれば消える） */
function rewriteRoomDrafts() {
  for (const key of ROOM_DRAFTS)
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: REWRITTEN_BODY, updatedAt: Date.now() }),
    );
}

/** 同じ参加の期間の二度目の消去・合図がない */
function expectRewrittenKept() {
  expect(ROOM_DRAFTS.map(draftBody)).toEqual(
    ROOM_DRAFTS.map(() => REWRITTEN_BODY),
  );
  expect(draftBody(OTHER_ROOM_DRAFT)).toBe(DRAFT_BODY);
  expect(announced()).toHaveLength(1);
}

/** 別のタブで同じ利用者がログインし直した（同じ端末の保存先の世代の書き換え） */
function loginAgainInOtherTab() {
  window.localStorage.setItem(GENERATION_KEY, NEW_LOGIN);
}

function answerVerification(index: number, verdict: CaseAccessVerdict) {
  const answer = verifications[index];
  if (answer === undefined)
    throw new Error(`[UNIT_TEST]${index + 1}回目の確かめが始まっていない`);
  answer(verdict);
}

/** 答えの後の処理（then・finally の連なり）が終わるまで、タスクを進める */
async function settleTasks() {
  for (let i = 0; i < 3; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/** 概要を実際に取得し、見張りが取得の開始で控えた組（番号・世代・時刻）を返す */
async function fetchSummary(
  answer: "participant" | "outsider",
): Promise<LossEvidence> {
  clock.now += 1_000;
  await client.fetchQuery({
    queryKey: SUMMARY_KEY,
    queryFn: () =>
      Promise.resolve(
        answer === "participant" ? caseSummary(N) : outsiderSummary(N),
      ),
    staleTime: 0,
  });
  const query = client
    .getQueryCache()
    .find({ queryKey: SUMMARY_KEY, exact: true });
  const evidence = query === undefined ? null : evidenceAtSummaryFetch(query);
  if (evidence === null)
    throw new Error("[UNIT_TEST]見張りが取得の開始を控えていない");
  expect(evidence.id).toEqual(expect.any(Number));
  return evidence;
}

/** ログインの世代の読み取りが、count 回目から（読める回は本物のまま）失敗するようにする。返り値は元に戻す関数 */
function failLoginGenerationRead(
  error: unknown,
  { from = 1 }: { from?: number } = {},
): { restore: () => void; thrown: () => number } {
  const getItem = Storage.prototype.getItem;
  let reads = 0;
  let thrown = 0;
  const spy = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(function (this: Storage, key: string) {
      if (key === GENERATION_KEY) {
        reads += 1;
        if (reads >= from) {
          thrown += 1;
          throw error;
        }
      }
      return getItem.call(this, key);
    });
  return { restore: () => spy.mockRestore(), thrown: () => thrown };
}

/** 取得の開始で、ログインの世代の読み取りだけが拒否される（その取得の世代を読めない） */
async function fetchSummaryWithUnreadableLogin(
  answer: "participant" | "outsider",
): Promise<LossEvidence> {
  const denied = failLoginGenerationRead(
    new DOMException("[UNIT_TEST]5521保存先の読み取りの拒否", "SecurityError"),
  );
  try {
    return await fetchSummary(answer);
  } finally {
    denied.restore();
    expect(denied.thrown()).toBe(1);
  }
}

/** 取得の答えを、確定した喪失として見張りへ渡すときの文脈（期間は、画面が待ちを設けた・取得を始めた時点のもの） */
function lossContext(evidence: LossEvidence, period: number) {
  return {
    userId: USER,
    caseId: CASE,
    roomId: ROOM,
    period,
    login: evidence.login,
    since: evidence.since,
    evidenceId: evidence.id,
  };
}

/** 前のログインの非参加（根拠 started）で、いまのログインの確かめ直しを始める */
function recheckFrom(started: ReturnType<typeof lossContext>) {
  loginAgainInOtherTab();
  confirmCaseAccessLossOnce(client, started);
  expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
}

/** 画面が参加者の答えを受けたときと同じ順：取得の通知を先に、描いたときだけ参加者に戻ったことを伝える */
function deliverParticipant(evidence: LossEvidence, drawn: boolean) {
  noteParticipantAnswer(client, USER, CASE, evidence);
  if (drawn) startCaseParticipationPeriod(client, USER, CASE, evidence);
}

/**
 * 参加者に戻ったと受理して、参加の期間を1つ進める（証明は、その時点までに始めた参加者の取得）。
 * 返り値は、進める前の期間（画面が期間の更新の前に設けた待ち・始めた取得の期間）
 */
async function acceptRejoin(): Promise<number> {
  const before = currentLossPeriod(client, USER, CASE);
  const proof = await fetchSummary("participant");
  deliverParticipant(proof, true);
  expect(currentLossPeriod(client, USER, CASE)).toBe(before + 1);
  return before;
}

/** 消さず・合図せず・旧方式の「残っている」の印も付けず、読み込み直しも求めていない */
function expectNothingErased() {
  expect(announced()).toHaveLength(0);
  expect(draftsAllKept()).toBe(true);
  expect(noteDraftsRemain).not.toHaveBeenCalled();
  expect(requestAccessLossReload).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  reported = vi.fn();
  expectedReports = 0;
  vi.stubGlobal("reportError", reported);
  FakeBroadcastChannel.clearSent();
  window.localStorage.clear();
  window.localStorage.setItem(GENERATION_KEY, OLD_LOGIN);
  clock = { now: 1_700_000_000_000 };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  verifications = [];
  verificationFailures = [];
  const verifySummary: (caseId: string) => Promise<CaseAccessVerdict> =
    verifyBySummaryFetch;
  vi.mocked(verifySummary).mockReset();
  vi.mocked(verifySummary).mockImplementation(
    () =>
      new Promise<CaseAccessVerdict>((resolve, reject) => {
        verifications.push(resolve);
        verificationFailures.push(reject);
      }),
  );
  vi.mocked(requestAccessLossReload).mockClear();
  vi.mocked(withdrawAccessLoss).mockReset();
  vi.mocked(noteDraftsRemain).mockReset();
  vi.mocked(holdAccessLossReload).mockReset();
  releases = [];
  vi.mocked(holdAccessLossReload).mockImplementation(() => {
    const release = vi.fn();
    releases.push(release);
    return release;
  });
  // 下書きは、どの喪失の根拠よりも前に書かれている
  saveDrafts();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  uninstall = installCaseAccessLossMonitor(client);
});

afterEach(async () => {
  try {
    // 途中で期待が外れた試験でも、保留中の直接の確かめを解き（解いた後の答えは何もしない種類）、
    // 確かめ直しが持った読み込み直しの保留がすべて解けるまで待ってから、最後の標準の報告の回数を照らす
    for (const answer of verifications) answer("switched");
    await vi.waitFor(() =>
      expect(
        releases.filter((release) => release.mock.calls.length === 0),
      ).toEqual([]),
    );
    expect(reported).toHaveBeenCalledTimes(expectedReports);
  } finally {
    uninstall();
    client.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

describe("#551 アーカイブは喪失として扱わない（見張り）", () => {
  it("#551: 画面の外で返信の 404 を確かめてアーカイブと分かったら、中身と一覧の行だけを取り除き、読み込み直し・合図・下書きの消去をしない", async () => {
    client.setQueryData(DETAIL_KEY, caseDetail(N));
    client.setQueryData(JOINED_LIST_KEY, {
      pages: [{ items: [caseSummary(N)], nextCursor: null }],
      pageParams: [undefined],
    });
    const parent = message(1, {
      id: PARENT,
      roomId: ROOM,
      replyCount: 1,
      author: { id: USER, displayName: MEMBER.displayName },
    });
    await client.fetchQuery({
      queryKey: THREAD_KEY,
      queryFn: () =>
        Promise.resolve({
          parent,
          replies: [
            reply(parent, 1, {
              author: { id: USER, displayName: MEMBER.displayName },
            }),
          ],
          replyBlockedReason: null,
          joined: true,
          roomWritable: true,
          caseRoom: true,
          caseId: CASE,
        }),
    });
    // 返信の取り直しが 404（直前の成功のデータは Query に残る）→ 画面の外の確かめが始まる
    await expect(
      client.fetchQuery({
        queryKey: THREAD_KEY,
        queryFn: () =>
          Promise.reject({
            status: 404,
            code: "NOT_FOUND",
            message: "[UNIT_TEST]5521返信の 404",
          }),
        staleTime: 0,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    await vi.waitFor(() =>
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1),
    );
    expect(verifyBySummaryFetch).toHaveBeenLastCalledWith(CASE);

    answerVerification(0, "archived");
    await settleTasks();

    // アーカイブの片付け：中身（詳細・この部屋のスレッド）と、参加中の一覧の行を取り除く
    expect(client.getQueryData(DETAIL_KEY)).toBeUndefined();
    expect(client.getQueryData(THREAD_KEY)).toBeUndefined();
    const joined = client.getQueryData<{
      pages: { items: { id: string }[] }[];
    }>(JOINED_LIST_KEY);
    expect(
      joined?.pages.flatMap((page) => page.items.map((item) => item.id)) ?? [],
    ).not.toContain(CASE);
    // 資格を失ったのではない：読み込み直し・合図・下書きの消去をしない
    expectNothingErased();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalled();
  });

  it.each(["archived", "switched"] as const)(
    "#551: 別のログインと見分けた後のいまのログインでの確かめ直しが %s を返したら、合図・下書きの消去・取り下げをしない",
    async (verdict) => {
      const period = currentLossPeriod(client, USER, CASE);
      const loss = await fetchSummary("outsider");
      loginAgainInOtherTab();
      confirmCaseAccessLossOnce(client, lossContext(loss, period));
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);

      answerVerification(0, verdict);
      await settleTasks();

      expectNothingErased();
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
      expect(reported).not.toHaveBeenCalled();
    },
  );
});

describe("#551 古い参加の期間の非参加で消さない", () => {
  it("#551: 2つ前の参加の期間で始めた取得の非参加は、2回の参加の証明より後に始めたものでも、合図・下書きの消去・確かめ直しをしない", async () => {
    // 2つの参加者の取得 → 喪失の取得の順に始め、答えは参加者の2つ（それぞれ参加の期間を進める）→ 喪失の順に届く
    const first = await fetchSummary("participant");
    const second = await fetchSummary("participant");
    const periodAtLoss = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    deliverParticipant(first, true);
    deliverParticipant(second, true);
    expect(currentLossPeriod(client, USER, CASE)).toBe(periodAtLoss + 2);

    confirmCaseAccessLossOnce(client, lossContext(loss, periodAtLoss));
    await settleTasks();
    // 誤って確かめ直しが始まっていたら、非参加で答える（その答えで消してしまうかを見る）
    verifications.forEach((answer) => answer("lost"));
    await settleTasks();

    expect(verifyBySummaryFetch).not.toHaveBeenCalled();
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("#551 受理した参加の証明の後の、見分けられない喪失（暫定の喪失）", () => {
  it("#551: 世代を読めない取得の非参加は消さず・合図せず・残っている印も付けず、後のいまのログインの参加者の取得でその案件だけを1回取り下げる", async () => {
    const period = await acceptRejoin();
    const loss = await fetchSummaryWithUnreadableLogin("outsider");

    confirmCaseAccessLossOnce(client, lossContext(loss, period));
    await settleTasks();

    expectNothingErased();
    expect(verifyBySummaryFetch).not.toHaveBeenCalled();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
    expect(reported).not.toHaveBeenCalled();
  });

  it.each([
    ["先に始めた喪失の答えが先に届く", "earlierFirst"],
    ["後に始めた喪失の答えが先に届く", "laterFirst"],
  ] as const)(
    "#551: 2つの暫定の喪失の間に始めた参加者の取得では取り下げず、両方より後に始めた取得で1回だけ取り下げる（%s）",
    async (_label, order) => {
      const period = await acceptRejoin();
      const earlier = await fetchSummaryWithUnreadableLogin("outsider");
      const between = await fetchSummary("participant");
      const later = await fetchSummaryWithUnreadableLogin("outsider");
      const losses =
        order === "earlierFirst" ? [earlier, later] : [later, earlier];
      for (const loss of losses)
        confirmCaseAccessLossOnce(client, lossContext(loss, period));
      await settleTasks();

      deliverParticipant(between, false);
      await settleTasks();
      // 後の喪失より前に始めた参加者の取得なので、どちらが新しいか決められない
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      expectNothingErased();

      const afterBoth = await fetchSummary("participant");
      deliverParticipant(afterBoth, false);
      await settleTasks();

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expectNothingErased();
      expect(reported).not.toHaveBeenCalled();
    },
  );

  it("#551: 照らし合わせでログインの世代の読み取りが想定外の例外になったら、報告して暫定の喪失として残し、後の参加者の取得で取り下げる", async () => {
    const period = await acceptRejoin();
    const loss = await fetchSummary("outsider");
    const failure = new Error("[UNIT_TEST]5521世代の読み取りの失敗");
    const broken = failLoginGenerationRead(failure);
    try {
      confirmCaseAccessLossOnce(client, lossContext(loss, period));
    } finally {
      broken.restore();
    }
    expect(broken.thrown()).toBe(1);
    await settleTasks();

    expectReported(1);
    expect(reported).toHaveBeenCalledWith(failure);
    expectNothingErased();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
    expectReported(1);
  });

  it("#551 対照: 同じ参加の期間の喪失で世代の読み取りが想定外の例外になったら、その例外を呼び出し元へ伝え、合図・消去をしない", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    const failure = new Error("[UNIT_TEST]5521世代の読み取りの失敗");
    const broken = failLoginGenerationRead(failure);
    try {
      expect(() =>
        confirmCaseAccessLossOnce(client, lossContext(loss, period)),
      ).toThrow(failure);
    } finally {
      broken.restore();
    }
    await settleTasks();

    expectNothingErased();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
  });

  it("#551: いまのログインでの確かめ直しの最中に届いた暫定の喪失は、確かめ直しの参加者の答えで取り下げず、もう一度確かめ直し、確かめられなくても残っている印を付けない", async () => {
    await acceptRejoin();
    const period = currentLossPeriod(client, USER, CASE);
    const changed = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(client, lossContext(changed, period));
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    // 確かめ直しの最中に、期間の更新の前に設けた待ちで、世代を読めない取得の非参加が届く
    const provisional = await fetchSummaryWithUnreadableLogin("outsider");
    confirmCaseAccessLossOnce(client, lossContext(provisional, period - 1));

    answerVerification(0, "participant");
    await settleTasks();
    // 別の根拠が合流したので、参加者の答えで取り下げず、もう一度確かめ直す
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);

    answerVerification(1, "unverified");
    await settleTasks();

    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expectNothingErased();
    expect(reported).not.toHaveBeenCalled();
  });

  it("#551: 暫定の喪失を残した後の、別のログインの喪失の確かめ直しが確かめられなくても、残っている印を付けず、後の参加者の取得で取り下げる", async () => {
    const period = await acceptRejoin();
    const provisional = await fetchSummaryWithUnreadableLogin("outsider");
    confirmCaseAccessLossOnce(client, lossContext(provisional, period));
    const changed = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(
      client,
      lossContext(changed, currentLossPeriod(client, USER, CASE)),
    );
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);

    answerVerification(0, "unverified");
    await settleTasks();

    expectNothingErased();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
    expect(reported).not.toHaveBeenCalled();
  });

  it.each([
    ["証明の後の別のログインの喪失（暫定）", true, 1],
    ["対照：同じ期間の別のログインの喪失", false, 0],
  ] as const)(
    "#551: 確かめ直しを始めるときにログインの世代を控えられなかったら、報告し、消さずに確かめ直しを始めない。後の参加者の取得で取り下げるのは暫定の喪失だけ（%s）",
    async (_label, carried, withdrawn) => {
      const period = carried
        ? await acceptRejoin()
        : currentLossPeriod(client, USER, CASE);
      const loss = await fetchSummary("outsider");
      loginAgainInOtherTab();
      const failure = new Error("[UNIT_TEST]5521世代の控えの失敗");
      // 1回目の読み取り（照らし合わせ）は本物のまま、2回目（確かめ直しの開始の控え）から失敗する
      const broken = failLoginGenerationRead(failure, { from: 2 });
      try {
        confirmCaseAccessLossOnce(client, lossContext(loss, period));
      } finally {
        broken.restore();
      }
      expect(broken.thrown()).toBe(1);
      await settleTasks();

      expect(verifyBySummaryFetch).not.toHaveBeenCalled();
      expectReported(1);
      expect(reported).toHaveBeenCalledWith(failure);
      expectNothingErased();

      const later = await fetchSummary("participant");
      deliverParticipant(later, false);
      await settleTasks();

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawn);
      if (withdrawn > 0)
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expectNothingErased();
    },
  );

  it("#551: 暫定の喪失の確かめ直しの参加者の答えを照らすときに世代の読み取りが想定外の例外になったら、報告して取り下げず、後の参加者の取得で取り下げる", async () => {
    const period = await acceptRejoin();
    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(client, lossContext(loss, period));
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);

    const failure = new Error("[UNIT_TEST]5521照らし合わせの失敗");
    const broken = failLoginGenerationRead(failure);
    try {
      answerVerification(0, "participant");
      await settleTasks();
    } finally {
      broken.restore();
    }
    expect(broken.thrown()).toBe(1);

    expectReported(1);
    expect(reported).toHaveBeenCalledWith(failure);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expectNothingErased();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
  });
});

describe("#551 いまのログインでの確かめ直しの答えの扱い", () => {
  /** 前のログインの非参加から、いまのログインで確かめ直しを始める（carried：受理した参加の証明の後に届いた、前の期間の待ちの答え） */
  async function startRecheck({ carried }: { carried: boolean }) {
    const period = carried
      ? await acceptRejoin()
      : currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(client, lossContext(loss, period));
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
  }

  it("#551: 確かめ直しの最中に別の根拠の非参加が届いたら、確かめ直しが確かめられなくても残っている印を付けず、もう一度確かめ直して、その非参加で1回だけ合図・消去する", async () => {
    await startRecheck({ carried: false });
    const independent = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(
      client,
      lossContext(independent, currentLossPeriod(client, USER, CASE)),
    );

    answerVerification(0, "unverified");
    await settleTasks();

    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);

    answerVerification(1, "lost");
    await settleTasks();

    expectErasedOnce();
    expect(noteDraftsRemain).not.toHaveBeenCalled();

    // 消えた後に書き直した下書きは、同じ参加の期間の後の取得の非参加で、もう一度は消さない
    rewriteRoomDrafts();
    const later = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(
      client,
      lossContext(later, currentLossPeriod(client, USER, CASE)),
    );
    await settleTasks();

    expectRewrittenKept();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(reported).not.toHaveBeenCalled();
  });

  it("#551: 確かめ直しの最中に後に始めた参加者の取得の答えが届き、確かめ直しが確かめられないで終わったら、未決のまま残し、後の参加者の取得でその案件だけを取り下げる", async () => {
    await startRecheck({ carried: false });
    const during = await fetchSummary("participant");
    deliverParticipant(during, false);

    answerVerification(0, "unverified");
    await settleTasks();

    expectNothingErased();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
    expect(reported).not.toHaveBeenCalled();
  });

  it.each([
    [
      "受理した参加の証明の後の確かめ直し：確かめ直しと重なって始めた取得の非参加は、もう一度確かめ直す",
      true,
      2,
      false,
    ],
    [
      "対照：同じ期間の確かめ直し：受理の後に届いた重なった取得の非参加で、1回だけ合図・消去する",
      false,
      1,
      true,
    ],
  ] as const)(
    "#551: 確かめ直しが参加者と受理された後に、その最中に始めた取得の非参加が届く（%s）",
    async (_label, carried, rechecks, erased) => {
      await startRecheck({ carried });
      const overlapping = await fetchSummary("outsider");

      answerVerification(0, "participant");
      await settleTasks();
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);

      confirmCaseAccessLossOnce(
        client,
        lossContext(overlapping, currentLossPeriod(client, USER, CASE)),
      );
      await settleTasks();

      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(rechecks);
      expect(announced()).toHaveLength(erased ? 1 : 0);
      expect(present(ROOM_DRAFTS)).toEqual(erased ? [] : ROOM_DRAFTS);
      expect(draftBody(OTHER_ROOM_DRAFT)).toBe(DRAFT_BODY);
      expect(noteDraftsRemain).not.toHaveBeenCalled();

      if (!erased) {
        // もう一度の確かめ直しが、いまのログインで非参加と答えたら、そこで1回だけ合図・消去する
        answerVerification(1, "lost");
        await settleTasks();
      }
      expectErasedOnce();
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      expect(reported).not.toHaveBeenCalled();
    },
  );

  it.each(["participant", "lost"] as const)(
    "#551: 受理した参加の証明の後の確かめ直しの間に、またログインし直したら（答えは %s）、誰の答えか見分けられないので未決のまま残し、残っている印を付けず、後のいまのログインの参加者の取得で取り下げる",
    async (verdict) => {
      await startRecheck({ carried: true });
      window.localStorage.setItem(GENERATION_KEY, `${NEW_LOGIN}-again`);

      answerVerification(0, verdict);
      await settleTasks();

      expectNothingErased();
      expect(withdrawAccessLoss).not.toHaveBeenCalled();

      const later = await fetchSummary("participant");
      deliverParticipant(later, false);
      await settleTasks();

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expectNothingErased();
      expect(reported).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["同じ期間の確かめ直し：残っている可能性を知らせる", "same", 1, 0],
    [
      "受理した参加の証明の後の確かめ直し：未決のまま残し、後の参加者の取得で取り下げる",
      "carried",
      0,
      1,
    ],
    ["対照：失敗の前に参加者に戻った：何も知らせない", "rejoined", 0, 1],
  ] as const)(
    "#551: 確かめ直しの取得が失敗したら、消さずに報告する（%s）",
    async (_label, kind, remains, withdrawn) => {
      await startRecheck({ carried: kind === "carried" });
      if (kind === "rejoined") {
        // 確かめ直しの最中に、それより後に始めた取得の参加者を描いた（その案件の喪失を取り下げ、参加の期間を進める）
        const rejoin = await fetchSummary("participant");
        deliverParticipant(rejoin, true);
      }
      const failure = new Error("[UNIT_TEST]5521確かめ直しの失敗");

      verificationFailures[0]?.(failure);
      await settleTasks();

      expectReported(1);
      expect(reported).toHaveBeenCalledWith(failure);
      expect(noteDraftsRemain).toHaveBeenCalledTimes(remains);
      if (remains > 0) expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);

      if (kind === "carried") {
        const later = await fetchSummary("participant");
        deliverParticipant(later, false);
        await settleTasks();
      }
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawn);
      if (withdrawn > 0)
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
    },
  );
});

describe("#551 確かめ直しの最中に届いた根拠の見分けと、開始の順", () => {
  it.each([
    [
      "番号のある根拠の後に、同じ時刻・同じ世代の番号の無い根拠（同じ根拠）",
      "withId",
      "noId",
      OLD_LOGIN,
      true,
    ],
    [
      "番号の無い根拠の後に、同じ時刻・同じ世代の番号のある根拠（同じ根拠）",
      "noId",
      "withId",
      OLD_LOGIN,
      true,
    ],
    [
      "同じ時刻・同じ世代で番号の違う2つの根拠（別の根拠）",
      "withId",
      "otherId",
      OLD_LOGIN,
      false,
    ],
    [
      "番号のある根拠の後に、同じ時刻で別の世代の番号の無い根拠（別の根拠）",
      "withId",
      "noId",
      NEW_LOGIN,
      false,
    ],
  ] as const)(
    "#551: %s：同じ根拠は合流させて確かめ直しを1回で決め、別の根拠ならもう一度確かめ直す",
    async (_label, first, second, secondLogin, merged) => {
      const period = currentLossPeriod(client, USER, CASE);
      const loss = await fetchSummary("outsider");
      const other = await fetchSummary("outsider");
      const base = lossContext(loss, period);
      const shape = (kind: "withId" | "noId" | "otherId") =>
        kind === "withId"
          ? base
          : kind === "noId"
            ? { ...base, evidenceId: undefined }
            : { ...base, evidenceId: other.id };
      recheckFrom(shape(first));
      confirmCaseAccessLossOnce(client, {
        ...shape(second),
        login: secondLogin,
      });

      answerVerification(0, "participant");
      await settleTasks();

      if (merged) {
        expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      } else {
        // 別の根拠：参加者の答えで取り下げず、もう一度確かめ直す。確かめられなければ、残っている可能性を知らせる
        expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        answerVerification(1, "unverified");
        await settleTasks();
        expect(noteDraftsRemain).toHaveBeenCalledTimes(1);
        expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
      }
      expect(announced()).toHaveLength(0);
      expect(draftsAllKept()).toBe(true);
      expect(reported).not.toHaveBeenCalled();
    },
  );

  it("#551: 確かめ直しの最中に、受理した参加の証明と重なる前の期間の非参加が合流したら、もう一度の確かめ直しが確かめられなくても残っている印を付けず、後の参加者の取得で取り下げる", async () => {
    const proof = await fetchSummary("participant");
    // 証明の後・期間の更新の前に始めた取得の非参加（受理と重なる）
    const overlapping = await fetchSummary("outsider");
    const periodAtOverlap = currentLossPeriod(client, USER, CASE);
    deliverParticipant(proof, true);
    const loss = await fetchSummary("outsider");
    recheckFrom(lossContext(loss, currentLossPeriod(client, USER, CASE)));
    confirmCaseAccessLossOnce(
      client,
      lossContext(overlapping, periodAtOverlap),
    );

    answerVerification(0, "participant");
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    answerVerification(1, "unverified");
    await settleTasks();

    expectNothingErased();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
    expect(reported).not.toHaveBeenCalled();
  });

  it("#551: 同じ期間の確かめ直しの参加者の答えを照らすときに世代の読み取りが想定外の例外になったら、取り下げず・残っている印も付けずに報告する", async () => {
    const loss = await fetchSummary("outsider");
    recheckFrom(lossContext(loss, currentLossPeriod(client, USER, CASE)));
    const failure = new Error("[UNIT_TEST]5521照らし合わせの失敗");
    const broken = failLoginGenerationRead(failure);
    try {
      answerVerification(0, "participant");
      await settleTasks();
    } finally {
      broken.restore();
    }

    expectReported(1);
    expect(reported).toHaveBeenCalledWith(failure);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expectNothingErased();
  });

  it("#551: 参加の証明より後に始め、期間の更新の後に描かれた取得の非参加は、確かめ直さずに1回だけ合図・消去する", async () => {
    const proof = await fetchSummary("participant");
    const loss = await fetchSummary("outsider");
    deliverParticipant(proof, true);

    confirmCaseAccessLossOnce(
      client,
      lossContext(loss, currentLossPeriod(client, USER, CASE)),
    );
    await settleTasks();

    expect(verifyBySummaryFetch).not.toHaveBeenCalled();
    expectErasedOnce();
    expect(noteDraftsRemain).not.toHaveBeenCalled();

    // 消えた後に書き直した下書きは、同じ参加の期間の後の取得の非参加で、もう一度は消さない
    rewriteRoomDrafts();
    const after = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(
      client,
      lossContext(after, currentLossPeriod(client, USER, CASE)),
    );
    await settleTasks();
    expectRewrittenKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#551: 受理した参加の証明の後の確かめ直しが参加者と受理された後に始めた取得の非参加は、確かめ直さずに1回だけ合図・消去する", async () => {
    const period = await acceptRejoin();
    const loss = await fetchSummary("outsider");
    recheckFrom(lossContext(loss, period));
    answerVerification(0, "participant");
    await settleTasks();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);

    const later = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(
      client,
      lossContext(later, currentLossPeriod(client, USER, CASE)),
    );
    await settleTasks();

    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expectErasedOnce();
    expect(noteDraftsRemain).not.toHaveBeenCalled();

    // 消えた後に書き直した下書きは、同じ参加の期間の後の取得の非参加で、もう一度は消さない
    rewriteRoomDrafts();
    const after = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(
      client,
      lossContext(after, currentLossPeriod(client, USER, CASE)),
    );
    await settleTasks();
    expectRewrittenKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#551: 番号をたどれない根拠の確かめ直しの最中に、それより後の時刻に始めた参加者の取得を描いたら、その案件だけを取り下げ、確かめ直しの古い答えでは消さない", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    recheckFrom({ ...lossContext(loss, period), evidenceId: undefined });
    const rejoin = await fetchSummary("participant");
    deliverParticipant(rejoin, true);

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);

    answerVerification(0, "lost");
    await settleTasks();

    expectNothingErased();
  });

  it("#551: 確かめ直しの最中に、参加者の取得より後に始めた非参加が合流していたら、その参加者を描いても取り下げない", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    recheckFrom(lossContext(loss, period));
    const rejoin = await fetchSummary("participant");
    const newer = await fetchSummary("outsider");
    confirmCaseAccessLossOnce(client, lossContext(newer, period));
    deliverParticipant(rejoin, true);

    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(currentLossPeriod(client, USER, CASE)).toBe(period);
    expectNothingErased();

    // 確かめ直しの参加者の答えでも取り下げず、合流した後の非参加をもう一度確かめ直す
    answerVerification(0, "participant");
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expectNothingErased();

    // もう一度の確かめ直しが非参加なら、1回だけ合図・消去し、古い参加者の答えで期間を進めない
    answerVerification(1, "lost");
    await settleTasks();
    expectErasedOnce();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(currentLossPeriod(client, USER, CASE)).toBe(period);
  });
});

describe("#551 参加者に戻ったときの、暫定の喪失の決着と参加の期間", () => {
  /** 受理した参加の証明の後に、世代を読めない取得の非参加を暫定の喪失として残す */
  async function leaveProvisional() {
    const period = await acceptRejoin();
    const provisional = await fetchSummaryWithUnreadableLogin("outsider");
    confirmCaseAccessLossOnce(client, lossContext(provisional, period));
    await settleTasks();
    expectNothingErased();
  }

  it("#551: 同じ期間の確かめ直しが参加者と受理された後に、参加者を描いても、もう一度は取り下げない", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(client, lossContext(loss, period));
    answerVerification(0, "participant");
    await settleTasks();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);

    const rejoin = await fetchSummary("participant");
    deliverParticipant(rejoin, true);
    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);
    expectNothingErased();
  });

  it("#551: いまのログインで確かめ直して合図・消去を済ませた喪失は、後に参加者を描いても取り下げない", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(client, lossContext(loss, period));
    answerVerification(0, "lost");
    await settleTasks();
    expectErasedOnce();

    const rejoin = await fetchSummary("participant");
    deliverParticipant(rejoin, true);
    await settleTasks();

    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);
  });

  it("#551: 暫定の喪失より前に始めた参加者を描いたら、取り下げずに参加の期間を進めて暫定の喪失を持ち越し、後の参加者の取得で1回だけ取り下げる", async () => {
    const before = await fetchSummary("participant");
    await leaveProvisional();
    const period = currentLossPeriod(client, USER, CASE);
    deliverParticipant(before, true);
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    const again = await fetchSummary("participant");
    deliverParticipant(again, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expectNothingErased();
  });

  it.each([
    ["後の参加者の取得の通知だけ", "notify"],
    ["後の参加者の取得を描く", "draw"],
    ["画面の外の確かめで参加者と分かる", "outside"],
  ] as const)(
    "#551: 暫定の喪失を後の参加者で取り下げたら、その後の参加者の答えでは、もう一度は取り下げない（%s）",
    async (_label, mode) => {
      await leaveProvisional();
      const later = await fetchSummary("participant");
      if (mode === "outside")
        startCaseParticipationPeriod(client, USER, CASE, later);
      else deliverParticipant(later, mode === "draw");
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);

      const again = await fetchSummary("participant");
      deliverParticipant(again, false);
      const more = await fetchSummary("participant");
      deliverParticipant(more, true);
      await settleTasks();

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expectNothingErased();
    },
  );

  it("#551: 暫定の喪失を取り下げて参加の期間を進めた後の、別のログインの喪失の確かめ直しが確かめられなければ、残っている可能性を知らせる", async () => {
    await leaveProvisional();
    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);

    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(
      client,
      lossContext(loss, currentLossPeriod(client, USER, CASE)),
    );
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    answerVerification(0, "unverified");
    await settleTasks();

    expect(noteDraftsRemain).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
  });

  it("#551: 暫定の喪失を取り下げる参加者の世代の読み取りが想定外の例外になったら、報告して取り下げず、後の参加者の取得で取り下げる", async () => {
    await leaveProvisional();
    const later = await fetchSummary("participant");
    const failure = new Error(
      "[UNIT_TEST]5521参加者の世代の照らし合わせの失敗",
    );
    const broken = failLoginGenerationRead(failure);
    try {
      deliverParticipant(later, false);
    } finally {
      broken.restore();
    }

    expectReported(1);
    expect(reported).toHaveBeenCalledWith(failure);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    const again = await fetchSummary("participant");
    deliverParticipant(again, false);
    await settleTasks();

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expectNothingErased();
  });

  it("#551: 前の参加の期間に確かめられなかった拒否は、いまの期間の確かめ直しに合流させない（確かめ直しの参加者の答えで取り下げる）", async () => {
    const periodAtDenial = currentLossPeriod(client, USER, CASE);
    const denial = await fetchSummary("outsider");
    await acceptRejoin();
    const loss = await fetchSummary("outsider");
    loginAgainInOtherTab();
    confirmCaseAccessLossOnce(
      client,
      lossContext(loss, currentLossPeriod(client, USER, CASE)),
    );
    noteUnresolvedDenial(client, lossContext(denial, periodAtDenial));

    answerVerification(0, "participant");
    await settleTasks();

    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expectNothingErased();
  });
});

describe("#551 根拠の見分けの境目（番号の無い根拠・前の確かめ直しの根拠・合図の後の暫定の喪失）", () => {
  /** 指定の時刻に取得を始める（時計を戻しても取得が起きるよう、前の答えを古い扱いにする） */
  async function fetchSummaryStartingAt(
    answer: "participant" | "outsider",
    startAt: number,
  ): Promise<LossEvidence> {
    clock.now = startAt - 1_000;
    client
      .getQueryCache()
      .find({ queryKey: SUMMARY_KEY, exact: true })
      ?.invalidate();
    const evidence = await fetchSummary(answer);
    expect(evidence.since).toBe(startAt);
    return evidence;
  }

  it.each([
    ["喪失と同じ時刻", 0],
    ["時計が戻った", -1_000],
  ] as const)(
    "#551: 番号の無い喪失の根拠の確かめ直しの最中に、確かめ直しより後に始めた参加者を描いても、時刻が後と言えなければ（%s）取り下げず期間も進めず、合流した非参加の確かめ直しの参加者の答えで1回だけ取り下げる",
    async (_label, offset) => {
      const period = currentLossPeriod(client, USER, CASE);
      const loss = await fetchSummary("outsider");
      recheckFrom({ ...lossContext(loss, period), evidenceId: undefined });
      const rejoin = await fetchSummaryStartingAt(
        "participant",
        loss.since + offset,
      );
      deliverParticipant(rejoin, true);

      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      expect(currentLossPeriod(client, USER, CASE)).toBe(period);
      expectNothingErased();

      // 確かめ直しの答えの前に、後に始めた別の非参加が届く：合流して、確かめ直しの参加者の答えでは決めず、もう一度確かめ直す
      const newer = await fetchSummary("outsider");
      confirmCaseAccessLossOnce(client, lossContext(newer, period));
      expectNothingErased();
      answerVerification(0, "participant");
      await settleTasks();
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
      expect(withdrawAccessLoss).not.toHaveBeenCalled();

      answerVerification(1, "participant");
      await settleTasks();

      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);
      expectNothingErased();
    },
  );

  it("#551 対照: 番号の無い喪失の根拠の確かめ直しの最中に、喪失より後の時刻に始めた参加者を描いたら、すぐにその案件だけを1回取り下げて期間を進める", async () => {
    const period = currentLossPeriod(client, USER, CASE);
    const loss = await fetchSummary("outsider");
    recheckFrom({ ...lossContext(loss, period), evidenceId: undefined });
    const rejoin = await fetchSummaryStartingAt(
      "participant",
      loss.since + 1_000,
    );
    deliverParticipant(rejoin, true);

    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);

    // 期間を進めた後の、確かめ直しの古い答えでは消さない
    answerVerification(0, "lost");
    await settleTasks();
    expectNothingErased();
  });

  it("#551: 前の確かめ直しが未決を残さず終わった後に暫定の喪失を残したら、その根拠で決め直し、後のいまのログインの参加者で1回取り下げ、参加より前に始めた同じ期間の拒否では消さない", async () => {
    const beforeProof = await acceptRejoin();
    const period = currentLossPeriod(client, USER, CASE);
    const earlier = await fetchSummary("outsider");
    const provisional = await fetchSummaryWithUnreadableLogin("outsider");
    loginAgainInOtherTab();
    const beforeParticipant = await fetchSummary("outsider");
    const participant = await fetchSummary("participant");

    // 前のログインの非参加を、いまのログインで確かめ直す → 確かめられない（同じ期間なので、残っている可能性を知らせる）
    confirmCaseAccessLossOnce(client, lossContext(earlier, period));
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    answerVerification(0, "unverified");
    await settleTasks();
    expect(noteDraftsRemain).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);

    // 期間の更新の前に設けた待ちで、世代を読めない取得の非参加が届く（暫定の喪失）
    confirmCaseAccessLossOnce(client, lossContext(provisional, beforeProof));
    await settleTasks();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();

    // 暫定の喪失より後に始めた、いまのログインの参加者の取得の通知だけで、その案件の分を1回取り下げ、期間を進める
    deliverParticipant(participant, false);
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(currentLossPeriod(client, USER, CASE)).toBe(period + 1);

    // 参加者の取得より前に始めた、前の期間の拒否は使わない（確かめ直し・合図・消去をしない）
    confirmCaseAccessLossOnce(client, lossContext(beforeParticipant, period));
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(announced()).toHaveLength(0);
    expect(draftsAllKept()).toBe(true);
    expect(noteDraftsRemain).toHaveBeenCalledTimes(1);
    expect(requestAccessLossReload).not.toHaveBeenCalled();
  });

  it("#551: 部屋が分からず合図だけを済ませた喪失の後に、別のログインの根拠で確かめ直している最中に、前の期間の待ちから世代を読めない拒否が届いても合流させず、確かめ直しを1回で終える", async () => {
    const beforeProof = await acceptRejoin();
    const period = currentLossPeriod(client, USER, CASE);
    const changed = await fetchSummary("outsider");
    const provisional = await fetchSummaryWithUnreadableLogin("outsider");
    loginAgainInOtherTab();
    const announcedLoss = await fetchSummary("outsider");

    // いまのログインの喪失：部屋が分からないので、合図だけを済ませる（下書きは消さない）
    confirmCaseAccessLossOnce(client, {
      ...lossContext(announcedLoss, period),
      roomId: null,
    });
    await settleTasks();
    expect(announced()).toEqual([{ v: 1, userId: USER, caseId: CASE }]);
    expect(draftsAllKept()).toBe(true);

    // 部屋が分かる、前のログインの根拠：いまのログインで確かめ直す
    confirmCaseAccessLossOnce(client, lossContext(changed, period));
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    // 合図を済ませた喪失の後の暫定の喪失は、確かめ直しに合流させない
    confirmCaseAccessLossOnce(client, lossContext(provisional, beforeProof));
    answerVerification(0, "unverified");
    await settleTasks();

    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(announced()).toHaveLength(1);
    expect(draftsAllKept()).toBe(true);
    // 確かめられず、下書きを消していないので、残っている可能性を1回だけ知らせる
    expect(noteDraftsRemain).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
  });
});
