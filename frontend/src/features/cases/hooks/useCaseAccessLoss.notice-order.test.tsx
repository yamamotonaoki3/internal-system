// #151 再レビュー（ab13afc3）重大：本物の入口（読み込み直しの待機・知らせの理由）・見張り・S-17（useCaseAccessLoss）・知らせの読み出しをつなぎ、
// 別の書き込み（結果待ちの操作）で入口の待機を固定したまま、順序だけを変えて確かめる。時間の推測ではなく、応答の門と配布の保留で順を決める。
//   (1) 画面の外の古い非参加を見張りが手で書き、いまのログインの確かめ直しで参加者と分かって取り下げた後に、S-17 がその手で書いた非参加を
//       描いても、同じ根拠の喪失を入口に登録し直さない（誤った喪失の知らせを出さない）。別の案件の喪失・本人の退出の知らせは残す。
//   (2) 確かめ直しの最中に、S-17 が別に取得した非参加（独立した根拠）が届いたら、確かめ直しの古い参加者の答えで取り下げず、もう一度確かめ直す。
//       その答えが非参加なら、喪失の知らせを出し、根拠より前の下書きを消し、合図を1回送る。逆順（確かめ直しの答えが先）も同じ結論。
// 入口は文書ごとの状態を持つので、各テストで新しい文書の本物の入口に渡す（vi.resetModules）。読み込み直しは browser-location の差し替えで数える。
// 別のタブは、同じ端末の保存先（localStorage）の世代の書き換えで表す。キーはリテラルで独立に書く。データはすべて架空（[UNIT_TEST]・testuser_）。
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  holdAccessLossReload,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../../access-loss/reload-after-access-loss";
import { reloadPage } from "../../access-loss/browser-location";
import {
  dismissAccessLossNotice,
  takeAccessLossNotice,
} from "../../access-loss/access-loss-notice";
import { TEST_USER } from "../../../test/auth-handlers";
import {
  caseId as caseIdOf,
  caseRoomId,
  caseSummary,
} from "../../../test/case-handlers";
import { FakeBroadcastChannel } from "../../../test/fake-broadcast-channel";
import {
  apiErrorResponse,
  message,
  reply,
} from "../../../test/message-handlers";
import { fetchLatestReplies } from "../../messages/api/message-api";
import { server } from "../../../test/server";
import { installCaseAccessLossMonitor } from "../case-access-loss-monitor";
import { isApiError } from "../describe-error";
import { useCaseAccessLoss } from "./useCaseAccessLoss";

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
vi.mock("../../access-loss/browser-location", () => ({
  reloadPage: vi.fn(),
  replacePage: vi.fn(),
}));

const N = 5517;
const USER = TEST_USER.id;
const CASE = caseIdOf(N);
const OTHER_CASE = caseIdOf(N + 1);
const ROOM = caseRoomId(N);
const PARENT = "01JTESTMSG5517000000000RP1";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const SUMMARY = ["cases", "summary", USER, CASE] as const;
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

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);

function saveDrafts() {
  for (const key of ROOM_DRAFTS)
    window.localStorage.setItem(
      key,
      JSON.stringify({
        body: "[UNIT_TEST]5517書きかけ",
        updatedAt: Date.now(),
      }),
    );
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 新しい文書の本物の入口へ渡す（呼び出しの記録は vi.fn に残る） */
async function useRealEntry() {
  vi.resetModules();
  const actual = await vi.importActual<
    typeof import("../../access-loss/reload-after-access-loss")
  >("../../access-loss/reload-after-access-loss");
  vi.mocked(requestAccessLossReload).mockImplementation((client, request) =>
    actual.requestAccessLossReload(client, request),
  );
  vi.mocked(noteDraftsRemain).mockImplementation((ownerId) =>
    actual.noteDraftsRemain(ownerId),
  );
  vi.mocked(holdAccessLossReload).mockImplementation((ownerId) =>
    actual.holdAccessLossReload(ownerId),
  );
  vi.mocked(withdrawAccessLoss).mockImplementation((ownerId, caseId) =>
    actual.withdrawAccessLoss(ownerId, caseId),
  );
}

type Answer = "outsider" | "notFound" | "participant";

/** 概要の直接の確かめ（GET /api/cases/:caseId）の答え。呼ばれた順に answers を返し、それぞれの門で遅らせる */
function serverAnswers(answers: Answer[]) {
  const state = {
    calls: 0,
    gates: answers.map(() => gate()),
  };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      const index = Math.min(state.calls, answers.length - 1);
      state.calls += 1;
      await state.gates[index]?.promise;
      const answer = answers[index];
      if (answer === "participant") return HttpResponse.json(caseSummary(N));
      if (answer === "outsider")
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517概要の404");
    }),
  );
  return state;
}

/** 画面の外で、取得済みの返信の取り直しが 404 になり、見張りが概要の確かめを始める */
async function startOutsideVerification(client: QueryClient) {
  const threadKey = ["messages", "thread", PARENT];
  const parent = message(1, { id: PARENT, roomId: ROOM, replyCount: 1 });
  await client.fetchQuery({
    queryKey: threadKey,
    queryFn: () =>
      Promise.resolve({
        parent,
        replies: [reply(parent, 1)],
        replyBlockedReason: null,
        joined: true,
        roomWritable: true,
        caseRoom: true,
        caseId: CASE,
      }),
  });
  server.use(
    http.get("/api/messages/:messageId/replies", () =>
      apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517返信の404"),
    ),
  );
  await client
    .fetchQuery({
      queryKey: threadKey,
      queryFn: () => fetchLatestReplies(PARENT),
      staleTime: 0,
    })
    .catch((error: unknown) => {
      // 狙った 404 だけを受け止める（ほかの失敗は試験の失敗として伝える）
      if (!isApiError(error) || error.status !== 404) throw error;
    });
}

/** 入口の待機を固定する、別の書き込み（結果待ちの操作） */
function holdWithOtherWrite(client: QueryClient) {
  const write = gate();
  const mutation = client.getMutationCache().build(client, {
    mutationFn: () => write.promise,
  });
  const done = mutation.execute(undefined);
  return async () => {
    write.resolve();
    await done;
  };
}

function screenOf(client: QueryClient) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => {
      const summary = useQuery<ReturnType<typeof caseSummary>>({
        queryKey: [...SUMMARY],
      });
      const isParticipant = summary.isSuccess && summary.data.isParticipant;
      return useCaseAccessLoss({
        caseId: CASE,
        userId: USER,
        roomId: ROOM,
        participantRoomId: isParticipant ? ROOM : null,
        isParticipant,
        outsider: summary.isSuccess && !summary.data.isParticipant,
        summaryAnswer: summary.isError ? summary.error : summary.data,
        onLost: () => undefined,
      });
    },
    { wrapper },
  );
}

async function flushTicks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 待機を解き、読み込み直した後の文書で読む知らせ */
async function noticeAfterReload(
  client: QueryClient,
  releaseWrite: () => Promise<void>,
) {
  expect(reloadPage).not.toHaveBeenCalled();
  await act(async () => {
    await releaseWrite();
  });
  await waitFor(() => expect(reloadPage).toHaveBeenCalledTimes(1));
  const kind = takeAccessLossNotice(client);
  dismissAccessLossNotice();
  return kind;
}

function newClient(screenAnswer: { participant: boolean }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  client.setQueryDefaults([...SUMMARY], {
    queryFn: () =>
      Promise.resolve(
        screenAnswer.participant
          ? caseSummary(N)
          : caseSummary(N, { isParticipant: false, channelId: null }),
      ),
  });
  client.setQueryData([...SUMMARY], caseSummary(N));
  return client;
}

let clock: { now: number };

beforeEach(async () => {
  await useRealEntry();
  window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
  clock = { now: 1_700_000_000_000 };
  vi.spyOn(Date, "now").mockImplementation(() => clock.now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(reloadPage).mockClear();
});

describe("#151 再レビュー（ab13afc3）(1) 取り下げた喪失を、手で書いた非参加の遅い描画で登録し直さない", () => {
  type Extra = "none" | "otherCase" | "left";

  async function run(order: "recheckFirst" | "manualFirst", extra: Extra) {
    const answers = serverAnswers(["outsider", "participant"]);
    const client = newClient({ participant: true });
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    await startOutsideVerification(client);
    await waitFor(() => expect(answers.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    const screen = screenOf(client);
    clock.now += 1_000;
    if (order === "recheckFirst") {
      // 確かめ直しの答え（参加者）と取り下げを、手で書いた非参加の画面への配布より先に済ませる
      answers.gates[1]?.resolve();
      const queue: (() => void)[] = [];
      notifyManager.setScheduler((callback) => queue.push(callback));
      try {
        answers.gates[0]?.resolve();
        await waitFor(() => expect(answers.calls).toBe(2));
        await waitFor(() =>
          expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
        );
      } finally {
        notifyManager.setScheduler(defaultScheduler);
      }
      await act(async () => {
        for (const callback of queue.splice(0)) callback();
      });
      await flushTicks();
    } else {
      answers.gates[0]?.resolve();
      await flushTicks();
      await waitFor(() => expect(answers.calls).toBe(2));
      answers.gates[1]?.resolve();
      await waitFor(() =>
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
      );
      await flushTicks();
    }
    if (extra === "otherCase")
      void requestAccessLossReload(client, {
        ownerId: USER,
        reason: "lost",
        caseId: OTHER_CASE,
      });
    if (extra === "left")
      void requestAccessLossReload(client, {
        ownerId: USER,
        reason: "left",
        leftCasePath: `/cases/${CASE}`,
      });
    const kind = await noticeAfterReload(client, releaseWrite);
    screen.unmount();
    uninstall();
    return kind;
  }

  it.each([
    ["確かめ直しの答えが先", "recheckFirst"],
    ["手で書いた非参加の配布が先（対照）", "manualFirst"],
  ] as const)(
    "#151 重大（%s）: 参加者と確かめ直して取り下げた案件の喪失の知らせを出さず、新しい下書きを消さず、合図も送らない",
    async (_name, order) => {
      expect(await run(order, "none")).toBeNull();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    },
  );

  it.each([
    ["別の案件の確定した喪失", "otherCase", "lost"],
    ["本人の退出", "left", "left"],
  ] as const)(
    "#151 重大 対照（%s）: 取り下げは、その案件の分だけ。ほかの知らせは残す",
    async (_name, extra, expected) => {
      expect(await run("recheckFirst", extra)).toBe(expected);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    },
  );
});

describe("#151 再レビュー（ab13afc3）(2) 確かめ直しの最中に届いた独立した喪失の根拠を捨てない", () => {
  async function run(order: "duringRecheck" | "afterRecheck") {
    // 1回目：前のログインの遅い 404、2回目：いまのログインの確かめ直し（古い参加者）、3回目：もう一度の確かめ直し（非参加）
    const answers = serverAnswers(["notFound", "participant", "outsider"]);
    answers.gates[2]?.resolve();
    const screenAnswer = { participant: true };
    const client = newClient(screenAnswer);
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    await startOutsideVerification(client);
    await waitFor(() => expect(answers.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    const screen = screenOf(client);
    answers.gates[0]?.resolve();
    await waitFor(() => expect(answers.calls).toBe(2));
    clock.now += 1_000;
    // 確かめ直しの答えの後に、サーバーで本当に外された：S-17 が別に取得した非参加
    const screenFetch = async () => {
      screenAnswer.participant = false;
      await act(async () => {
        await client.refetchQueries({ queryKey: [...SUMMARY] });
      });
      await flushTicks();
    };
    if (order === "duringRecheck") {
      await screenFetch();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      answers.gates[1]?.resolve();
      await flushTicks();
    } else {
      answers.gates[1]?.resolve();
      await waitFor(() =>
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
      );
      await flushTicks();
      clock.now += 1_000;
      await screenFetch();
    }
    await flushTicks();
    const kind = await noticeAfterReload(client, releaseWrite);
    screen.unmount();
    uninstall();
    return { kind, answers };
  }

  it("#151 重大（独立した非参加が確かめ直しの最中に届いた）: 古い参加者の答えで取り下げず、もう一度確かめ直し、非参加なら知らせ・消去・合図を行う", async () => {
    const { kind, answers } = await run("duringRecheck");
    expect(answers.calls).toBe(3);
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  });

  it("#151 対照（逆順：確かめ直しの答えの後に独立した非参加が届いた）: 新しい根拠として、知らせ・消去・合図を行う", async () => {
    const { kind } = await run("afterRecheck");
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  });
});
