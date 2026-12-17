// #151（レビュー5回目 重大1）：本人のアーカイブの後の、画面の外の資格の確かめ（見張り）と、別のタブでのログインし直し。
// 経路A：確かめ（概要の取得）を始めた後に、別のタブで同じ利用者がログインし直し、同じ部屋に新しい下書きを保存した。その後に古い 404 が届く。
//   本人の POST の失敗が、404 より前でも後でも、新しいセッションの下書きを消さず、ほかのタブへの合図も送らない。拒否を受けた中身は隠して、読み込み直しで確かめ直す。
// 経路B：ログインの世代がまだ無い（記録なし）まま操作を始め、別のタブのログインで世代の書き込みだけが失敗した。記録なし同士を同じセッションと見なさない。
// 対照：ログインし直していなければ、喪失として従来どおり（下書きを消し、合図を送り、読み込み直しを求める）。
// 別のタブは、同じ端末の保存先（localStorage）の書き換えで表す。データは架空（testuser_・[UNIT_TEST]）。
import { QueryClient } from "@tanstack/react-query";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestAccessLossReload } from "../access-loss/reload-after-access-loss";
import { fetchLatestReplies } from "../messages/api/message-api";
import { TEST_USER } from "../../test/auth-handlers";
import { caseId as caseIdOf, caseRoomId } from "../../test/case-handlers";
import { FakeBroadcastChannel } from "../../test/fake-broadcast-channel";
import { apiErrorResponse, message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { beginOwnArchive, type OwnArchiveOperation } from "./case-own-archive";
import { installCaseAccessLossMonitor } from "./case-access-loss-monitor";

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

type Summary = { calls: number; gate: Promise<void> | null };
/** 概要の確かめ。応答は 404（アーカイブ・喪失と同じ見え方）。gate で応答を遅らせる */
function respondSummaryNotFound(): Summary {
  const state: Summary = { calls: 0, gate: null };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      if (state.gate !== null) await state.gate;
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

type Order = "POST の失敗が 404 より後" | "POST の失敗が 404 より前";
const orders: Order[] = [
  "POST の失敗が 404 より後",
  "POST の失敗が 404 より前",
];

async function runPathA(
  order: Order,
  relogin: () => void,
  begin: () => OwnArchiveOperation,
) {
  const operation = begin();
  const { release } = await startOutsideVerification();
  relogin();
  saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
  if (order === "POST の失敗が 404 より前") operation.failed();
  release();
  await settle();
  if (order === "POST の失敗が 404 より後") operation.failed();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("#151 レビュー5回目 重大1 経路A：確かめの応答が、別のタブのログインし直しより後に届く", () => {
  it.each(orders)(
    "#151 重大1 A（%s）: 新しいセッションの部屋の投稿・返信の下書きを消さず、合図も送らない。中身は隠して読み込み直す",
    async (order) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      await runPathA(order, otherTabLogsIn, () =>
        beginOwnArchive(client, USER, CASE),
      );
      expectNewSessionKept();
    },
  );

  it("#151 重大1 A（本人の操作なし）: 本人のアーカイブが無くても、ログインし直しより前に始めた確かめの 404 で、新しいセッションの下書きを消さない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const { release } = await startOutsideVerification();
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    expectNewSessionKept();
  });

  it("#151 重大1 A（遅い成功）: ログインし直しの後に本人の POST が成功しても、下書きを消さず、合図も送らない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const operation = beginOwnArchive(client, USER, CASE);
    const { release } = await startOutsideVerification();
    otherTabLogsIn();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    operation.succeeded();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
  it("#151 重大1 A（世代ありで、別のタブの世代の書き込みが失敗）: 前の世代が消えるので、新しいセッションの下書きを消さない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    await runPathA("POST の失敗が 404 より後", otherTabLoginFailsToWrite, () =>
      beginOwnArchive(client, USER, CASE),
    );
    expectNewSessionKept();
  });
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

  it("#151 重大1 B（世代を書けない端末）: 確かめの開始で世代を書けなければ、同じセッションと見なせないので、下書きを消さず、中身を隠して読み込み直す", async () => {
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
    const { release } = await startOutsideVerification();
    saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
    release();
    await settle();
    operation.failed();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expectNewSessionKept();
    expect(reported).toHaveBeenCalled();
  });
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
      const { release } = await startOutsideVerification();
      saveDrafts([...ROOM_DRAFTS, ...OTHER_DRAFTS]);
      release();
      await settle();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      operation.failed();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(present(ROOM_DRAFTS)).toEqual([]);
      expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    },
  );
});
