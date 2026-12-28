// 見張りの公開関数だけを通して、参加の再確認と取得の答えが届く順で起きる2つの不具合を固定する。
//   (1) 再確認の最中に始めた独立した取得の非参加が、再確認が参加者と受理されて参加の期間が進んだ後に、前の期間の答えとして届く：
//       その古い答えだけで合図・下書きの消去をせず、新たに1回確かめ直して決める。受理の後に始めた取得の非参加は従来どおり通す。
//   (2) 再確認が未決のまま終わった後に、ログインの世代を読めない参加者の答えが画面に描かれる：それだけでは取り下げず、
//       次の同じログインの参加者の答えで、その案件の暫定の喪失だけを1回取り下げる。
// 取得の番号は、見張りを入れた QueryClient で概要を実際に取得し、見張りが控えた開始の組から読む（番号を手で決めない）。
// 概要の直接の確かめ（verifyBySummaryFetch）だけを差し替え、答える順を手で決める。合図はチャンネルの送信、消去は保存先の残り、
// 取り下げは入口の差し替えへの呼び出しで数える。データはすべて架空（[UNIT_TEST]・テスト用の利用者）。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdAccessLossReload,
  noteDraftsRemain,
  withdrawAccessLoss,
} from "../access-loss/reload-after-access-loss";
import { TEST_USER } from "../../test/auth-handlers";
import {
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
  outsiderSummary,
} from "../../test/case-handlers";
import { FakeBroadcastChannel } from "../../test/fake-broadcast-channel";
import {
  confirmCaseAccessLossOnce,
  currentLossPeriod,
  evidenceAtSummaryFetch,
  installCaseAccessLossMonitor,
  noteParticipantAnswer,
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
// 読み込み直しを起こさず、取り下げ・残っている印・保留の呼び出しだけを数える
vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  noteDraftsRemain: vi.fn(),
  holdAccessLossReload: vi.fn(() => () => undefined),
  withdrawAccessLoss: vi.fn(),
}));

const N = 7301;
const USER = TEST_USER.id;
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = caseRoomId(N + 1);
const PARENT = "01JTESTMSG7301000000000RP1";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const OLD_LOGIN = "unit-test-generation-old";
const NEW_LOGIN = "unit-test-generation-new";
// キーは本番の関数を使わず、リテラルで独立に書く
const SUMMARY_KEY = ["cases", "summary", USER, CASE];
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
/** 別の案件の部屋の下書き（その案件の部屋だけを消すことの対照） */
const OTHER_ROOM_DRAFT = `internal-system:draft:v1:${USER}:room:${OTHER_ROOM}`;

let client: QueryClient;
let uninstall: () => void;
let clock: { now: number };
let reported: ReturnType<typeof vi.fn>;
/** 差し替えた直接の確かめの、呼ばれた順の答え口 */
let verifications: ((verdict: CaseAccessVerdict) => void)[];

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);
const announced = () => FakeBroadcastChannel.sent(CHANNEL);

function saveDrafts() {
  for (const key of [...ROOM_DRAFTS, OTHER_ROOM_DRAFT])
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: "[UNIT_TEST]書きかけ", updatedAt: Date.now() }),
    );
}

/** 別のタブで同じ利用者がログインし直した（同じ端末の保存先の世代の書き換え） */
function loginAgainInOtherTab() {
  window.localStorage.setItem(GENERATION_KEY, NEW_LOGIN);
}

/** 進行中の確かめのうち、index 番目に始めたものへ答える */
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

/** 取得の開始で、ログインの世代の読み取りだけが拒否される（その取得の世代を読めない） */
async function fetchSummaryWithUnreadableLogin(
  answer: "participant" | "outsider",
): Promise<LossEvidence> {
  const getItem = Storage.prototype.getItem;
  let thrown = false;
  const spy = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(function (this: Storage, key: string) {
      if (key === GENERATION_KEY && !thrown) {
        thrown = true;
        throw new DOMException(
          "[UNIT_TEST]保存先の読み取りの拒否",
          "SecurityError",
        );
      }
      return getItem.call(this, key);
    });
  try {
    return await fetchSummary(answer);
  } finally {
    spy.mockRestore();
    // 狙った取得の開始で、実際に読み取りが拒否されたこと
    expect(thrown).toBe(true);
  }
}

/** 取得の答えを、確定した喪失として見張りへ渡すときの文脈（期間は取得を始めた時点のもの） */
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

/** 画面が参加者の答えを受けたときと同じ順：取得の通知を先に、描いたときだけ参加者に戻ったことを伝える */
function deliverParticipant(evidence: LossEvidence, drawn: boolean) {
  noteParticipantAnswer(client, USER, CASE, evidence);
  if (drawn) startCaseParticipationPeriod(client, USER, CASE, evidence);
}

beforeEach(() => {
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  FakeBroadcastChannel.clearSent();
  window.localStorage.clear();
  window.localStorage.setItem(GENERATION_KEY, OLD_LOGIN);
  clock = { now: 1_700_000_000_000 };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
  verifications = [];
  const verifySummary: (caseId: string) => Promise<CaseAccessVerdict> =
    verifyBySummaryFetch;
  vi.mocked(verifySummary).mockReset();
  vi.mocked(verifySummary).mockImplementation(
    () =>
      new Promise<CaseAccessVerdict>((resolve) => {
        verifications.push(resolve);
      }),
  );
  vi.mocked(withdrawAccessLoss).mockReset();
  vi.mocked(noteDraftsRemain).mockReset();
  vi.mocked(holdAccessLossReload).mockReset();
  vi.mocked(holdAccessLossReload).mockReturnValue(() => undefined);
  // 下書きは、どの喪失の根拠よりも前に書かれている
  saveDrafts();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  uninstall = installCaseAccessLossMonitor(client);
});

afterEach(() => {
  uninstall();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * 前のログインの非参加 L から、いまのログインで再確認 R を始める。R の前に始めた参加者の取得 P が R の最中に描かれ、
 * 期間の更新を R の答えまで待たせる。concurrent なら、R の最中に独立した取得 X（非参加）を始めておく。
 * R が参加者を返して受理され、参加の期間が進んだところで止める
 */
async function rejoinAfterRecheck({ concurrent }: { concurrent: boolean }) {
  clock.now += 1_000;
  const periodAtLoss = currentLossPeriod(client, USER, CASE);
  const loss = await fetchSummary("outsider");
  clock.now += 1_000;
  loginAgainInOtherTab();
  clock.now += 1_000;
  const participant = await fetchSummary("participant");
  clock.now += 1_000;
  confirmCaseAccessLossOnce(client, lossContext(loss, periodAtLoss));
  // 別のログインの根拠なので、合図・消去の前にいまのログインで再確認を1回始める
  expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
  expect(verifyBySummaryFetch).toHaveBeenLastCalledWith(CASE);
  clock.now += 1_000;
  const periodAtConcurrent = currentLossPeriod(client, USER, CASE);
  const concurrentFetch = concurrent ? await fetchSummary("outsider") : null;
  deliverParticipant(participant, true);
  // P は R より前に始めた取得なので、期間の更新は R の答えまで待つ
  expect(currentLossPeriod(client, USER, CASE)).toBe(periodAtConcurrent);
  answerVerification(0, "participant");
  await settleTasks();
  // 前提：R の参加者が受理され、その案件だけを取り下げ、次の参加の期間が始まった
  expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
  expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
  expect(currentLossPeriod(client, USER, CASE)).toBe(periodAtConcurrent + 1);
  expect(announced()).toHaveLength(0);
  expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
  return {
    concurrent:
      concurrentFetch === null
        ? null
        : lossContext(concurrentFetch, periodAtConcurrent),
  };
}

describe("再確認の最中に始めた独立した取得の非参加が、参加の期間の更新の後に届く", () => {
  it.each([
    ["新たな再確認が参加者", "participant"],
    ["新たな再確認が非参加", "lost"],
  ] as const)(
    "古い非参加だけでは合図・消去をせず、新たに1回確かめ直して決める（%s）",
    async (_label, recheck) => {
      const { concurrent } = await rejoinAfterRecheck({ concurrent: true });
      if (concurrent === null) throw new Error("[UNIT_TEST]X を始めていない");
      clock.now += 1_000;
      confirmCaseAccessLossOnce(client, concurrent);
      await settleTasks();
      // R と重なって始めた取得の答えは、受理した参加より新しいと言えない：合図・消去をせず、いまのログインで確かめ直す
      expect(announced()).toHaveLength(0);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
      expect(verifyBySummaryFetch).toHaveBeenLastCalledWith(CASE);
      answerVerification(1, recheck);
      await settleTasks();
      // 確かめ直しは1回だけ（重ねない）
      expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
      if (recheck === "participant") {
        // 参加者なら保護：合図も消去もしない。取り下げるならその案件だけ
        expect(announced()).toHaveLength(0);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        for (const call of vi.mocked(withdrawAccessLoss).mock.calls)
          expect(call).toEqual([USER, CASE]);
      } else {
        // 新たな非参加なら、そこで1回だけ合図し、その案件の部屋の下書きだけを消す
        expect(announced()).toHaveLength(1);
        expect(present(ROOM_DRAFTS)).toEqual([]);
        expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      }
      expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      expect(reported).not.toHaveBeenCalled();
    },
  );

  it("対照：受理の後に始めた独立した取得の非参加は、確かめ直さずに合図・消去を1回行う", async () => {
    await rejoinAfterRecheck({ concurrent: false });
    clock.now += 1_000;
    const period = currentLossPeriod(client, USER, CASE);
    const later = await fetchSummary("outsider");
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, lossContext(later, period));
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
    expect(announced()).toHaveLength(1);
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });
});

/**
 * 前のログインの非参加 L から、いまのログインで再確認 R を始める。R の最中に参加者の答えが届き、R が非参加を返すが、
 * どちらが新しいか決められないので、暫定の喪失を未決のまま残して R を終える
 */
async function untilUndecided() {
  clock.now += 1_000;
  const periodAtLoss = currentLossPeriod(client, USER, CASE);
  const loss = await fetchSummary("outsider");
  clock.now += 1_000;
  loginAgainInOtherTab();
  clock.now += 1_000;
  const earlier = await fetchSummary("participant");
  clock.now += 1_000;
  confirmCaseAccessLossOnce(client, lossContext(loss, periodAtLoss));
  expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
  deliverParticipant(earlier, false);
  answerVerification(0, "lost");
  await settleTasks();
  // 前提：未決のまま終わった（取り下げず、合図・消去もせず、旧方式の「残っている」の印も立てない。確かめ直しを重ねない）
  expect(verifyBySummaryFetch).toHaveBeenCalledTimes(1);
  expect(withdrawAccessLoss).not.toHaveBeenCalled();
  expect(announced()).toHaveLength(0);
  expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
  expect(noteDraftsRemain).not.toHaveBeenCalled();
}

describe("未決で終えた再確認の後に、ログインの世代を読めない参加者の答えが届く", () => {
  it.each([
    ["読めない答えが画面に描かれ、次がいまのログインの参加者", true, false, 1],
    [
      "対照：読めない答えは描かれず（取得の通知だけ）、次がいまのログインの参加者",
      false,
      false,
      1,
    ],
    ["対照：読めない答えが描かれ、次も世代を読めない参加者", true, true, 0],
  ] as const)(
    "読めない参加だけでは取り下げず、後の本人の参加確認でその案件だけを取り下げる（%s）",
    async (_label, drawn, unreadableLater, withdrawn) => {
      await untilUndecided();
      clock.now += 1_000;
      const unreadable = await fetchSummaryWithUnreadableLogin("participant");
      deliverParticipant(unreadable, drawn);
      // いまのログインの参加と言えないので、この時点では取り下げない
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      clock.now += 1_000;
      const later = unreadableLater
        ? await fetchSummaryWithUnreadableLogin("participant")
        : await fetchSummary("participant");
      // 画面はすでに参加者を描いているので、次の答えは取得の通知だけで届く
      deliverParticipant(later, false);
      await settleTasks();
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawn);
      if (withdrawn > 0)
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      // 取り下げは暫定の喪失の決着だけ：合図・消去・旧方式の印は行わない
      expect(announced()).toHaveLength(0);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
    },
  );
});

describe("未決の後に始めた非参加 D が、世代不明の参加 B2 の描画の後に古い期間で届く", () => {
  it("D だけでは合図・消去をせず、次のいまのログインの参加で1回だけ取り下げる", async () => {
    await untilUndecided();
    clock.now += 1_000;
    const periodAtD = currentLossPeriod(client, USER, CASE);
    const d = await fetchSummary("outsider");
    clock.now += 1_000;
    const b2 = await fetchSummaryWithUnreadableLogin("participant");
    deliverParticipant(b2, true);
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, lossContext(d, periodAtD));
    await settleTasks();
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    clock.now += 1_000;
    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });
});

describe("古い期間の concurrent を確定した後の、2回目の再確認", () => {
  it("再確認の最中に同じ根拠が再度来ても、確かめ直しを増やさない", async () => {
    const { concurrent } = await rejoinAfterRecheck({ concurrent: true });
    if (concurrent === null) throw new Error("[UNIT_TEST]X を始めていない");
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, concurrent);
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, concurrent);
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    answerVerification(1, "participant");
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });

  it("2回目の再確認が unverified で終わっても合図・消去・旧方式の印をせず、後のいまのログインの参加で改めて取り下げる", async () => {
    const { concurrent } = await rejoinAfterRecheck({ concurrent: true });
    if (concurrent === null) throw new Error("[UNIT_TEST]X を始めていない");
    // rejoinAfterRecheck の中の R による取り下げ（1回目）と区別する
    const withdrawnBefore = vi.mocked(withdrawAccessLoss).mock.calls.length;
    expect(withdrawnBefore).toBe(1);
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, concurrent);
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    answerVerification(1, "unverified");
    await settleTasks();
    expect(verifyBySummaryFetch).toHaveBeenCalledTimes(2);
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawnBefore);
    clock.now += 1_000;
    const later = await fetchSummary("participant");
    deliverParticipant(later, false);
    await settleTasks();
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(withdrawnBefore + 1);
    expect(withdrawAccessLoss).toHaveBeenLastCalledWith(USER, CASE);
    expect(announced()).toHaveLength(0);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(reported).not.toHaveBeenCalled();
  });
});
