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
import {
  claimCaseVerification,
  installCaseAccessLossMonitor,
  isSummaryAnswerSettled,
  markSummaryAnswerSettled,
  startCaseParticipationPeriod,
} from "../case-access-loss-monitor";
import { fetchCaseSummary } from "../api/case-api";
import { isCaseNotFound } from "../case-access-verification";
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

/** 別の案件の部屋の下書き（その案件の部屋だけを消すことの対照。#151 再レビュー 8ff1e9aa） */
const OTHER_ROOM_DRAFT = `internal-system:draft:v1:${USER}:room:${caseRoomId(N + 1)}`;

const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);

function saveOtherRoomDraft() {
  window.localStorage.setItem(
    OTHER_ROOM_DRAFT,
    JSON.stringify({ body: "[UNIT_TEST]5517別の部屋", updatedAt: Date.now() }),
  );
}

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

/**
 * 決められない暫定の喪失の後に読み込み直したときの確かめ（#151 再レビュー 8ff1e9aa ②③）。未決の間の案内（質問70）は決まっていないので、
 * 知らせの種類は固定しない。旧方式の複合の知らせ（宛先の照合も期限もない「残っている」。回答49D・51・63）を出さず、その印も立てず、
 * 読み込み直しは1回、下書きは残し、合図は送らない。呼ぶ試験は、始めに noteDraftsRemain の記録を消しておく
 */
function expectUndecidedAfterReload(kind: unknown) {
  expect(["lostDraftsRemain", "leftDraftsRemain"]).not.toContain(kind);
  expect(noteDraftsRemain).not.toHaveBeenCalled();
  expect(reloadPage).toHaveBeenCalledTimes(1);
  expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
  expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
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
  type Extra = "none" | "otherCase" | "left" | "untagged" | "otherDrafts";

  /** 取り下げと関係のない、ほかの知らせの元（別の案件の喪失・本人の退出・案件を示さない喪失・残っている印） */
  function registerExtra(client: QueryClient, extra: Extra) {
    if (extra === "otherCase" || extra === "otherDrafts")
      void requestAccessLossReload(client, {
        ownerId: USER,
        reason: "lost",
        caseId: OTHER_CASE,
      });
    if (extra === "otherDrafts") noteDraftsRemain(USER);
    if (extra === "untagged")
      void requestAccessLossReload(client, { ownerId: USER, reason: "lost" });
    if (extra === "left")
      void requestAccessLossReload(client, {
        ownerId: USER,
        reason: "left",
        leftCasePath: `/cases/${CASE}`,
      });
  }

  async function run(
    order: "recheckFirst" | "manualFirst",
    extra: Extra,
    extraTiming: "afterWithdraw" | "beforeWithdraw" = "afterWithdraw",
  ) {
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
    // 取り下げより前に、ほかの知らせの元を登録する（取り下げが、その案件の分だけを外すことを確かめる。#151 再レビュー 9baf8eb8）
    if (extraTiming === "beforeWithdraw") registerExtra(client, extra);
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
    if (extraTiming === "afterWithdraw") registerExtra(client, extra);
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

  describe.each([
    ["確かめ直しの答えが先", "recheckFirst"],
    ["手で書いた非参加の配布が先", "manualFirst"],
  ] as const)("取り下げより前に登録した知らせ（%s）", (_order, order) => {
    it.each([
      ["別の案件の確定した喪失", "otherCase", "lost"],
      ["本人の退出", "left", "left"],
      ["案件を示さない喪失", "untagged", "lost"],
      [
        "別の案件の喪失と、下書きが残っている印",
        "otherDrafts",
        "lostDraftsRemain",
      ],
    ] as const)(
      "#151 対照（%s）: 取り下げは、その案件の分だけ。先に登録したほかの知らせを、読み込み直した後の表示まで残す",
      async (_name, extra, expected) => {
        expect(await run(order, extra, "beforeWithdraw")).toBe(expected);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      },
    );
  });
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

// 実際の画面（CaseDetailView と同じ判定）と、画面の取得の答えの差し替え（④・①などで共有する）
type Reply = "differ" | "same" | "notFound" | "participant" | "cancel";

function detailScreenOf(client: QueryClient) {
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
        outsider:
          (summary.isSuccess && !summary.data.isParticipant) ||
          (summary.isError && isCaseNotFound(summary.error)),
        summaryAnswer: summary.isError ? summary.error : summary.data,
        onLost: () => undefined,
      });
    },
    { wrapper },
  );
}

function detailClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  client.setQueryDefaults([...SUMMARY], {
    queryFn: () => fetchCaseSummary(CASE),
  });
  client.setQueryData([...SUMMARY], caseSummary(N));
  return client;
}

/** 画面の取得（GET /api/cases/:caseId）の答え。見張りの確かめがすべて届いた後に差し替える */
function screenReplies(client: QueryClient) {
  const state = { reply: "differ" as Reply, calls: 0, hang: gate() };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      if (state.reply === "cancel") {
        await state.hang.promise;
        return HttpResponse.json(caseSummary(N));
      }
      if (state.reply === "participant")
        return HttpResponse.json(caseSummary(N));
      if (state.reply === "notFound")
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517画面の404");
      if (state.reply === "same")
        return HttpResponse.json(client.getQueryData([...SUMMARY]));
      return HttpResponse.json(
        caseSummary(N, { isParticipant: false, channelId: null }),
      );
    }),
  );
  return state;
}

// #151 再レビュー（9baf8eb8）④：見張りが手で書いた非参加を描いた後に、画面（CaseDetailView と同じ判定：成功して非参加、または 404）が
// 自分で取得した答えを、手で書いた答えと取り違えない。手で書いた非参加は表示の保護（中身を描かない）だけにし、参加者として見ていた記録を
// 使い切らない。その後の実際の取得の答えで、同じ値（構造の共有で同じオブジェクトが返る）・違う値・404 なら喪失として知らせ・消去・合図を
// 1回だけ行い、取り消しでは何もせず、参加者なら取り下げたまま（参加の期間を進めない）にする。
describe("#151 再レビュー（9baf8eb8）④ 手で書いた非参加の表示と、画面の実際の取得の答えを取り違えない", () => {
  async function screenFetch(
    client: QueryClient,
    replies: ReturnType<typeof screenReplies>,
    reply: Reply,
  ) {
    clock.now += 1_000;
    replies.reply = reply;
    const before = client.getQueryData([...SUMMARY]);
    if (reply === "cancel") {
      const calls = replies.calls;
      const fetching = client.refetchQueries({ queryKey: [...SUMMARY] });
      await waitFor(() => expect(replies.calls).toBe(calls + 1));
      await act(async () => {
        await client.cancelQueries({ queryKey: [...SUMMARY] });
        await fetching;
      });
      await flushTicks();
      return;
    }
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
    // 同じ値は、構造の共有で手で書いたオブジェクトがそのまま使われる（画面の描き直しは起きない）
    if (reply === "same")
      expect(client.getQueryData([...SUMMARY])).toBe(before);
  }

  async function run(
    order: "recheckFirst" | "manualFirst",
    steps: Reply[],
    timing: "afterWithdraw" | "beforeRecheckAnswer" = "afterWithdraw",
  ) {
    const answers = serverAnswers(["outsider", "participant"]);
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    await startOutsideVerification(client);
    await waitFor(() => expect(answers.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    const screen = detailScreenOf(client);
    clock.now += 1_000;
    let replies: ReturnType<typeof screenReplies> | undefined;
    const runSteps = async () => {
      replies ??= screenReplies(client);
      for (const step of steps) await screenFetch(client, replies, step);
    };
    if (order === "recheckFirst") {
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
      await runSteps();
    } else {
      answers.gates[0]?.resolve();
      await flushTicks();
      await waitFor(() => expect(answers.calls).toBe(2));
      expect(screen.result.current).toBeDefined();
      if (timing === "beforeRecheckAnswer") await runSteps();
      answers.gates[1]?.resolve();
      if (timing === "afterWithdraw") {
        await waitFor(() =>
          expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
        );
        await flushTicks();
        await runSteps();
      }
      await flushTicks();
      await flushTicks();
    }
    const kind = await noticeAfterReload(client, releaseWrite);
    replies?.hang.resolve();
    screen.unmount();
    uninstall();
    return kind;
  }

  const ORDERS = [
    ["確かめ直しの答えが先", "recheckFirst"],
    ["手で書いた非参加の配布が先（逆順）", "manualFirst"],
  ] as const;

  describe.each(ORDERS)("%s", (_name, order) => {
    it.each([
      ["違う値の非参加", ["differ"]],
      ["同じ値の非参加（同じオブジェクト）", ["same"]],
      ["404", ["notFound"]],
      ["取り消しの後の非参加", ["cancel", "differ"]],
      ["参加者に戻った後の非参加", ["participant", "differ"]],
    ] as const)(
      "#151 ④（%s）: 実際の取得の答えで喪失として知らせ、根拠より前の下書きを消し、合図を1回送る",
      async (_label, steps) => {
        expect(await run(order, [...steps])).toBe("lost");
        expect(present(ROOM_DRAFTS)).toEqual([]);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
      },
    );

    it("#151 ④（同じ取得の答えが重なった）: 知らせ・合図は1回だけ", async () => {
      expect(await run(order, ["differ", "same", "differ"])).toBe("lost");
      expect(present(ROOM_DRAFTS)).toEqual([]);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    });

    it.each([
      ["取り消しだけ", ["cancel"]],
      ["参加者に戻った", ["participant"]],
    ] as const)(
      "#151 ④ 対照（%s）: 手で書いた非参加だけでは、取り下げた喪失を知らせず、下書きを消さず、合図も送らない",
      async (_label, steps) => {
        expect(await run(order, [...steps])).toBeNull();
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      },
    );
  });

  it("#151 ④（確かめ直しの答えの前に、画面の取得で参加者に戻った）: 参加の期間を進めず、確かめ直しの参加者の答えで取り下げる", async () => {
    expect(
      await run("manualFirst", ["participant"], "beforeRecheckAnswer"),
    ).toBeNull();
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
});

// #151 再レビュー（436c94cc）：同じ取り直しには1つの根拠だけを対応させる。S-17 の確かめの答え（その取り直しのデータ・エラーのオブジェクト）を、
// 画面が描き直したときに、別の根拠として確定し直さない（①）。S-17 自身が確定して書いた非参加の後でも、独立した実際の取得の答えは一度受ける（④）。
const TODOS = ["cases", "todos", USER, CASE] as const;

/** S-17 の中身の拒否（TODO の取り直しの 403）。見張りが S-17 の担当へ渡し、概要の取り直しの確かめが始まる */
async function denyContent(client: QueryClient) {
  await act(async () => {
    await client
      .fetchQuery({
        queryKey: [...TODOS],
        queryFn: () =>
          Promise.reject({
            status: 403,
            code: "FORBIDDEN",
            message: "[UNIT_TEST]5517中身の403",
          }),
        staleTime: 0,
      })
      .catch((error: unknown) => {
        // 狙った 403 だけを受け止める（ほかの失敗は試験の失敗として伝える）
        if ((error as { status?: number }).status !== 403) throw error;
      });
  });
}

describe("#151 再レビュー（436c94cc）① 世代の取得の例外の後に、同じ取り直しの答えを画面が描いても、見分けられない事実を失わない", () => {
  it.each([
    ["404", "notFound"],
    ["非参加", "differ"],
  ] as const)(
    "#151 重大（%s）: 例外は1回だけ報告し、画面の描き直しで別の根拠として消去・合図へ進まず、担当を外す",
    async (_label, reply) => {
      const reported = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      const client = detailClient();
      const uninstall = installCaseAccessLossMonitor(client);
      const releaseWrite = holdWithOtherWrite(client);
      const screen = detailScreenOf(client);
      await flushTicks();
      saveDrafts();
      clock.now += 1_000;
      const replies = screenReplies(client);
      replies.reply = reply;
      // 確かめを始めるときの世代の取得だけが1回投げる（取り直しの開始の時点では読める）
      const unexpected = new TypeError("[UNIT_TEST]5517世代の取得の想定外");
      const getItem = Storage.prototype.getItem;
      let thrown = false;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === GENERATION_KEY && !thrown) {
          thrown = true;
          throw unexpected;
        }
        return getItem.call(this, key);
      });
      await denyContent(client);
      await waitFor(() => expect(replies.calls).toBe(1));
      await flushTicks();
      await flushTicks();
      expect(thrown).toBe(true);
      expect(reported).toHaveBeenCalledTimes(1);
      expect(reported).toHaveBeenCalledWith(unexpected);
      const kind = await noticeAfterReload(client, releaseWrite);
      expect(kind).toBe("lostDraftsRemain");
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      const next = claimCaseVerification(client, USER, CASE, "content");
      expect(next).not.toBeNull();
      next?.release();
      screen.unmount();
      uninstall();
    },
  );
});

describe("#151 再レビュー（436c94cc）④ S-17 自身が確定して書いた非参加の後でも、独立した実際の取得の答えを一度受ける", () => {
  /**
   * G で S-17 が確かめを始め、別のタブで同じ人が H にログインし直した後に、G の遅い非参加が届く。S-17 は非参加を書き、見張りが H で確かめ直して
   * 参加者と分かり、取り下げる。その後に本当に外され、画面の H での独立した取得が答える
   */
  async function run(reply: Reply) {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const lateAnswer = gate();
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await lateAnswer.promise;
          return HttpResponse.json(
            caseSummary(N, { isParticipant: false, channelId: null }),
          );
        }
        if (state.calls === 2) return HttpResponse.json(caseSummary(N));
        if (reply === "participant") return HttpResponse.json(caseSummary(N));
        if (reply === "notFound")
          return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517画面の404");
        if (reply === "same")
          return HttpResponse.json(client.getQueryData([...SUMMARY]));
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      }),
    );
    await denyContent(client);
    await waitFor(() => expect(state.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    lateAnswer.resolve();
    await waitFor(() => expect(state.calls).toBe(2));
    await waitFor(() =>
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
    );
    await flushTicks();
    clock.now += 1_000;
    const before = client.getQueryData([...SUMMARY]);
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
    await flushTicks();
    expect(state.calls).toBe(3);
    if (reply === "same")
      expect(client.getQueryData([...SUMMARY])).toBe(before);
    const kind = await noticeAfterReload(client, releaseWrite);
    screen.unmount();
    uninstall();
    return kind;
  }

  it.each([
    ["違う値の非参加", "differ"],
    ["同じ値の非参加（同じオブジェクト）", "same"],
    ["404", "notFound"],
  ] as const)(
    "#151 重大（%s）: 取り下げの後の独立した答えで喪失を知らせ、その根拠より前の下書きを消し、合図を1回送る",
    async (_label, reply) => {
      expect(await run(reply)).toBe("lost");
      expect(present(ROOM_DRAFTS)).toEqual([]);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    },
  );

  it("#151 対照（参加者のまま）: 取り下げたまま知らせず、下書きを消さず、合図も送らない", async () => {
    expect(await run("participant")).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });
});

// #151 再レビュー（550a4bfb）①：世代を見分けられなかった取り直しの 404 に、開き直した画面が合流して同じ答えを描いても、消さず合図しない。
// 処理済みの記録は画面ではなく見張りが取得ごとに持つ（画面の作り直しをまたぐ）
describe("#151 再レビュー（550a4bfb）① 開き直した画面が同じ取り直しの答えに合流しても、見分けられない事実を失わない", () => {
  it.each([
    ["404", "notFound"],
    ["非参加", "outsider"],
  ] as const)(
    "#151 重大（%s）: 例外は1回だけ報告し、開き直した画面の描画で消去・合図へ進まない",
    async (_label, reply) => {
      const reported = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      const client = detailClient();
      const uninstall = installCaseAccessLossMonitor(client);
      const releaseWrite = holdWithOtherWrite(client);
      const first = detailScreenOf(client);
      await flushTicks();
      saveDrafts();
      clock.now += 1_000;
      const answer = gate();
      const state = { calls: 0 };
      server.use(
        http.get("/api/cases/:caseId", async () => {
          state.calls += 1;
          await answer.promise;
          return reply === "notFound"
            ? apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517概要の404")
            : HttpResponse.json(
                caseSummary(N, { isParticipant: false, channelId: null }),
              );
        }),
      );
      const unexpected = new TypeError("[UNIT_TEST]5517世代の取得の想定外");
      const getItem = Storage.prototype.getItem;
      let thrown = false;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === GENERATION_KEY && !thrown) {
          thrown = true;
          throw unexpected;
        }
        return getItem.call(this, key);
      });
      await denyContent(client);
      await waitFor(() => expect(state.calls).toBe(1));
      // 応答の前に S-17 を離れ、同じ案件を開き直す（参加者のキャッシュで描き、進行中の取り直しに合流する）
      first.unmount();
      const second = detailScreenOf(client);
      await flushTicks();
      answer.resolve();
      await flushTicks();
      await flushTicks();
      expect(state.calls).toBe(1);
      expect(thrown).toBe(true);
      expect(reported).toHaveBeenCalledTimes(1);
      expect(reported).toHaveBeenCalledWith(unexpected);
      const kind = await noticeAfterReload(client, releaseWrite);
      expect(kind).toBe("lostDraftsRemain");
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      second.unmount();
      uninstall();
    },
  );
});

// #151 再レビュー（550a4bfb）④：S-17 自身が書いた非参加の後の、独立した取得の答えの受け方と、参加者に戻ったときの暫定の喪失の決着。
// G で S-17 が確かめを始め、別のタブで同じ人が H にログインし直した後に、G の遅い非参加が届く。S-17 は非参加を書き、見張りが H で確かめ直す
describe("#151 再レビュー（550a4bfb）④ 自分で書いた非参加の後の独立した取得と、再参加での暫定の喪失の決着", () => {
  type Step = "outsider" | "same" | "participant";

  /** 呼ばれた順の答え（1回目：G の遅い非参加、2回目：H での確かめ直し〔参加者〕、3回目以降：steps）。1・2回目は門で遅らせる */
  function orderedReplies(client: QueryClient, steps: Step[]) {
    const state = { calls: 0, late: gate(), recheck: gate() };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await state.late.promise;
          return HttpResponse.json(
            caseSummary(N, { isParticipant: false, channelId: null }),
          );
        }
        if (state.calls === 2) {
          await state.recheck.promise;
          return HttpResponse.json(caseSummary(N));
        }
        const step = steps[Math.min(state.calls - 3, steps.length - 1)];
        if (step === "participant") return HttpResponse.json(caseSummary(N));
        if (step === "same")
          return HttpResponse.json(client.getQueryData([...SUMMARY]));
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      }),
    );
    return state;
  }

  /** G で確かめを始め、H にログインし直して下書きを書いた後に、G の遅い非参加を届ける（H の確かめ直しは答えを待つ） */
  async function lateOwnLoss(
    client: QueryClient,
    replies: ReturnType<typeof orderedReplies>,
  ) {
    await denyContent(client);
    await waitFor(() => expect(replies.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    replies.late.resolve();
    await waitFor(() => expect(replies.calls).toBe(2));
  }

  it("#151 重大（自分で書いた非参加の描画より前に、H の独立した取得が同じ値で届いた）: 確かめ直しの古い参加者の答えで取り下げず、もう一度確かめ直して知らせ・消去・合図を行う", async () => {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const replies = orderedReplies(client, ["same", "outsider"]);
    // 画面への配布を止め、自分で書いた非参加の描画（効果）より先に、H の取得を終わらせる
    const queue: (() => void)[] = [];
    notifyManager.setScheduler((callback) => queue.push(callback));
    try {
      await lateOwnLoss(client, replies);
      clock.now += 1_000;
      const written = client.getQueryData([...SUMMARY]);
      await client.refetchQueries({ queryKey: [...SUMMARY] });
      expect(replies.calls).toBe(3);
      // 同じ値は、構造の共有で自分の書いたオブジェクトがそのまま使われる
      expect(client.getQueryData([...SUMMARY])).toBe(written);
    } finally {
      notifyManager.setScheduler(defaultScheduler);
    }
    await act(async () => {
      for (const callback of queue.splice(0)) callback();
    });
    await flushTicks();
    replies.recheck.resolve();
    await flushTicks();
    await flushTicks();
    expect(replies.calls).toBe(4);
    const kind = await noticeAfterReload(client, releaseWrite);
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    screen.unmount();
    uninstall();
  });

  async function rejoin(next: Step[]) {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const replies = orderedReplies(client, ["participant", ...next]);
    await lateOwnLoss(client, replies);
    await flushTicks();
    // 自分で書いた非参加を描いた後に、H の取得が先に参加者を返す（参加の期間が進む）
    clock.now += 1_000;
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
    expect(replies.calls).toBe(3);
    // H の確かめ直しが、遅れて参加者を返す
    replies.recheck.resolve();
    await flushTicks();
    await flushTicks();
    for (let index = 0; index < next.length; index += 1) {
      clock.now += 1_000;
      await act(async () => {
        await client.refetchQueries({ queryKey: [...SUMMARY] });
      });
      await flushTicks();
    }
    const kind = await noticeAfterReload(client, releaseWrite);
    screen.unmount();
    uninstall();
    return kind;
  }

  it("#151 重大（逆の誤通知：H の取得で参加者に戻った後に、確かめ直しも参加者を返す）: その案件の暫定の喪失だけを取り下げ、知らせず、下書きを消さず、合図も送らない", async () => {
    expect(await rejoin([])).toBeNull();
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  it("#151 対照（#308：参加者に戻った後に、また外された）: 新しい期間の喪失として知らせ、根拠より前の下書きを消し、合図を1回送る", async () => {
    expect(await rejoin(["outsider"])).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  });
});

// #151 再レビュー（550a4bfb）③：同じ世代・同じ開始ミリ秒の別の取得を、1つの根拠にまとめない。
// 画面の外の返信の拒否からの見張りの直接の確かめ（A）と、直後に参加者のキャッシュで開いた S-17 の概要の取得（B）が、同じ世代・同じ時刻に始まる。
// 別のタブが A の根拠より後に下書きを書き、A の非参加で見張りがいまのログインで確かめ直す（古い参加者を読む）間に、B が非参加を返す
describe("#151 再レビュー（550a4bfb）③ 同じ世代・同じミリ秒に始めた別の取得を、1つの根拠にまとめない", () => {
  async function run(bOffset: number) {
    // 1回目：A（非参加）、2回目：B（非参加）、3回目：確かめ直し（古い参加者）、4回目：もう一度の確かめ直し（非参加）
    const answers = serverAnswers([
      "outsider",
      "outsider",
      "participant",
      "outsider",
    ]);
    answers.gates[3]?.resolve();
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    await startOutsideVerification(client);
    await waitFor(() => expect(answers.calls).toBe(1));
    const screen = detailScreenOf(client);
    await flushTicks();
    clock.now += bOffset;
    const bFetch = client.refetchQueries({ queryKey: [...SUMMARY] });
    await waitFor(() => expect(answers.calls).toBe(2));
    clock.now += 1_000;
    saveDrafts();
    clock.now += 1_000;
    answers.gates[0]?.resolve();
    await waitFor(() => expect(answers.calls).toBe(3));
    await flushTicks();
    answers.gates[1]?.resolve();
    await act(async () => {
      await bFetch;
    });
    await flushTicks();
    answers.gates[2]?.resolve();
    await flushTicks();
    await flushTicks();
    const calls = answers.calls;
    const kind = await noticeAfterReload(client, releaseWrite);
    screen.unmount();
    uninstall();
    return { kind, calls };
  }

  it.each([
    ["同じミリ秒", 0],
    ["1ミリ秒後（対照）", 1],
  ] as const)(
    "#151 重大（B の開始が A と%s）: 確かめ直しの古い参加者の答えで取り下げず、もう一度確かめ直して知らせ・消去・合図を行う",
    async (_label, offset) => {
      const { kind, calls } = await run(offset);
      expect(calls).toBe(4);
      expect(kind).toBe("lost");
      expect(present(ROOM_DRAFTS)).toEqual([]);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    },
  );
});

// #151 再レビュー（550a4bfb）③ 後半：確かめ直しの最中に独立した根拠が合流し、確かめ直しも非参加で合図・消去を済ませたら、
// 処理済みの根拠で、もう一度確かめ直さない（余分な取得と保留が5秒を超えると、消去済みでも「残っている」の知らせになるため）
describe("#151 再レビュー（550a4bfb）③ 確かめ直しで合図・消去を済ませた後に、処理済みの根拠で確かめ直しを重ねない", () => {
  it("#151 重大（独立した H の非参加が合流し、確かめ直しも非参加）: 確かめ直しは1回で、喪失を知らせ、下書きを消し、合図を1回送る", async () => {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    // 1回目：G の遅い非参加、2回目：H での確かめ直し（非参加）、3回目：H の独立した取得（非参加）、4回目以降：余分な確かめ直し
    const state = { calls: 0, late: gate(), recheck: gate() };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) await state.late.promise;
        if (state.calls === 2) await state.recheck.promise;
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      }),
    );
    await denyContent(client);
    await waitFor(() => expect(state.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    state.late.resolve();
    await waitFor(() => expect(state.calls).toBe(2));
    await flushTicks();
    clock.now += 1_000;
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
    expect(state.calls).toBe(3);
    state.recheck.resolve();
    await flushTicks();
    await flushTicks();
    expect(state.calls).toBe(3);
    const kind = await noticeAfterReload(client, releaseWrite);
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    screen.unmount();
    uninstall();
  });
});

// #151 再レビュー（4878420a）④：再参加の取得が、喪失の根拠より後に始めたかを、時計ではなく取得の開始の番号で比べる。
// 比べられない（世代を読めない取得の参加者・競合より前に始めた取得）ときは、参加の期間を進めず、未処理の根拠を捨てずに、
// 競合の後に始めたいまのログインの確かめ直しで決着させる。G で S-17 が確かめを始め、別のタブで同じ人が H にログインし直した後に、
// G の遅い非参加 A が届く。S-17 は非参加を書き、見張りが H で確かめ直す（R1）。その間に H の取得が答える
describe("#151 再レビュー（4878420a）④ 再参加の取得の開始順で暫定の喪失を決着させ、比べられなければ確かめ直しで決める", () => {
  type Planned = { answer: Answer; held?: boolean };

  /** 呼ばれた順の答え（見張りの直接の確かめも、画面の取得も、同じ GET を呼ぶ）。held の答えは門で遅らせる */
  function scriptedServer(plan: Planned[]) {
    const state = {
      calls: 0,
      gates: plan.map(() => gate()),
    };
    plan.forEach((step, index) => {
      if (step.held !== true) state.gates[index]?.resolve();
    });
    server.use(
      http.get("/api/cases/:caseId", async () => {
        const index = Math.min(state.calls, plan.length - 1);
        state.calls += 1;
        await state.gates[index]?.promise;
        const answer = plan[index]?.answer;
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

  /** 次の取得の開始で、世代の読み取りだけが1回 SecurityError になる（世代を読めない取得） */
  function unreadableAtNextRead() {
    const getItem = Storage.prototype.getItem;
    const state = { armed: true, thrown: false };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && state.armed) {
        state.armed = false;
        state.thrown = true;
        throw new DOMException("[UNIT_TEST]5517保存先の拒否", "SecurityError");
      }
      return getItem.call(this, key);
    });
    return state;
  }

  type Start = "later" | "same" | "earlier";

  async function screenFetch(client: QueryClient) {
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
  }

  /**
   * A（G の遅い非参加）→ R1（H の確かめ直し。門で止める）→ [merge なら C（H の独立した非参加）] → B（H の参加者。開始の時刻は start）→ R1 の答え → 残りの確かめ直し。
   * unreadable なら B の取得の開始で世代を読めない
   */
  async function run({
    start,
    merge = false,
    unreadable = false,
    plan,
  }: {
    start: Start;
    merge?: boolean;
    unreadable?: boolean;
    plan: Planned[];
  }) {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const script = scriptedServer(plan);
    const startedA = clock.now;
    await denyContent(client);
    await waitFor(() => expect(script.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    script.gates[0]?.resolve();
    await waitFor(() => expect(script.calls).toBe(2));
    await flushTicks();
    if (merge) {
      clock.now += 1_000;
      await screenFetch(client);
      expect(script.calls).toBe(3);
    }
    // B の開始の時刻（同値・時計の後退は、A の開始と比べる。確かめ直しの開始ではない）
    if (start === "same") clock.now = startedA;
    else if (start === "earlier") clock.now = startedA - 5_000;
    else clock.now += 1_000;
    const unread = unreadable ? unreadableAtNextRead() : null;
    await screenFetch(client);
    if (unread !== null) {
      expect(unread.thrown).toBe(true);
      vi.mocked(Storage.prototype.getItem).mockRestore();
    }
    clock.now += 1_000;
    script.gates[1]?.resolve();
    await flushTicks();
    await flushTicks();
    await flushTicks();
    const kind = await noticeAfterReload(client, releaseWrite);
    const calls = script.calls;
    screen.unmount();
    uninstall();
    return { kind, calls };
  }

  const STARTS = [
    ["A と同じミリ秒", "same"],
    ["時計の後退（A より前の時刻）", "earlier"],
    ["A より後の時刻（対照）", "later"],
  ] as const;

  it.each(STARTS)(
    "#151 重大（B の開始が%s）: 後に始めた H の参加者の取得で、その案件の暫定の喪失だけを取り下げ、知らせず、下書きを消さず、合図も送らない",
    async (_label, start) => {
      const { kind, calls } = await run({
        start,
        plan: [
          { answer: "outsider", held: true },
          { answer: "participant", held: true },
          { answer: "participant" },
        ],
      });
      expect(calls).toBe(3);
      expect(kind).toBeNull();
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    },
  );

  it.each(STARTS)(
    "#151 重大（合流：独立した H の非参加 C の後に、B の開始が%s）: C より後に始めた参加者の取得で取り下げ、知らせず、下書きを消さず、合図も送らない",
    async (_label, start) => {
      const { kind, calls } = await run({
        start,
        merge: true,
        plan: [
          { answer: "outsider", held: true },
          { answer: "participant", held: true },
          { answer: "outsider" },
          { answer: "participant" },
        ],
      });
      expect(calls).toBe(4);
      expect(kind).toBeNull();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    },
  );

  // R1 が非参加でも、R1 より後に始めた B（世代を読めない参加者）がある：後の参加を古い答えで覆さず、消さず合図もしない
  // （#151 再レビュー 1f93afbd ④。4878420a の対応では R1 の非参加で消していた）
  it("#151 重大（世代を読めない B の参加者は証明にしない。R1 が参加者）: 期間を進めずに R1 の答えで取り下げる", async () => {
    const { kind, calls } = await run({
      start: "later",
      unreadable: true,
      plan: [
        { answer: "outsider", held: true },
        { answer: "participant", held: true },
        { answer: "participant" },
      ],
    });
    expect(calls).toBe(3);
    expect(kind).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  // R1 の非参加と、R1 より後に始めた B の参加者のどちらが新しいか決められない：暫定の判断なので、確定した効果（合図・消去）をせず、
  // 旧方式の「残っている」の知らせ（宛先の照合も期限もない複合の知らせ）も足さない（#151 再レビュー 8ff1e9aa ②③。回答49D・51・63：
  // 残っている可能性の注意は、同じログインの本人だけに #555 の仕組みで出す）。未決の間の案内（質問70）は固定しない。
  // 決まる場合（いまのログインの R2 が非参加・参加者）の対照は、下の「競合の後の確かめ直し R2」の試験
  it("#151 重大（世代を読めない B の参加者の後に、R1 が非参加）: 消さず、合図せず、旧方式の複合の知らせも出さず、読み込み直しは1回", async () => {
    vi.mocked(noteDraftsRemain).mockClear();
    const { kind, calls } = await run({
      start: "later",
      unreadable: true,
      plan: [
        { answer: "outsider", held: true },
        { answer: "outsider", held: true },
        { answer: "participant" },
      ],
    });
    expect(calls).toBe(3);
    expectUndecidedAfterReload(kind);
  });

  it("#151 重大（合流の後の、世代を読めない B の参加者。R1 も非参加）: R1 より後に始めた B の参加を古い答えで覆さず、競合の後の確かめ直し R2 で1回だけ決める（参加者なら取り下げ）", async () => {
    const { kind, calls } = await run({
      start: "later",
      merge: true,
      unreadable: true,
      plan: [
        { answer: "outsider", held: true },
        { answer: "outsider", held: true },
        { answer: "outsider" },
        { answer: "participant" },
        { answer: "participant" },
      ],
    });
    expect(calls).toBe(5);
    expect(kind).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  it.each([
    ["参加者", "participant", null, 0],
    ["非参加（対照）", "outsider", "lost", 1],
  ] as const)(
    "#151 重大（合流の後の、世代を読めない B の参加者。競合の後の確かめ直し R2 が%s）: R1 の古い答えで決めず、R2 で決着させる",
    async (_label, recheck, expected, sent) => {
      const { kind, calls } = await run({
        start: "later",
        merge: true,
        unreadable: true,
        plan: [
          { answer: "outsider", held: true },
          { answer: "participant", held: true },
          { answer: "outsider" },
          { answer: "participant" },
          { answer: recheck },
        ],
      });
      expect(calls).toBe(5);
      expect(kind).toBe(expected);
      expect(present(ROOM_DRAFTS)).toEqual(sent === 0 ? ROOM_DRAFTS : []);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(sent);
    },
  );
});

// #151 再レビュー（4878420a）①④：S-17 の取り直し A を始めるときの世代の取得だけが例外になり（A の根拠は見分けられない）、A の途中で
// 別の取り直し B（TODO の書き込みの後の取り直しなど）が A を取り消して置き換える。A の待ち手は B の答えを受け取るが、それは A の答えではない。
// B の世代は読めるので、A の見分けられない世代・時刻に B の番号を混ぜず、独立した B の根拠（世代・時刻・番号）で扱う。
// 同じ取り直しへの合流（A 自身の答え）・取り消しだけ・同じ値の参加者は対照
describe("#151 再レビュー（4878420a）①④ 取り直し A が独立した取得 B に置き換わったら、A の見分けられない根拠に B を混ぜない", () => {
  type Variant =
    | "replaced404"
    | "replaced404LateDraft"
    | "replacedParticipant"
    | "own404"
    | "cancelOnly";
  const THREAD_DRAFT = ROOM_DRAFTS[1] ?? "";

  async function run(variant: Variant) {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const requestedBefore = vi.mocked(requestAccessLossReload).mock.calls
      .length;
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    saveDrafts();
    clock.now += 1_000;
    const state = { calls: 0, a: gate(), b: gate() };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await state.a.promise;
          return variant === "own404"
            ? apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517A の404")
            : HttpResponse.json(caseSummary(N));
        }
        if (state.calls === 2) await state.b.promise;
        // 3回目：B の開始より後の下書きがあるときの、いまのログインでの確かめ直し（参加者のまま）
        if (state.calls >= 3) return HttpResponse.json(caseSummary(N));
        return variant === "replacedParticipant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517B の404");
      }),
    );
    // A を始めるときの世代の取得だけが1回投げる（取得の開始の時点では読める）
    const unexpected = new TypeError("[UNIT_TEST]5517世代の取得の想定外");
    const getItem = Storage.prototype.getItem;
    let thrown = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && !thrown) {
        thrown = true;
        throw unexpected;
      }
      return getItem.call(this, key);
    });
    await denyContent(client);
    await waitFor(() => expect(state.calls).toBe(1));
    expect(thrown).toBe(true);
    clock.now += 1_000;
    let bFetch: Promise<void> | undefined;
    const replaced = variant.startsWith("replaced");
    if (replaced) {
      // 進行中の A を取り消して、B が始まる（データがあるときの取り直しの既定の動き）
      bFetch = client.refetchQueries({ queryKey: [...SUMMARY] });
      await waitFor(() => expect(state.calls).toBe(2));
    }
    clock.now += 1_000;
    // B の開始より後に書いた下書き（B の根拠で消さず、いまのログインで確かめ直す）
    if (variant === "replaced404LateDraft")
      window.localStorage.setItem(
        THREAD_DRAFT,
        JSON.stringify({
          body: "[UNIT_TEST]5517新しい下書き",
          updatedAt: clock.now,
        }),
      );
    clock.now += 1_000;
    if (variant === "cancelOnly")
      await act(async () => {
        await client.cancelQueries({ queryKey: [...SUMMARY] });
      });
    else if (variant === "own404") state.a.resolve();
    else state.b.resolve();
    await act(async () => {
      await bFetch;
    });
    await flushTicks();
    await flushTicks();
    const calls = state.calls;
    const requested =
      vi.mocked(requestAccessLossReload).mock.calls.length - requestedBefore;
    const kind =
      requested > 0 ? await noticeAfterReload(client, releaseWrite) : null;
    state.a.resolve();
    state.b.resolve();
    const next = claimCaseVerification(client, USER, CASE, "content");
    const claimable = next !== null;
    next?.release();
    screen.unmount();
    uninstall();
    return { kind, calls, reported, unexpected, requested, claimable };
  }

  it("#151 重大（B が 404）: B の根拠で喪失を知らせ、B の開始までの下書きを消し、合図を1回送る。例外は1回だけ報告し、担当を外す", async () => {
    const { kind, calls, reported, unexpected, claimable } =
      await run("replaced404");
    expect(calls).toBe(2);
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual([]);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(claimable).toBe(true);
  });

  it("#151 重大（B が 404、B の開始より後の下書きあり）: B の根拠では消さず、いまのログインで1回確かめ直し、参加者なら取り下げて消さず合図もしない", async () => {
    const { kind, calls, reported } = await run("replaced404LateDraft");
    expect(calls).toBe(3);
    expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
    expect(kind).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it("#151 対照（B が同じ値の参加者）: 喪失にせず、読み込み直しを求めず、消さず、合図も送らない", async () => {
    const { kind, calls, requested, claimable } = await run(
      "replacedParticipant",
    );
    expect(calls).toBe(2);
    expect(requested).toBe(0);
    expect(kind).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(claimable).toBe(true);
  });

  it("#151 対照（置き換えなし：A 自身の 404）: A の見分けられない根拠のまま、消さず合図せず、残っている可能性を知らせる", async () => {
    const { kind, calls, reported } = await run("own404");
    expect(calls).toBe(1);
    expect(kind).toBe("lostDraftsRemain");
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(reported).toHaveBeenCalledTimes(1);
  });

  it("#151 対照（取り消しだけ）: 答えのない確かめとして中身を隠して読み込み直し、消さず合図もしない", async () => {
    const { kind, calls, claimable } = await run("cancelOnly");
    expect(calls).toBe(1);
    expect(kind).toBe("lost");
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    expect(claimable).toBe(true);
  });
});

// #151 再レビュー（4878420a）手動の再試行：概要の取り直しが 5xx で確かめられない表示から、利用者が再試行を押す。
// 始めるときの世代の取得の想定外の例外で同期に中断せず（自動の確かめと同じく1回報告して見分けられない根拠で続ける）、
// 答えの後の処理の想定外の例外も標準の報告に渡す（未処理の拒否にしない）
describe("#151 再レビュー（4878420a）手動の再試行の世代の例外と、決着の例外", () => {
  async function unverifiedScreen(retryAnswer: "participant" | "notFound") {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    saveDrafts();
    clock.now += 1_000;
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        state.calls += 1;
        if (state.calls === 1)
          return apiErrorResponse(500, "INTERNAL", "[UNIT_TEST]5517概要の500");
        return retryAnswer === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517再試行の404");
      }),
    );
    await denyContent(client);
    await waitFor(() => expect(state.calls).toBe(1));
    await flushTicks();
    expect(screen.result.current.unverified).toBe(true);
    // 確かめられない表示で読み込み直しを求めているので、待機を解いて読み込み直しまで済ませる（次の試験へ持ち越さない）
    const done = async () => {
      const kind = await noticeAfterReload(client, releaseWrite);
      screen.unmount();
      uninstall();
      return kind;
    };
    return { client, screen, state, reported, done };
  }

  it("#151（再試行を始めるときの世代の取得の例外）: 同期に投げず、例外を1回報告し、取得して答えまで処理し、次の確かめを担当できる", async () => {
    const { client, screen, state, reported, done } =
      await unverifiedScreen("participant");
    const unexpected = new TypeError("[UNIT_TEST]5517世代の取得の想定外");
    const getItem = Storage.prototype.getItem;
    let thrown = false;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (key === GENERATION_KEY && !thrown) {
        thrown = true;
        throw unexpected;
      }
      return getItem.call(this, key);
    });
    act(() => {
      expect(() => screen.result.current.retry()).not.toThrow();
    });
    await waitFor(() => expect(state.calls).toBe(2));
    await flushTicks();
    expect(thrown).toBe(true);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    expect(screen.result.current.unverified).toBe(false);
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    const next = claimCaseVerification(client, USER, CASE, "content");
    expect(next).not.toBeNull();
    next?.release();
    await done();
  });

  it("#151（再試行の答えの後の処理の例外）: 下書きの消去の想定外の例外を標準の報告に1回渡し、未処理の拒否にしない", async () => {
    const { state, reported, screen, done } =
      await unverifiedScreen("notFound");
    const unexpected = new TypeError("[UNIT_TEST]5517消去の想定外");
    const removeItem = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (ROOM_DRAFTS.includes(key)) throw unexpected;
      removeItem.call(this, key);
    });
    act(() => {
      screen.result.current.retry();
    });
    await waitFor(() => expect(state.calls).toBe(2));
    await flushTicks();
    await flushTicks();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    await done();
  });
});

// #151 再レビュー（4878420a）購読中の例外：自分で書いた非参加の後の、独立した取得の答えを待つ処理は、概要の Query の出来事の購読の中で動く。
// そこで下書きの消去が想定外の例外を投げても、取得の成功を失敗に変えず、例外を標準の報告に1回渡す
describe("#151 再レビュー（4878420a）独立した取得の答えを待つ処理の例外を、取得の結果に混ぜない", () => {
  it("#151（本人の操作の待ちなし・すぐの消去だけ例外）: 取得は成功のまま、例外を1回報告し、知らせ・合図は1回、保留は残さない", async () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const lateAnswer = gate();
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await lateAnswer.promise;
          return HttpResponse.json(
            caseSummary(N, { isParticipant: false, channelId: null }),
          );
        }
        if (state.calls === 2) return HttpResponse.json(caseSummary(N));
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      }),
    );
    await denyContent(client);
    await waitFor(() => expect(state.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    lateAnswer.resolve();
    await waitFor(() => expect(state.calls).toBe(2));
    await waitFor(() =>
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE),
    );
    await flushTicks();
    clock.now += 1_000;
    const unexpected = new TypeError("[UNIT_TEST]5517消去の想定外");
    const removeItem = Storage.prototype.removeItem;
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(function (
      this: Storage,
      key: string,
    ) {
      if (ROOM_DRAFTS.includes(key)) throw unexpected;
      removeItem.call(this, key);
    });
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
    expect(state.calls).toBe(3);
    const query = client
      .getQueryCache()
      .find({ queryKey: [...SUMMARY], exact: true });
    expect(query?.state.status).toBe("success");
    expect(query?.state.error).toBeNull();
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    vi.mocked(Storage.prototype.removeItem).mockRestore();
    const kind = await noticeAfterReload(client, releaseWrite);
    expect(kind).toBe("lost");
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
    screen.unmount();
    uninstall();
  });
});

// #151 再レビュー（4878420a）④ 画面の外：S-17 の通常の概要の取得 B（G）の途中で S-17 を離れ、別のタブで H にログインし直した後に、
// 取得済みの返信の拒否から見張りが画面の外で直接確かめる（C。H）。開き直した S-17 が B に合流して B の非参加を描き、H で確かめ直す（R）間に、
// B より後に始めた C が参加者を返す。C の開始の組（番号・世代）で、その案件の暫定の喪失だけを取り下げる（回答50A）
describe("#151 再レビュー（4878420a）④ 画面の外の直接の確かめで参加者に戻ったときも、開始の組で暫定の喪失を決着させる", () => {
  // C は R より前に始めた（開始の番号だけでは R の答えを覆せない。#151 再レビュー 1f93afbd ④-3）。C が先に届いても、R の答えで決める。
  // R が非参加でも、C の参加者の答えは R の最中に届いた（サーバーが読んだ順は、開始の順からは決められない）ので、確定した効果（合図・消去）は
  // 保留し、旧方式の複合の知らせも足さない（#151 再レビュー 8ff1e9aa ②③。前回は R の非参加で消していた）。未決の間の案内（質問70）は固定しない。
  // 対照：重なりが解けた後の、いまのログインの直接の確かめ D の 404 では、喪失として知らせ、合図を1回送り、その案件の部屋の下書きだけを消す
  it.each([
    ["参加者", "participant", "withdrawn"],
    [
      "非参加（C の参加と、どちらが新しいか決められない）",
      "outsider",
      "undecided",
    ],
    [
      "非参加の後に、重なりの解けたいまのログインの直接の確かめ D が 404（対照）",
      "outsider",
      "confirmedLater",
    ],
  ] as const)(
    "#151 重大（B の非参加から確かめ直し R が始まった後に、R より前に始めた C が参加者を返し、R が%s）: R の答えで決める",
    async (_label, recheck, outcome) => {
      vi.mocked(noteDraftsRemain).mockClear();
      // 1回目：B（非参加）、2回目：C（参加者）、3回目：R。どれも門で止める
      const answers = serverAnswers(["outsider", "participant", recheck]);
      // C の確かめ（見張りの直接の確かめ）が進行中か。担当を取れたらすぐ外す（見張りは、答えの処理を終える同じ処理の中で担当を外す）
      const outsideRunning = () => {
        const probe = claimCaseVerification(client, USER, CASE, "list");
        probe?.release();
        return probe === null;
      };
      const client = detailClient();
      const uninstall = installCaseAccessLossMonitor(client);
      const releaseWrite = holdWithOtherWrite(client);
      const first = detailScreenOf(client);
      await flushTicks();
      const bFetch = client.refetchQueries({ queryKey: [...SUMMARY] });
      await waitFor(() => expect(answers.calls).toBe(1));
      first.unmount();
      clock.now += 1_000;
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      saveDrafts();
      saveOtherRoomDraft();
      clock.now += 1_000;
      await startOutsideVerification(client);
      await waitFor(() => expect(answers.calls).toBe(2));
      const second = detailScreenOf(client);
      await flushTicks();
      answers.gates[0]?.resolve();
      await act(async () => {
        await bFetch;
      });
      await waitFor(() => expect(answers.calls).toBe(3));
      await flushTicks();
      vi.mocked(withdrawAccessLoss).mockClear();
      expect(outsideRunning()).toBe(true);
      answers.gates[1]?.resolve();
      // 固定の待ちではなく、C の答えの処理を終えたこと（担当が外れたこと）を見てから確かめる
      await waitFor(() => expect(outsideRunning()).toBe(false));
      // C の参加者の答えを処理した後・R の答えの前：取り下げず、合図・消去もしない（C は R より前に始めたので、R の答えを待つ）
      expect(withdrawAccessLoss).not.toHaveBeenCalled();
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      answers.gates[2]?.resolve();
      await flushTicks();
      await flushTicks();
      expect(answers.calls).toBe(3);
      if (outcome === "confirmedLater") {
        // 画面を離れ、いまのログインのまま画面の外で再び拒否を受けて直接確かめる（D）
        second.unmount();
        const later = serverAnswers(["notFound"]);
        later.gates[0]?.resolve();
        clock.now += 1_000;
        await startOutsideVerification(client);
        await waitFor(() => expect(later.calls).toBe(1));
        await waitFor(() => expect(outsideRunning()).toBe(false));
        await flushTicks();
      }
      const kind = await noticeAfterReload(client, releaseWrite);
      // R の後に確かめ直しを重ねていない（R の答えの処理を終えてから D を始めた）
      expect(answers.calls).toBe(3);
      if (outcome === "withdrawn") {
        expect(kind).toBeNull();
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
        expect(noteDraftsRemain).not.toHaveBeenCalled();
      } else if (outcome === "undecided") {
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        expectUndecidedAfterReload(kind);
      } else {
        expect(kind).toBe("lost");
        expect(present(ROOM_DRAFTS)).toEqual([]);
        expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
        expect(noteDraftsRemain).not.toHaveBeenCalled();
      }
      if (outcome !== "confirmedLater") second.unmount();
      uninstall();
    },
  );
});

// #151 再レビュー（1f93afbd）④：期間の更新を待たせている間の、後の取得と新しい拒否。
// G の遅い非参加 A → H の確かめ直し R1（門で止める）→ 世代を読めない参加者の取得 B（期間の更新を待たせる）の後に、
// (1) 世代の読める H の参加者の取得 B2 が届いてから R1 が非参加を返す：R1 より後に始めた B2 で決着し、R1 の古い非参加で下書きを消さない
// (2) 新しい拒否から S-17 が確かめ C を始め、R1 と C の答えが両順で届く：C の 404 を、期間の更新・処理済みの印で捨てない
describe("#151 再レビュー（1f93afbd）④ 期間の更新を待たせている間の後の参加者の取得と、新しい拒否を古い答えで覆さない", () => {
  type Reply =
    "outsider" | "participant" | "participantOther" | "notFound" | "error500";
  type Planned = { reply: Reply; held?: boolean };

  function scripted(plan: Planned[]) {
    const state = { calls: 0, gates: plan.map(() => gate()) };
    plan.forEach((step, index) => {
      if (step.held !== true) state.gates[index]?.resolve();
    });
    server.use(
      http.get("/api/cases/:caseId", async () => {
        const index = Math.min(state.calls, plan.length - 1);
        state.calls += 1;
        await state.gates[index]?.promise;
        const reply = plan[index]?.reply;
        if (reply === "participant") return HttpResponse.json(caseSummary(N));
        if (reply === "participantOther")
          return HttpResponse.json(caseSummary(N, { participantCount: 3 }));
        if (reply === "outsider")
          return HttpResponse.json(
            caseSummary(N, { isParticipant: false, channelId: null }),
          );
        if (reply === "error500")
          return apiErrorResponse(500, "INTERNAL", "[UNIT_TEST]5517概要の500");
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5517概要の404");
      }),
    );
    return state;
  }

  /** 次の世代の読み取りだけ SecurityError（その取得の開始の世代を読めない） */
  function unreadableOnce() {
    const getItem = Storage.prototype.getItem;
    const state = { thrown: false };
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (key === GENERATION_KEY && !state.thrown) {
          state.thrown = true;
          throw new DOMException(
            "[UNIT_TEST]5517保存先の拒否",
            "SecurityError",
          );
        }
        return getItem.call(this, key);
      });
    return { state, restore: () => spy.mockRestore() };
  }

  async function screenFetch(client: QueryClient) {
    await act(async () => {
      await client.refetchQueries({ queryKey: [...SUMMARY] });
    });
    await flushTicks();
  }

  /** A・R1・B（世代を読めない参加者）まで進める。R1 は門で止めたまま */
  async function untilDeferred(
    plan: Planned[],
    { unreadableB = true }: { unreadableB?: boolean } = {},
  ) {
    const client = detailClient();
    const uninstall = installCaseAccessLossMonitor(client);
    const releaseWrite = holdWithOtherWrite(client);
    const screen = detailScreenOf(client);
    await flushTicks();
    const script = scripted(plan);
    await denyContent(client);
    await waitFor(() => expect(script.calls).toBe(1));
    clock.now += 1_000;
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    saveDrafts();
    clock.now += 1_000;
    script.gates[0]?.resolve();
    await waitFor(() => expect(script.calls).toBe(2));
    await flushTicks();
    clock.now += 1_000;
    const unread = unreadableB ? unreadableOnce() : null;
    await screenFetch(client);
    expect(script.calls).toBe(3);
    if (unread !== null) {
      expect(unread.state.thrown).toBe(true);
      unread.restore();
    }
    const finish = async () => {
      const kind = await noticeAfterReload(client, releaseWrite);
      screen.unmount();
      uninstall();
      return kind;
    };
    return { client, script, screen, finish };
  }

  it.each([
    ["同じ値（描き直しなし）", "participant"],
    ["別の値（描き直しあり）", "participantOther"],
  ] as const)(
    "#151 重大（B2 が%s で、その後に R1 が非参加）: R1 より後に始めた現ログインの B2 で取り下げ、R1 の古い非参加で下書きを消さず、合図もしない",
    async (_label, b2) => {
      const { client, script, finish } = await untilDeferred([
        { reply: "outsider", held: true },
        { reply: "outsider", held: true },
        { reply: "participant" },
        { reply: b2 },
      ]);
      clock.now += 1_000;
      await screenFetch(client);
      expect(script.calls).toBe(4);
      script.gates[1]?.resolve();
      await flushTicks();
      await flushTicks();
      expect(script.calls).toBe(4);
      expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
      expect(await finish()).toBeNull();
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    },
  );

  it("#151 対照（B の世代を読めた。R1 は非参加）: B で取り下げて期間を進め、R1 の答えは使わない", async () => {
    const { script, finish } = await untilDeferred(
      [
        { reply: "outsider", held: true },
        { reply: "outsider", held: true },
        { reply: "participant" },
      ],
      { unreadableB: false },
    );
    script.gates[1]?.resolve();
    await flushTicks();
    await flushTicks();
    expect(await finish()).toBeNull();
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
  });

  it.each([
    ["R1 の参加者が先、C の 404 が後", "recheckFirst", "notFound", "lost", 5],
    ["C の 404 が先、R1 の参加者が後（対照）", "cFirst", "notFound", "lost", 5],
    [
      "R1 の参加者が先、C は 5xx（対照）",
      "recheckFirst",
      "error500",
      "lost",
      4,
    ],
    ["C の 5xx が先、R1 の参加者が後", "cFirst", "error500", "lost", 5],
  ] as const)(
    "#151 重大（R1 の参加者の答えの前に、再び外されて S-17 が確かめ C を始めた。%s）: 古い参加者の答えで C を捨てない",
    async (_label, order, cReply, expected, calls) => {
      const { client, script, finish } = await untilDeferred([
        { reply: "outsider", held: true },
        { reply: "participant", held: true },
        { reply: "participant" },
        { reply: cReply, held: true },
        { reply: "outsider" },
      ]);
      clock.now += 1_000;
      await denyContent(client);
      await waitFor(() => expect(script.calls).toBe(4));
      clock.now += 1_000;
      const first = order === "recheckFirst" ? 1 : 3;
      const second = order === "recheckFirst" ? 3 : 1;
      script.gates[first]?.resolve();
      await flushTicks();
      await flushTicks();
      script.gates[second]?.resolve();
      await flushTicks();
      await flushTicks();
      await flushTicks();
      expect(script.calls).toBe(calls);
      expect(await finish()).toBe(expected);
      // 5xx だけで R1 の参加者が先なら、確かめられないまま隠すだけ（消さない・合図しない）
      const confirmed = !(cReply === "error500" && order === "recheckFirst");
      expect(present(ROOM_DRAFTS)).toEqual(confirmed ? [] : ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(
        confirmed ? 1 : 0,
      );
    },
  );

  // #151 再レビュー（8ff1e9aa）：案件・本人・取得ごとの3つの条件で見る。
  //   (a) 同じ取得の処理は一度：前の期間で確かめが処理した取得（C の 404）は、期間を進めた後に同じ答えが遅れて描かれても、新しい根拠にしない
  //   (b) 暫定の判断と確定した効果を分ける：確かめ直しの答えと、その最中に届いた参加者の答えのどちらが新しいか決められないときは、
  //       合図・消去（確定した効果）をせず、旧方式の「残っている」の知らせ（期限も宛先の照合もない複合の知らせ）も足さない。暫定の喪失の知らせは残す
  //   (c) いまのログインで参加が分かった取得（50A）では、その案件の暫定の喪失だけを取り下げる（決着の後・入口の終了の前に届いても）
  describe("8ff1e9aa", () => {
    // 入口の差し替えの呼び出しの記録は試験をまたいで残るので、この試験の分だけを数える（実装は残す）
    beforeEach(() => {
      vi.mocked(withdrawAccessLoss).mockClear();
      vi.mocked(noteDraftsRemain).mockClear();
    });

    // ① 前の期間で確かめが処理した C の 404 と、期間を進めた後の独立した取得。描画を止める差し替え（notifyManager）を入れても、
    // この構成では C の確かめの決着の中で画面が自分の状態を更新して描き直し、C は前の期間のうちに処理済み（own）として描かれる
    // （調査用の一時的な記録で確認）。そのため、C の描画を R2 の後まで遅らせる順は、画面の試験では作れない。
    // 処理済みの印を期間をまたいで受け直さないことは、下の見張りの試験で直接確かめる
    it.each([
      ["C を描いてから R1・R2", "first", "error500", null, false, 5],
      ["R1・R2 の後に画面を開き直した", "remount", "error500", null, false, 6],
      [
        "R1・R2 の後に、独立した取得 D が本当に 404",
        "realLoss",
        "notFound",
        "lost",
        true,
        6,
      ],
    ] as const)(
      "#151 重大①（R1 の答えの前に C の 404 を確かめが処理し、R1・R2 がいまのログインの参加者。%s）: 処理済みの C で消さず、後の新しい拒否は捨てない",
      async (_label, after, sixth, expected, confirmed, calls) => {
        const { client, script, screen, finish } = await untilDeferred([
          { reply: "outsider", held: true },
          { reply: "participant", held: true },
          { reply: "participant" },
          { reply: "notFound", held: true },
          { reply: "participant" },
          { reply: sixth },
        ]);
        saveOtherRoomDraft();
        clock.now += 1_000;
        await denyContent(client);
        await waitFor(() => expect(script.calls).toBe(4));
        clock.now += 1_000;
        script.gates[3]?.resolve();
        await flushTicks();
        await flushTicks();
        // C を確かめが処理した後・R1 の答えの前：取り下げず、合図・消去もしない
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        script.gates[1]?.resolve();
        await flushTicks();
        await flushTicks();
        await flushTicks();
        expect(script.calls).toBe(5);
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
        let again: ReturnType<typeof detailScreenOf> | null = null;
        if (after === "remount") {
          screen.unmount();
          again = detailScreenOf(client);
          await flushTicks();
          await flushTicks();
        }
        if (after === "realLoss") {
          clock.now += 1_000;
          await screenFetch(client);
        }
        expect(script.calls).toBe(calls);
        expect(await finish()).toBe(expected);
        again?.unmount();
        // 確定したときも、消すのはその案件の部屋の下書きだけ。処理済みの C では二重に消さない（合図は1回）
        expect(present(ROOM_DRAFTS)).toEqual(confirmed ? [] : ROOM_DRAFTS);
        expect(present([OTHER_ROOM_DRAFT])).toEqual([OTHER_ROOM_DRAFT]);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(
          confirmed ? 1 : 0,
        );
        expect(noteDraftsRemain).not.toHaveBeenCalled();
      },
    );

    it("#151 重大①（見張り：前の期間で処理済みの取得の答え）: 参加の期間を進めた後も処理済みのまま。後に始めた別の取得の答えは処理済みにしない", async () => {
      const client = detailClient();
      const uninstall = installCaseAccessLossMonitor(client);
      const script = scripted([{ reply: "notFound" }, { reply: "notFound" }]);
      await act(async () => {
        await client.refetchQueries({ queryKey: [...SUMMARY] });
      });
      const first = client.getQueryState([...SUMMARY])?.error;
      expect(first).toBeTruthy();
      markSummaryAnswerSettled(client, USER, CASE, first);
      expect(isSummaryAnswerSettled(client, USER, CASE, first)).toBe(true);
      startCaseParticipationPeriod(client, USER, CASE);
      expect(isSummaryAnswerSettled(client, USER, CASE, first)).toBe(true);
      await act(async () => {
        await client.refetchQueries({ queryKey: [...SUMMARY] });
      });
      const later = client.getQueryState([...SUMMARY])?.error;
      expect(later).not.toBe(first);
      expect(script.calls).toBe(2);
      expect(isSummaryAnswerSettled(client, USER, CASE, later)).toBe(false);
      // 何期間分を持つか（保持の方式）は合否にしない。区別するのは、同じ取得（処理済み）と、後の別の取得（未処理）だけ
      uninstall();
    });

    // R2 が参加者：いまのログインで参加と分かったので、その案件の暫定の喪失だけを取り下げる（回答50A）。
    // R2 も 5xx（対照）：確かめられず、期間の更新を待たせている B の参加者とも決められない。最後の知らせの種類（質問70）は固定せず、
    // 旧方式の複合の知らせを出さない・読み込み直し1回・下書きを残す・合図0を確かめる（R1 で先に印を立てても通る期待にしない）
    it.each([
      ["R2 が参加者", "participant"],
      ["対照：R2 も 5xx", "error500"],
    ] as const)(
      "#151 重大②（C の 5xx が先に合流し、R1 も 5xx。%s）: R1 の確かめられない答えで、競合の後の R2 より先に「残っている」を立てない",
      async (_label, r2) => {
        const { client, script, finish } = await untilDeferred([
          { reply: "outsider", held: true },
          { reply: "error500", held: true },
          { reply: "participant" },
          { reply: "error500", held: true },
          { reply: r2, held: true },
        ]);
        clock.now += 1_000;
        await denyContent(client);
        await waitFor(() => expect(script.calls).toBe(4));
        clock.now += 1_000;
        script.gates[3]?.resolve();
        await flushTicks();
        await flushTicks();
        script.gates[1]?.resolve();
        // R2 を始めた後・R2 の答えの前：R1 の確かめられない答えで「残っている」の印を立てず、取り下げも合図・消去もしない
        await waitFor(() => expect(script.calls).toBe(5));
        await flushTicks();
        expect(noteDraftsRemain).not.toHaveBeenCalled();
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        script.gates[4]?.resolve();
        await flushTicks();
        await flushTicks();
        expect(script.calls).toBe(5);
        const kind = await finish();
        if (r2 === "participant") {
          expect(kind).toBeNull();
          expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
          expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
          expect(noteDraftsRemain).not.toHaveBeenCalled();
          expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
          expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
        } else {
          expect(withdrawAccessLoss).not.toHaveBeenCalled();
          expectUndecidedAfterReload(kind);
        }
      },
    );

    // 取り下げるのは、その案件の暫定の喪失だけ。先に登録した別の案件の確定した喪失・本人の退出の知らせは残す（入口の分け方は ab13afc3 (1) の対照）。
    // 対照：B2 の世代も読めないときは、いまのログインの参加と言えないので取り下げない。最後の知らせの種類（質問70）は固定しない
    it.each([
      ["いまのログインの B2（同じ値）", "participant", false, "none", null],
      [
        "いまのログインの B2（別の値）",
        "participantOther",
        false,
        "none",
        null,
      ],
      [
        "いまのログインの B2（同じ値。別の案件の確定した喪失あり）",
        "participant",
        false,
        "otherCase",
        "lost",
      ],
      [
        "いまのログインの B2（同じ値。本人の退出あり）",
        "participant",
        false,
        "left",
        "left",
      ],
      ["対照：B2 の世代も読めない", "participant", true, "none", "undecided"],
    ] as const)(
      "#151 重大②（B の世代不明・R1 の非参加で決着した後、入口の終了の前に%s が参加者）: その案件の暫定の喪失だけを取り下げる",
      async (_label, b2, unreadableB2, extra, expected) => {
        const { client, script, finish } = await untilDeferred([
          { reply: "outsider", held: true },
          { reply: "outsider", held: true },
          { reply: "participant" },
          { reply: b2 },
        ]);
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
        script.gates[1]?.resolve();
        await flushTicks();
        await flushTicks();
        expect(script.calls).toBe(3);
        expect(withdrawAccessLoss).not.toHaveBeenCalled();
        expect(noteDraftsRemain).not.toHaveBeenCalled();
        clock.now += 1_000;
        const unread = unreadableB2 ? unreadableOnce() : null;
        await screenFetch(client);
        unread?.restore();
        // 世代を読めない対照では、実際に B2 の開始で読み取りの拒否が起きたこと
        expect(unread?.state.thrown ?? unreadableB2).toBe(unreadableB2);
        expect(script.calls).toBe(4);
        const kind = await finish();
        if (expected === "undecided") {
          expect(withdrawAccessLoss).not.toHaveBeenCalled();
          expectUndecidedAfterReload(kind);
          return;
        }
        expect(kind).toBe(expected);
        expect(withdrawAccessLoss).toHaveBeenCalledTimes(1);
        expect(withdrawAccessLoss).toHaveBeenCalledWith(USER, CASE);
        expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
        expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
        expect(noteDraftsRemain).not.toHaveBeenCalled();
      },
    );
  });
});
