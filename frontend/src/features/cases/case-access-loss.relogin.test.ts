// #151（レビュー5回目 重大1）：本人のアーカイブの後の、画面の外の資格の確かめ（見張り）と、別のタブでのログインし直し。
// 経路A：確かめ（概要の取得）を始めた後に、別のタブで同じ利用者がログインし直し、同じ部屋に新しい下書きを保存した。その後に古い 404 が届く。
//   本人の POST の失敗が、404 より前でも後でも、新しいセッションの下書きを消さず、ほかのタブへの合図も送らない。拒否を受けた中身は隠して、読み込み直しで確かめ直す。
// 経路B：ログインの世代がまだ無い（記録なし）まま操作を始め、別のタブのログインで世代の書き込みだけが失敗した。記録なし同士を同じセッションと見なさない。
// 対照：ログインし直していなければ、喪失として従来どおり（下書きを消し、合図を送り、読み込み直しを求める）。
// 質問48（利用者の回答 A。2026-12-17）：別のログインと見分けた（世代が替わった・消えた）ときは、いまのログインで概要を確かめ直し、
//   いまのログインでも喪失が確定したら、従来どおり消して合図を送る（既存の保護）。参加者なら消さない。確かめられなければ消さずに知らせる。
//   見分けられない（控えが無い・照合の時だけ保存先を読めない）ときは、確かめ直さず、消さずに「残っている可能性」を知らせる（noteDraftsRemain）。
// 別のタブは、同じ端末の保存先（localStorage）の書き換えで表す。データは架空（testuser_・[UNIT_TEST]）。
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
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
  holdAccessLossReload,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../access-loss/reload-after-access-loss";
import { fetchLatestReplies } from "../messages/api/message-api";
import { TEST_USER } from "../../test/auth-handlers";
import {
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
} from "../../test/case-handlers";
import {
  renewLoginGeneration,
  renewLoginGenerationIfPending,
} from "../auth/login-generation";
import {
  openDraftStorage,
  setBeforeDraftWrite,
  writeDraft,
} from "../drafts/draft-storage";
import { FakeBroadcastChannel } from "../../test/fake-broadcast-channel";
import { apiErrorResponse, message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { captureLoginGeneration } from "../auth/login-generation";
import {
  afterOwnArchive,
  beginOwnArchive,
  type OwnArchiveOperation,
} from "./case-own-archive";
import {
  confirmCaseAccessLossOnce,
  currentLossPeriod,
  installCaseAccessLossMonitor,
  startCaseParticipationPeriod,
} from "./case-access-loss-monitor";

// 読み込み直しの保留（holdAccessLossReload）の解除は、呼ばれた順を確かめるために記録する。入口（requestAccessLossReload）を
// 置き換えているので、本物の保留も待機が無く何もしない（置き換えても動きは同じ）
const hold = vi.hoisted(() => ({ release: vi.fn() }));
vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  noteDraftsRemain: vi.fn(),
  withdrawAccessLoss: vi.fn(),
  holdAccessLossReload: vi.fn(() => hold.release),
}));

const N = 5515;
const USER = TEST_USER.id;
const OTHER_USER = "01JTESTUSER551500000000RL2";
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = "01JTESTROOM551500000000RL2";
const PARENT = "01JTESTMSG5515000000000RP1";
const CHANNEL = "internal-system:access-loss:v1";
// 世代のキーは本番の定数を使わず、リテラルで独立に書く
const GENERATION_KEY = "internal-system:login-generation:v1";

const SESSION = {
  user: TEST_USER,
  mustChangePassword: false,
  reauthenticatedAt: null,
  permissions: [],
};
const threadKey = (parentId: string) => ["messages", "thread", parentId];
const draftKey = (userId: string, scope: string) =>
  `internal-system:draft:v1:${userId}:${scope}`;
/** 新しいセッションで保存した、この案件の部屋の投稿と返信の下書き */
const ROOM_DRAFTS = [
  draftKey(USER, `room:${ROOM}`),
  draftKey(USER, `thread:${ROOM}:${PARENT}`),
];
/** どの場合も残すもの：ほかの部屋・ほかの利用者 */
const OTHER_DRAFTS = [
  draftKey(USER, `room:${OTHER_ROOM}`),
  draftKey(OTHER_USER, `room:${ROOM}`),
];
const NEW_BODY = "[UNIT_TEST]5515新しいセッションの下書き";

function saveDrafts(keys: string[]) {
  for (const key of keys)
    window.localStorage.setItem(
      key,
      JSON.stringify({ body: NEW_BODY, updatedAt: Date.now() }),
    );
}
const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);

let generationSerial = 0;
/** 別のタブで、同じ利用者がログインし直した（世代を書き換えた） */
function otherTabLogsIn() {
  generationSerial += 1;
  window.localStorage.setItem(
    GENERATION_KEY,
    `unit-test-generation-${generationSerial}`,
  );
}
/** 別のタブのログインで、世代を消した後の書き込みだけが失敗した（容量超過など） */
function otherTabLoginFailsToWrite() {
  window.localStorage.removeItem(GENERATION_KEY);
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 2回目からの概要の答え（いまのログインでの確かめ直し） */
type Recheck = "participant" | "notFound" | "lost" | 500;
type Summary = {
  calls: number;
  gate: Promise<void> | null;
  recheck: Recheck;
  /** 確かめ直しの応答の前に行うこと（利用者の切り替えなど） */
  beforeRecheck: (() => void) | null;
};
/** 概要の確かめ。最初の応答は 404（アーカイブ・喪失と同じ見え方）で、gate で遅らせる。2回目からは recheck の答え */
function respondSummaryNotFound(): Summary {
  const state: Summary = {
    calls: 0,
    gate: null,
    recheck: "notFound",
    beforeRecheck: null,
  };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      if (state.calls === 1) {
        if (state.gate !== null) await state.gate;
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5515概要の404");
      }
      state.beforeRecheck?.();
      if (state.recheck === "participant")
        return HttpResponse.json(caseSummary(N));
      if (state.recheck === "lost")
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      if (state.recheck === 500)
        return apiErrorResponse(500, "INTERNAL", "[UNIT_TEST]5515概要の500");
      return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5515概要の404");
    }),
  );
  return state;
}

function repliesData() {
  const parent = message(1, { id: PARENT, roomId: ROOM, replyCount: 1 });
  return {
    parent,
    replies: [reply(parent, 1)],
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
    caseRoom: true,
    caseId: CASE,
  };
}

let client: QueryClient;
let uninstall: () => void;

beforeEach(() => {
  vi.mocked(requestAccessLossReload).mockClear();
  vi.mocked(noteDraftsRemain).mockClear();
  vi.mocked(withdrawAccessLoss).mockClear();
  vi.mocked(holdAccessLossReload).mockClear();
  hold.release.mockClear();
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
});

/** 案件の部屋の返信を表示していて、取り直しが 404 になる → 見張りが概要の確かめを始める（応答は gate で保留） */
async function startOutsideVerification(): Promise<{
  summary: Summary;
  release: () => void;
}> {
  await client.fetchQuery({
    queryKey: threadKey(PARENT),
    queryFn: () => Promise.resolve(repliesData()),
  });
  const summary = respondSummaryNotFound();
  const gate = deferred();
  summary.gate = gate.promise;
  server.use(
    http.get("/api/messages/:messageId/replies", () =>
      apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5515返信の404"),
    ),
  );
  await client
    .fetchQuery({
      queryKey: threadKey(PARENT),
      queryFn: () => fetchLatestReplies(PARENT),
      staleTime: 0,
    })
    .catch(() => undefined);
  await vi.waitFor(() => expect(summary.calls).toBe(1));
  return { summary, release: gate.release };
}

/** 確かめの応答が届き、見張りが処理を終えるまで待つ */
async function settle() {
  await vi.waitFor(() =>
    expect(client.getQueryData(threadKey(PARENT))).toBeUndefined(),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function expectNewSessionKept() {
  expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
  expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
  expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  // 拒否を受けた中身は隠し、読み込み直しで確かめ直す（確定の扱いではない）
  expect(client.getQueryData(threadKey(PARENT))).toBeUndefined();
  expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
}

/** いまのログインでも喪失が確定した：その部屋の投稿・返信の下書きを消し、合図を1回送る。ほかの部屋・ほかの利用者は残す */
function expectErasedInCurrentLogin() {
  expect(present(ROOM_DRAFTS)).toEqual([]);
  expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
  expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  expect(client.getQueryData(threadKey(PARENT))).toBeUndefined();
  expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  expect(noteDraftsRemain).not.toHaveBeenCalled();
}

/** 確かめ直しの答えが出て、その後の処理が終わるまで待つ */
async function settleRecheck(summary: Summary) {
  await vi.waitFor(() => expect(summary.calls).toBe(2));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

type Order = "POST の失敗が 404 より後" | "POST の失敗が 404 より前";
const orders: Order[] = [
  "POST の失敗が 404 より後",
  "POST の失敗が 404 より前",
];

async function runPathA(
  order: Order,
  relogin: () => void,
  begin: () => OwnArchiveOperation,
  recheck: Recheck = "participant",
): Promise<Summary> {
  const operation = begin();
  const { summary, release } = await startOutsideVerification();
  summary.recheck = recheck;
  relogin();
  saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
  if (order === "POST の失敗が 404 より前") operation.failed();
  release();
  await settle();
  if (order === "POST の失敗が 404 より後") operation.failed();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return summary;
}

describe("#151 レビュー5回目 重大1 経路A：確かめの応答が、別のタブのログインし直しより後に届く", () => {
  it.each(orders)(
    "#151 重大1 A・質問48（%s）: いまのログインで確かめ直して参加者なら、新しいセッションの部屋の投稿・返信の下書きを消さず、合図も送らない。中身は隠して読み込み直す",
    async (order) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = await runPathA(order, otherTabLogsIn, () =>
        beginOwnArchive(client, USER, CASE),
      );
      await settleRecheck(summary);
      expectNewSessionKept();
      expect(noteDraftsRemain).not.toHaveBeenCalled();
    },
  );

  it("#151 重大1 A（本人の操作なし）: 本人のアーカイブが無くても、ログインし直しより前に始めた確かめの 404 で、新しいセッションの下書きを消さない（確かめ直しは参加者）", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "participant";
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    await settleRecheck(summary);
    expectNewSessionKept();
  });

  it("#151 重大1 A（遅い成功）: ログインし直しの後に本人の POST が成功しても、下書きを消さず、合図も送らない（同じセッションの成功なので、確かめ直しもしない。静的レビュー 重大3）", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const operation = beginOwnArchive(client, USER, CASE);
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "participant";
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    operation.succeeded();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(summary.calls).toBe(1);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
  it("#151 重大1 A（世代ありで、別のタブの世代の書き込みが失敗）: 前の世代が消えるので別のログインと見分け、確かめ直しが参加者なら、新しいセッションの下書きを消さない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = await runPathA(
      "POST の失敗が 404 より後",
      otherTabLoginFailsToWrite,
      () => beginOwnArchive(client, USER, CASE),
    );
    await settleRecheck(summary);
    expectNewSessionKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });
});

describe("#151 質問48 別のログインと見分けたら、いまのログインで確かめ直す", () => {
  it.each([
    ["404", "notFound"],
    ["非参加", "lost"],
  ] as const)(
    "#151 質問48: いまのログインの確かめ直しでも喪失（%s）が確定したら、既存の保護どおり、その部屋の投稿・返信の下書きを消し、合図を1回送る",
    async (_name, recheck) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = await runPathA(
        "POST の失敗が 404 より後",
        otherTabLogsIn,
        () => beginOwnArchive(client, USER, CASE),
        recheck,
      );
      await settleRecheck(summary);
      expectErasedInCurrentLogin();
    },
  );

  it("#151 質問48: 別のタブの世代の書き込みが失敗した（世代が消えた）後でも、いまのログインで喪失が確定したら消す", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = await runPathA(
      "POST の失敗が 404 より後",
      otherTabLoginFailsToWrite,
      () => beginOwnArchive(client, USER, CASE),
      "notFound",
    );
    await settleRecheck(summary);
    expectErasedInCurrentLogin();
  });

  it("#151 質問48: 確かめ直しが確かめられない（500）なら、消さず、合図も送らず、残っている可能性を持ち主に知らせる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = await runPathA(
      "POST の失敗が 404 より後",
      otherTabLogsIn,
      () => beginOwnArchive(client, USER, CASE),
      500,
    );
    await settleRecheck(summary);
    expectNewSessionKept();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it("#151 質問48: 確かめ直しの間に、さらに別のタブでログインし直したら（見分けられ続ける）、喪失でも消さずに知らせる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    summary.beforeRecheck = otherTabLogsIn;
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    await settleRecheck(summary);
    expectNewSessionKept();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it("#151 質問48（本人と別の ID）: 確かめ直しの間に別の利用者に替わったら、前の利用者の下書きを消さず、知らせも付けない（切り替えの入口に任せる）", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    summary.beforeRecheck = () =>
      client.setQueryData(["auth", "session"], {
        ...SESSION,
        user: { ...TEST_USER, id: OTHER_USER },
      });
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    await settleRecheck(summary);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });
});

describe("#151 質問50 確かめ直しで参加者と分かった案件の、喪失の知らせを取り下げる（読み込み直しは行う）", () => {
  it("#151 質問50 A: いまのログインのまま参加者と分かったら、この案件の喪失の知らせだけを取り下げる。読み込み直しの要求は、案件を示して1回", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = await runPathA(
      "POST の失敗が 404 より後",
      otherTabLogsIn,
      () => beginOwnArchive(client, USER, CASE),
    );
    await settleRecheck(summary);
    expectNewSessionKept();
    expect(requestAccessLossReload).toHaveBeenCalledWith(client, {
      ownerId: USER,
      reason: "lost",
      caseId: CASE,
    });
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#151 質問50 A: 確かめ直しの間にさらにログインし直したら、参加者の答えでも誰の答えか見分けられないので、取り下げず、残っている可能性を知らせる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "participant";
    summary.beforeRecheck = otherTabLogsIn;
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    await settleRecheck(summary);
    expectNewSessionKept();
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it.each([
    ["404", "notFound"],
    ["非参加", "lost"],
    ["確かめられない", 500],
  ] as const)(
    "#151 質問50 対照（%s）: 参加者と分からなければ、知らせを取り下げない",
    async (_name, recheck) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = await runPathA(
        "POST の失敗が 404 より後",
        otherTabLogsIn,
        () => beginOwnArchive(client, USER, CASE),
        recheck,
      );
      await settleRecheck(summary);
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
    },
  );
});

describe("#151 レビュー5回目 重大1 経路B：ログインの世代が無い（記録なし）まま始めた", () => {
  it.each(orders)(
    "#151 重大1 B（%s）: 別のタブのログインで世代の書き込みが失敗しても、新しいセッションの下書きを消さない",
    async (order) => {
      // 世代のキーは無い（導入前からのログイン）
      await runPathA(order, otherTabLoginFailsToWrite, () =>
        beginOwnArchive(client, USER, CASE),
      );
      expectNewSessionKept();
    },
  );

  it("#151 重大1 B・質問48（世代を書けない端末）: 確かめの開始で世代を書けなければ、見分けられないので、確かめ直さず、下書きを消さず、中身を隠して読み込み直し、残っている可能性を持ち主に知らせる", async () => {
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === GENERATION_KEY)
        throw new DOMException("[UNIT_TEST]5515容量超過", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    // 世代を書けなかったことは、標準の報告に渡る（ここでは記録だけ）
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const operation = beginOwnArchive(client, USER, CASE);
    const { summary, release } = await startOutsideVerification();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    operation.failed();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expectNewSessionKept();
    expect(reported).toHaveBeenCalled();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    expect(summary.calls).toBe(1);
  });
});

describe("#151 質問48 見分けられないとき（照合の時だけ保存先を読めない）", () => {
  /** 次に世代を読むときだけ、保存先の参照を拒む（すぐ回復する） */
  function refuseNextGenerationRead() {
    const getItem = Storage.prototype.getItem;
    let refused = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && !refused) {
        refused = true;
        throw new DOMException("[UNIT_TEST]5515拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
  }

  it.each([
    ["別のタブで再ログインあり", true],
    ["再ログインなし", false],
  ] as const)(
    "#151 質問48（%s）: 照合の時だけ読めずにすぐ回復しても、確かめ直さず、下書きを消さず、合図も送らず、残っている可能性を持ち主に知らせる",
    async (_name, relogin) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const { summary, release } = await startOutsideVerification();
      if (relogin) otherTabLogsIn();
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      refuseNextGenerationRead();
      release();
      await settle();
      expectNewSessionKept();
      expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
      expect(summary.calls).toBe(1);
    },
  );
});

describe("#151 レビュー5回目 重大1 対照：ログインし直していなければ、喪失として従来どおり", () => {
  it.each([
    ["世代あり", true],
    ["世代なし（記録なしから始めた）", false],
  ] as const)(
    "#151 重大1 対照（%s）: 本人の POST の失敗の後、その部屋の下書きを消し、合図を1回送り、読み込み直しを求める。ほかの部屋・ほかの利用者の下書きは残す",
    async (_name, hasGeneration) => {
      if (hasGeneration)
        window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const operation = beginOwnArchive(client, USER, CASE);
      // 確かめを始める前から在る下書き（後に書いた分は、#151 再レビュー 重大2 の試験で扱う）
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      const { summary, release } = await startOutsideVerification();
      release();
      await settle();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      operation.failed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expectErasedInCurrentLogin();
      // 同じログインなら確かめ直さない
      expect(summary.calls).toBe(1);
    },
  );

  it("#151 質問48 対照（別のタブの世代の書き込みが照合より後＝合図の遅れ）: 照合の時点では同じログインなので、その時点の下書きを消す。その後に新しいセッションで書いた下書きは消さない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    // 確かめを始める前から在る下書き（後に書いた分は、#151 再レビュー 重大2 の試験で扱う）
    saveDrafts(ROOM_DRAFTS);
    const { summary, release } = await startOutsideVerification();
    release();
    await settle();
    expect(present(ROOM_DRAFTS)).toEqual([]);
    // 別のタブのログインの世代の書き込みが、照合の後に届き、その後に新しいセッションの下書きを書いた
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
    expect(summary.calls).toBe(1);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });
});

describe("#151 質問48 同じ参加の期間で既に消した後の、見分けられない確定", () => {
  it("#151 質問48: 同じログインで消した後に、見分けられない確定が届いても、その後に書いた下書きを消さず、残っている知らせも付けない", () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    // 時計を固定し、下書きを確かめの開始より前の別の時刻に書く（ミリ秒をまたいで「開始の後の下書き」に変わらないように。#151 再レビュー 対照の不安定）
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const period = currentLossPeriod(client, USER, CASE);
    saveDrafts(ROOM_DRAFTS);
    clock.now += 1_000;
    const context = {
      userId: USER,
      caseId: CASE,
      roomId: ROOM,
      period,
      since: Date.now(),
    };
    confirmCaseAccessLossOnce(client, {
      ...context,
      login: "unit-test-generation-old",
    });
    expect(present(ROOM_DRAFTS)).toEqual([]);
    saveDrafts(ROOM_DRAFTS);
    confirmCaseAccessLossOnce(client, { ...context, login: null });
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#151 質問48 対照: まだ消していない期間の、見分けられない確定は、消さずに残っている知らせを付ける。部屋が分からなければ付けない", () => {
    const period = currentLossPeriod(client, USER, CASE);
    saveDrafts(ROOM_DRAFTS);
    confirmCaseAccessLossOnce(client, {
      userId: USER,
      caseId: CASE,
      roomId: null,
      period,
      login: null,
      since: Date.now(),
    });
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    confirmCaseAccessLossOnce(client, {
      userId: USER,
      caseId: CASE,
      roomId: ROOM,
      period,
      login: null,
      since: Date.now(),
    });
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
});

describe("#151 静的レビュー 重大2 保存先の一時的な失敗を、同じログインの証拠にしない", () => {
  /** 世代を読む次の n 回だけ、保存先の参照を拒む（その後は回復する） */
  function refuseGenerationReads(times: number) {
    const getItem = Storage.prototype.getItem;
    let left = times;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && left > 0) {
        left -= 1;
        throw new DOMException("[UNIT_TEST]5515拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
  }

  it("#151 重大2: 確かめの開始と照合の両方で世代の読み出しだけが拒まれ、消す時には回復していても、投稿・返信の下書きを消さず、合図も送らず、残っている可能性を持ち主に知らせる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    await client.fetchQuery({
      queryKey: threadKey(PARENT),
      queryFn: () => Promise.resolve(repliesData()),
    });
    const summary = respondSummaryNotFound();
    const gate = deferred();
    summary.gate = gate.promise;
    server.use(
      http.get("/api/messages/:messageId/replies", () =>
        apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5515返信の404"),
      ),
    );
    // 確かめの開始で控える世代の読み出しが拒まれる
    refuseGenerationReads(1);
    await client
      .fetchQuery({
        queryKey: threadKey(PARENT),
        queryFn: () => fetchLatestReplies(PARENT),
        staleTime: 0,
      })
      .catch(() => undefined);
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    vi.restoreAllMocks();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    // 照合の読み出しも拒まれ、その直後に回復する
    refuseGenerationReads(1);
    gate.release();
    await settle();
    expectNewSessionKept();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    expect(summary.calls).toBe(1);
  });

  it.each([
    ["いまのログインでも 404", "notFound", true],
    ["いまのログインでは参加者", "participant", false],
  ] as const)(
    "#151 重大2: 別のタブの再ログインで前の世代を消せず、回復後にそのタブが下書きを書いた：前の世代のままの確かめは別のログインと見分け、確かめ直す（%s）",
    async (_name, recheck, erased) => {
      vi.spyOn(globalThis, "reportError").mockImplementation(() => undefined);
      setBeforeDraftWrite(renewLoginGenerationIfPending);
      onTestFinished(() => setBeforeDraftWrite(null));
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const { summary, release } = await startOutsideVerification();
      summary.recheck = recheck;
      // 別のタブのログイン：前の世代を消す操作だけが拒まれる
      const removeItem = Storage.prototype.removeItem;
      const refused = vi
        .spyOn(Storage.prototype, "removeItem")
        .mockImplementationOnce(() => {
          throw new DOMException("[UNIT_TEST]5515拒否", "SecurityError");
        });
      renewLoginGeneration();
      refused.mockImplementation(function (this: Storage, key: string) {
        removeItem.call(this, key);
      });
      expect(window.localStorage.getItem(GENERATION_KEY)).toBe(
        "unit-test-generation-old",
      );
      // 回復の後、そのタブが新しいセッションの下書きを書く
      const storage = openDraftStorage();
      if (storage === null) throw new Error("[UNIT_TEST]保存先を開けない");
      for (const key of ROOM_DRAFTS)
        writeDraft(
          storage,
          USER,
          key.slice(`internal-system:draft:v1:${USER}:`.length),
          NEW_BODY,
          Date.now(),
        );
      saveDrafts(OTHER_DRAFTS);
      release();
      await settle();
      await settleRecheck(summary);
      expect(present(ROOM_DRAFTS)).toEqual(erased ? [] : ROOM_DRAFTS);
      expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(erased ? 1 : 0);
    },
  );
});

// #151 再レビュー（41134512）重大2：前の世代を消せなかったログイン（世代が同じまま）・別の文書・第3のタブで、
// 確かめを始めた後に書かれた下書きは、その確かめの答えで消さない。合図・消去の前に、いまのログインで確かめ直す。
// 時計を固定して、書いた時刻と確かめを始めた時刻を分ける（同じミリ秒にしない）。
describe("#151 再レビュー 重大2 確かめを始めた後に書かれた下書き（世代では見分けられない）", () => {
  function fixClock() {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    return clock;
  }

  it.each([
    ["参加者", "participant", "kept"],
    ["非参加", "lost", "erased"],
    ["404", "notFound", "erased"],
    ["確かめられない（500）", 500, "noted"],
  ] as const)(
    "#151 再レビュー 重大2: 世代が同じまま（前の世代を消せなかったログイン・別の文書・第3のタブ）、確かめの開始の後に投稿・返信の下書きが書かれたら、いまのログインで確かめ直す（%s）",
    async (_name, answer, expected) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const clock = fixClock();
      const { summary, release } = await startOutsideVerification();
      summary.recheck = answer;
      clock.now += 1_000;
      // 新しいログインのタブが書いた（世代は書き換えられず、同じまま）
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      clock.now += 1_000;
      release();
      await settle();
      await settleRecheck(summary);
      expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
      if (expected === "erased") {
        expectErasedInCurrentLogin();
        return;
      }
      expectNewSessionKept();
      if (expected === "kept") expect(noteDraftsRemain).not.toHaveBeenCalled();
      else expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
    },
  );

  it("#151 再レビュー 重大2: 照らした後・消す前に書かれた下書き（別のタブの書き込み）は、消さずに残し、残っている可能性を知らせる。それより前からある下書きは消す", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = fixClock();
    saveDrafts(ROOM_DRAFTS.slice(0, 1));
    clock.now += 1_000;
    const { release } = await startOutsideVerification();
    clock.now += 1_000;
    const lateKey = draftKey(USER, `thread:${ROOM}:01JTESTMSG5515000000000LT1`);
    // 最初に部屋の投稿の下書きを読んだ時点（照らしている途中）で、別のタブが同じ部屋の返信の下書きを書く
    const getItem = Storage.prototype.getItem;
    let written = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (!written && key === ROOM_DRAFTS[0]) {
        written = true;
        window.localStorage.setItem(
          lateKey,
          JSON.stringify({
            body: "[UNIT_TEST]5515照らした後の返信の下書き",
            updatedAt: Date.now(),
          }),
        );
      }
      return getItem.call(this, key);
    });
    release();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.localStorage.getItem(ROOM_DRAFTS[0] ?? "")).toBeNull();
    expect(window.localStorage.getItem(lateKey)).not.toBeNull();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it("#151 再レビュー 重大2 対照: 確かめの開始より前からある下書きだけなら、確かめ直さず、従来どおり消して合図を1回送る", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = fixClock();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    const { summary, release } = await startOutsideVerification();
    clock.now += 1_000;
    release();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expectErasedInCurrentLogin();
    expect(summary.calls).toBe(1);
  });
});

// #151 再レビュー（57e90d6b）指摘2：合図・消去の前の「確かめの開始の後に書かれた下書きがあるか」の読み取りが拒まれたとき、
// 「無い」と扱わない（エラーを成功の値にしない）。読めなければ、合図も消去もせず、いまのログインで確かめ直す。
// 部屋には、確かめの開始より前の投稿の下書きと、後の返信の下書きがある。世代は読める（同じログインに見える）。時計は固定する
describe("#151 再レビュー 指摘2 下書きの有無を読めないときは「無い」としない", () => {
  const [POST_DRAFT = "", REPLY_DRAFT = ""] = ROOM_DRAFTS;

  /** その部屋の持ち主の下書きを読む次の n 回だけ、保存先の参照を拒む（n が無限なら拒み続ける） */
  function refuseRoomDraftReads(times: number, error?: unknown) {
    const getItem = Storage.prototype.getItem;
    let left = times;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (ROOM_DRAFTS.includes(key) && left > 0) {
        left -= 1;
        throw error ?? new DOMException("[UNIT_TEST]5515拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
  }

  async function verifyWithRefusal(recheck: Recheck, refusals: number) {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    saveDrafts([POST_DRAFT]);
    clock.now += 1_000;
    const { summary, release } = await startOutsideVerification();
    summary.recheck = recheck;
    clock.now += 1_000;
    saveDrafts([REPLY_DRAFT, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    refuseRoomDraftReads(refusals);
    release();
    await settle();
    await settleRecheck(summary);
    return summary;
  }

  it("#151 指摘2: 最初の読み取りだけが拒まれてすぐ回復しても、合図も消去もせず確かめ直し、参加者なら前の投稿・後の返信とも残す", async () => {
    const summary = await verifyWithRefusal("participant", 1);
    expect(summary.calls).toBe(2);
    expectNewSessionKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#151 指摘2: 最初の読み取りだけが拒まれ、確かめ直しでも非参加なら、確かめ直しの後に消して合図を1回送る", async () => {
    const summary = await verifyWithRefusal("lost", 1);
    expect(summary.calls).toBe(2);
    expectErasedInCurrentLogin();
  });

  it("#151 指摘2: 拒まれ続けるなら、確かめ直しで喪失が確定しても消せないので、残して、残っている可能性を持ち主に知らせる", async () => {
    const summary = await verifyWithRefusal("lost", Number.POSITIVE_INFINITY);
    expect(summary.calls).toBe(2);
    vi.mocked(Storage.prototype.getItem).mockRestore();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it("#151 指摘2: 想定外の例外（保存先が使えない以外）は、無いことにせず、そのまま投げる（合図も消去もしない）", () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    saveDrafts(ROOM_DRAFTS);
    const unexpected = new TypeError("[UNIT_TEST]5515想定外");
    refuseRoomDraftReads(1, unexpected);
    expect(() =>
      confirmCaseAccessLossOnce(client, {
        userId: USER,
        caseId: CASE,
        roomId: ROOM,
        period: currentLossPeriod(client, USER, CASE),
        login: "unit-test-generation-old",
        since: 0,
      }),
    ).toThrow(unexpected);
    vi.mocked(Storage.prototype.getItem).mockRestore();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
});

// #151 再レビュー（57e90d6b）指摘3：前のログインで始めた確かめの 404 の後、いまのログインで確かめ直して 404 が確定したが、
// いまのログインで送った本人のアーカイブ（別の操作）がまだ結果待ち。結果が出るまで、読み込み直しの保留（holdAccessLossReload）を解かない。
// 解くと、入口は結果を待たず、下書きが残る印も付けずに読み込み直す（保留したまま上限の5秒に達したら、入口が lostDraftsRemain にする。
// 入口の側は reload-after-access-loss.test.ts の「解除されないまま上限（5秒）に達したら」で確かめている。上限は延ばさない）
describe("#151 再レビュー 指摘3 確かめ直しの後に、いまのログインの本人の操作を待つ間は、読み込み直しの保留を解かない", () => {
  it.each([
    ["失敗", "failed", true],
    ["成功", "succeeded", false],
  ] as const)(
    "#151 指摘3: 本人の操作が%sで解けるまで保留を持ち、解けたら1回だけ解く（失敗なら消して合図、成功なら消さない）",
    async (_name, outcome, erased) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const clock = { now: 1_700_000_000_000 };
      vi.spyOn(Date, "now").mockImplementation(() => clock.now);
      const { summary, release } = await startOutsideVerification();
      summary.recheck = "notFound";
      clock.now += 1_000;
      // 別のタブで同じ人がログインし直し、いまのログインでアーカイブを送った（結果待ち）
      otherTabLogsIn();
      const operation = beginOwnArchive(client, USER, CASE);
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      clock.now += 1_000;
      release();
      await settle();
      await settleRecheck(summary);
      expect(holdAccessLossReload).toHaveBeenCalledTimes(1);
      // 確かめ直しの答え（404）は出たが、本人の操作の結果がまだ：保留を解かず、消さず、合図もしない
      expect(hold.release).not.toHaveBeenCalled();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      clock.now += 1_000;
      if (outcome === "failed") operation.failed();
      else operation.succeeded();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(hold.release).toHaveBeenCalledTimes(1);
      expect(present(ROOM_DRAFTS)).toEqual(erased ? [] : ROOM_DRAFTS);
      expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(erased ? 1 : 0);
    },
  );

  it("#151 指摘3 対照: 本人の操作の記録が無ければ、確かめ直しの答えで消して合図し、すぐに保留を解く", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    clock.now += 1_000;
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    release();
    await settle();
    await settleRecheck(summary);
    expect(hold.release).toHaveBeenCalledTimes(1);
    expectErasedInCurrentLogin();
  });
});

// #151 再レビュー（969cf32a）：いまのログインで確かめ直して 404 が確定した後の、本人の操作の結果と、処理の例外。
// 前のログイン（世代 old）で始めた確かめの 404 → 別のタブで同じ人がログインし直す → （いまのログインの本人のアーカイブ）→ 確かめ直しも 404
describe("#151 再レビュー 確かめ直しの後の本人の操作の結果と例外", () => {
  function fixClock() {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    return clock;
  }

  /** 前のログインの確かめを始め、ログインし直して下書きを書き、前の 404 を届けて、確かめ直しの 404 まで進める */
  async function recheckedNotFound(beforeRelease?: () => void) {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = fixClock();
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    clock.now += 1_000;
    otherTabLogsIn();
    beforeRelease?.();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    release();
    await settle();
    await settleRecheck(summary);
    return clock;
  }

  /** その部屋の持ち主の下書きを消す操作だけが、想定外の例外を投げる */
  function failRoomDraftRemoval(unexpected: Error) {
    const removeItem = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (ROOM_DRAFTS.includes(key)) throw unexpected;
      removeItem.call(this, key);
    });
  }

  it.each([
    ["確かめ直しの答えより後", "after"],
    ["確かめ直しの答えより前", "before"],
  ] as const)(
    "#151 本人の成功（%s）: その案件の喪失の知らせだけを取り下げ、下書きを消さず合図もしない。保留は1回だけ解く",
    async (_name, order) => {
      let operation: OwnArchiveOperation | undefined;
      await recheckedNotFound(() => {
        operation = beginOwnArchive(client, USER, CASE);
        if (order === "before") operation.succeeded();
      });
      if (order === "after") {
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        operation?.succeeded();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      expect(hold.release).toHaveBeenCalledTimes(1);
    },
  );

  it("#151 本人の操作の失敗（対照）: 取り下げず、消して合図を1回送る", async () => {
    let operation: OwnArchiveOperation | undefined;
    await recheckedNotFound(() => {
      operation = beginOwnArchive(client, USER, CASE);
    });
    operation?.failed();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("#151 待ちの破棄（対照。参加し直して期間が進んだ）: 成功とは扱わず取り下げない。消さず、保留は1回だけ解く", async () => {
    await recheckedNotFound(() => {
      beginOwnArchive(client, USER, CASE);
    });
    startCaseParticipationPeriod(client, USER, CASE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(withdrawAccessLoss).not.toHaveBeenCalled();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  // 質問59 A（2026-12-17）：消せたか分からないときの本人への注意は、#555 の本人だけの仕組みで行う。#551 だけで、宛先も期限もない
  // 旧方式の「残っている」の印へ広げない（直接の確定の #339 AC-1・#340 AC-5 の試験と同じ）。例外の伝達と保留の解除は保つ
  it("#151 例外（本人の操作の記録なし・すぐ行う）: 下書きの消去の想定外の例外を標準の報告に1回渡し、旧方式の「残っている」の印は付けず、保留を1回だけ解く", async () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const unexpected = new TypeError("[UNIT_TEST]5515消去の想定外");
    failRoomDraftRemoval(unexpected);
    await recheckedNotFound();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });

  it("#151 例外（本人の操作の失敗の後に行う）: ほかの待ち手を止めず、例外を標準の報告に1回渡し、旧方式の「残っている」の印は付けず、保留を1回だけ解く", async () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    let operation: OwnArchiveOperation | undefined;
    await recheckedNotFound(() => {
      operation = beginOwnArchive(client, USER, CASE);
    });
    const otherWaiter = vi.fn();
    afterOwnArchive(client, USER, CASE, otherWaiter, captureLoginGeneration());
    const unexpected = new TypeError("[UNIT_TEST]5515消去の想定外");
    failRoomDraftRemoval(unexpected);
    expect(() => operation?.failed()).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(otherWaiter).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(hold.release).toHaveBeenCalledTimes(1);
  });
});

// #151 再レビュー（ab13afc3）：確かめ直しの保留は、始めるときの世代の取得・本人の操作の遅い決着の想定外の例外でも、標準の報告に渡し、
// 必ず1回だけ解いて、次のきっかけで確かめ直せる状態に戻す。本人の操作の成功は、世代を読まずに、その案件の喪失だけを取り下げる
describe("#151 再レビュー（ab13afc3）確かめ直しの保留の後始末と本人の成功", () => {
  function fixClock() {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    return clock;
  }

  /** 世代の読み取りを、arm() の後の n 回目だけ失敗させる */
  function failGenerationRead(error: Error, nth: number) {
    const getItem = Storage.prototype.getItem;
    const state = { armed: false, reads: 0 };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && state.armed) {
        state.reads += 1;
        if (state.reads === nth) throw error;
      }
      return getItem.call(this, key);
    });
    return { arm: () => (state.armed = true) };
  }

  it("#151 確かめ直しを始めるときの世代の取得の想定外の例外: 標準の報告に1回渡し、保留を残さず、旧方式の印も付けず、次の確定で確かめ直せる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = fixClock();
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const { summary, release } = await startOutsideVerification();
    clock.now += 1_000;
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    const unexpected = new TypeError("[UNIT_TEST]5515世代の取得の想定外");
    // 1回目：確定の直前の照合（別のログインと見分ける）、2回目：確かめ直しを始めるときの取得
    const failure = failGenerationRead(unexpected, 2);
    failure.arm();
    release();
    await settle();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(summary.calls).toBe(1);
    expect(hold.release).toHaveBeenCalledTimes(
      vi.mocked(holdAccessLossReload).mock.calls.length,
    );
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    // 次の確定（同じ根拠の別のきっかけ）で、いまのログインの確かめ直しを始められる
    summary.recheck = "participant";
    confirmCaseAccessLossOnce(client, {
      userId: USER,
      caseId: CASE,
      roomId: ROOM,
      period: currentLossPeriod(client, USER, CASE),
      login: "unit-test-generation-old",
      since: 0,
    });
    await settleRecheck(summary);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(hold.release).toHaveBeenCalledTimes(
      vi.mocked(holdAccessLossReload).mock.calls.length,
    );
  });

  it("#151 本人の操作の成功の決着の処理が想定外の例外を投げても: 標準の報告に1回渡し、ほかの待ち手を止めず、保留を1回だけ解く", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = fixClock();
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    clock.now += 1_000;
    otherTabLogsIn();
    const operation = beginOwnArchive(client, USER, CASE);
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    await settleRecheck(summary);
    const otherWaiter = vi.fn();
    afterOwnArchive(client, USER, CASE, otherWaiter, captureLoginGeneration());
    const unexpected = new TypeError("[UNIT_TEST]5515取り下げの想定外");
    vi.mocked(withdrawAccessLoss).mockImplementationOnce(() => {
      throw unexpected;
    });
    expect(() => operation.succeeded()).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(hold.release).toHaveBeenCalledTimes(1);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    // 本人の成功は、ほかの待ち手には「成功」として伝わり、喪失の処理は行わない
    expect(otherWaiter).not.toHaveBeenCalled();
  });

  it.each([
    [
      "保存先の参照の拒否",
      () => new DOMException("[UNIT_TEST]5515拒否", "SecurityError"),
    ],
    ["想定外の例外", () => new TypeError("[UNIT_TEST]5515世代の想定外")],
  ] as const)(
    "#151 本人の操作の成功の時に世代を読めなくても（%s）: 世代に頼らず、その案件の喪失だけを取り下げ、消さず、保留を1回だけ解く",
    async (_name, makeError) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const clock = fixClock();
      const reported = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      const { summary, release } = await startOutsideVerification();
      summary.recheck = "notFound";
      clock.now += 1_000;
      otherTabLogsIn();
      const operation = beginOwnArchive(client, USER, CASE);
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      release();
      await settle();
      await settleRecheck(summary);
      const getItem = Storage.prototype.getItem;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === GENERATION_KEY) throw makeError();
        return getItem.call(this, key);
      });
      operation.succeeded();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      expect(reported).not.toHaveBeenCalled();
      expect(hold.release).toHaveBeenCalledTimes(1);
    },
  );
});

// #151 再レビュー（9baf8eb8）重大2：いまのログインの確かめ直しが 404 で、本人の操作の結果を待つ間に、独立した喪失の根拠が届いた
// （別のタブで I にログインし直した後の非参加、または前のログインの根拠）。本人の成功で取り下げるのは、その操作で説明できる暫定分だけ：
// 独立した根拠があれば取り下げず、いまのログインで確かめ直す
describe("#151 再レビュー（9baf8eb8）本人の成功は、独立した喪失の根拠を消さない", () => {
  it.each([
    ["別のタブでログインし直した後（I）の根拠", "current"],
    ["最初のログイン（G）の別の根拠（世代が別）", "first"],
  ] as const)(
    "#151 重大2（%s）: 本人の成功で取り下げず、いまのログインで確かめ直し、非参加なら消して合図する",
    async (_name, evidence) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const clock = { now: 1_700_000_000_000 };
      vi.spyOn(Date, "now").mockImplementation(() => clock.now);
      const { summary, release } = await startOutsideVerification();
      summary.recheck = "notFound";
      clock.now += 1_000;
      otherTabLogsIn();
      const operation = beginOwnArchive(client, USER, CASE);
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      clock.now += 1_000;
      release();
      await settle();
      await settleRecheck(summary);
      // 本人の操作の結果を待っている（確かめ直しは 404）。別のタブで I にログインし直し、独立した根拠が届く
      otherTabLogsIn();
      clock.now += 1_000;
      summary.recheck = "lost";
      confirmCaseAccessLossOnce(client, {
        userId: USER,
        caseId: CASE,
        roomId: ROOM,
        period: currentLossPeriod(client, USER, CASE),
        login:
          evidence === "current"
            ? window.localStorage.getItem(GENERATION_KEY)
            : "unit-test-generation-old",
        since: clock.now,
      });
      clock.now += 1_000;
      operation.succeeded();
      await vi.waitFor(() => expect(summary.calls).toBe(3));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      expect(present(ROOM_DRAFTS)).toEqual([]);
      expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
      expect(hold.release).toHaveBeenCalledTimes(
        vi.mocked(holdAccessLossReload).mock.calls.length,
      );
    },
  );
});

describe("#151 再レビュー（9baf8eb8）本人の成功の取り下げ（対照）", () => {
  it("#151 対照: 待つ間に届いたのが本人の操作と同じログイン（H）の根拠なら、本人の操作で説明できるので、成功で取り下げる", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    clock.now += 1_000;
    otherTabLogsIn();
    const operation = beginOwnArchive(client, USER, CASE);
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    release();
    await settle();
    await settleRecheck(summary);
    clock.now += 1_000;
    confirmCaseAccessLossOnce(client, {
      userId: USER,
      caseId: CASE,
      roomId: ROOM,
      period: currentLossPeriod(client, USER, CASE),
      login: window.localStorage.getItem(GENERATION_KEY),
      since: clock.now,
    });
    operation.succeeded();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(summary.calls).toBe(2);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(hold.release).toHaveBeenCalledTimes(1);
  });
});

// #151 再レビュー（436c94cc）③：本人の成功で取り下げた直後から、確かめ直しの後始末（finally）までの間に、別のログインの独立した根拠が届いた。
// 取り下げを決めた後でも見落とさず、いまのログインでもう一度確かめ直す（取り下げた入口には、独立した根拠の側が登録し直す）
describe("#151 再レビュー（436c94cc）③ 本人の成功で取り下げた直後に届いた独立した根拠", () => {
  it("#151 重大: 見落とさず、いまのログインでもう一度確かめ直し、非参加なら消して合図する。保留は持った数だけ解く", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const { summary, release } = await startOutsideVerification();
    summary.recheck = "notFound";
    clock.now += 1_000;
    otherTabLogsIn();
    const operation = beginOwnArchive(client, USER, CASE);
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    clock.now += 1_000;
    release();
    await settle();
    await settleRecheck(summary);
    clock.now += 1_000;
    // 取り下げの直後（同じ同期の処理の中）に、別のタブで I にログインし直した後の独立した根拠が届く
    vi.mocked(withdrawAccessLoss).mockImplementationOnce(() => {
      otherTabLogsIn();
      summary.recheck = "lost";
      confirmCaseAccessLossOnce(client, {
        userId: USER,
        caseId: CASE,
        roomId: ROOM,
        period: currentLossPeriod(client, USER, CASE),
        login: window.localStorage.getItem(GENERATION_KEY),
        since: clock.now,
      });
    });
    operation.succeeded();
    await vi.waitFor(() => expect(summary.calls).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    expect(hold.release).toHaveBeenCalledTimes(
      vi.mocked(holdAccessLossReload).mock.calls.length,
    );
  });
});
