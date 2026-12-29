// #551（151-b）別のタブの合図を受けたタブ（中継）の、確かめ直しの回数と、合図の取り違え（C-208）。
// 期待値は case-access-loss-relay.ts の説明と、設計（docs/design/access-loss.md の中継）から決める：
//   - 確かめの間に別のタブで同じ人がログインし直したら、前のログインの答えだけで入口を呼ばず、いまのログインで1回だけ確かめ直す。
//     前のログインの本人の操作の結果は待たない。もう一度ログインし直していても、確かめ直しは1回だけ（その答えで入口を呼ぶ）
//   - 確かめの間に届いて預かった合図は、終わった後に、最後に確かめたログインのままと分かるときだけ重ねない。世代を読めなければ確かめ直す（例外は標準の報告に渡す）
//   - 本人の操作の結果を待つ間に、ログインし直したか分からないまま届いた合図は、結果の後に1回確かめる
//   - 別の利用者の確かめが、預かった合図を引き受けない（その利用者に戻ったときに確かめる）
//   - 本人の操作の結果を待つ間に入口が動き出したら、操作が失敗しても入口を重ねて呼ばない
// 入口は vi.fn に差し替え、入口の状態も差し替える。合図のチャンネルはテスト専用の差し替え。回数は MSW の数と入口の呼び出しで見る。
// 止めた応答は、試験の終わりに必ず返す（afterEach）。データはすべて架空（testuser_551_・[UNIT_TEST]。ID は ULID の形）。
import { QueryClient } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caseSummary, outsiderSummary } from "../../test/case-handlers";
import {
  FakeBroadcastChannel,
  flushTasks,
  postFromOtherTab,
} from "../../test/fake-broadcast-channel";
import { server } from "../../test/server";

vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  getAccessLossReloadState: vi.fn(() => "idle"),
}));

const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";
const N = 551;
const USER_A = {
  id: "01JTESTMEMBER5510000000A01",
  displayName: "testuser_551_a",
  loginId: "testuser_551_a",
};
const USER_B = {
  id: "01JTESTMEMBER5510000000B01",
  displayName: "testuser_551_b",
  loginId: "testuser_551_b",
};
const LOGIN_1 = "11111111111111111111111111111111";
const LOGIN_2 = "22222222222222222222222222222222";
const LOGIN_3 = "33333333333333333333333333333333";

type Entry = typeof import("../access-loss/reload-after-access-loss");
type Relay = typeof import("./case-access-loss-relay");
type OwnArchive = typeof import("./case-own-archive");
type User = typeof USER_A;

let entry: Entry;
let relay: Relay;
let ownArchive: OwnArchive;
let client: QueryClient;
let uninstall: (() => void) | undefined;
let reportError: ReturnType<typeof vi.fn>;
const caseId = caseSummary(N).id;

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 止めた応答の後始末（途中で期待が外れても、試験の終わりに必ず返す） */
let openGates: (() => void)[] = [];

/** 概要の直接の取得。n 回目（1始まり）の答えと、止めるかを決める。決めていない回は非参加 */
function respondSummary(
  plan: Record<number, { answer?: "participant" | "outsider"; hold?: true }>,
) {
  const state = {
    calls: 0,
    gates: new Map<number, ReturnType<typeof deferred>>(),
  };
  for (const [call, step] of Object.entries(plan))
    if (step.hold === true) {
      const gate = deferred();
      state.gates.set(Number(call), gate);
      openGates.push(gate.release);
    }
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      const call = state.calls;
      await state.gates.get(call)?.promise;
      return HttpResponse.json(
        plan[call]?.answer === "participant"
          ? caseSummary(N)
          : outsiderSummary(N),
      );
    }),
  );
  return {
    calls: () => state.calls,
    release: (call: number) => state.gates.get(call)?.release(),
  };
}

function sessionOf(user: User) {
  return {
    user,
    mustChangePassword: false,
    reauthenticatedAt: null,
    permissions: [],
  };
}

/** そのタブのセッションの利用者（替えると、利用者の切り替え） */
function signIn(user: User) {
  client.setQueryData(["auth", "session"], sessionOf(user));
}

/** その利用者が、その案件の参加者の概要をキャッシュに持つ（合図を受けて確かめてよい） */
function primeParticipant(user: User) {
  client.setQueryData(["cases", "summary", user.id, caseId], caseSummary(N));
}

function setLogin(generation: string) {
  window.localStorage.setItem(GENERATION_KEY, generation);
}

function hintFor(user: User) {
  postFromOtherTab(CHANNEL, { v: 1, userId: user.id, caseId });
}

async function settle() {
  for (let i = 0; i < 4; i += 1) await flushTasks();
}

function entryCalls() {
  return vi.mocked(entry.requestAccessLossReload).mock.calls;
}

beforeEach(async () => {
  FakeBroadcastChannel.closeAll();
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  reportError = vi.fn();
  vi.stubGlobal("reportError", reportError);
  vi.resetModules();
  entry = await import("../access-loss/reload-after-access-loss");
  relay = await import("./case-access-loss-relay");
  ownArchive = await import("./case-own-archive");
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  vi.mocked(entry.requestAccessLossReload).mockClear();
  vi.mocked(entry.getAccessLossReloadState).mockClear();
  vi.mocked(entry.getAccessLossReloadState).mockReturnValue("idle");
  uninstall = relay.installCaseAccessLossRelay(client);
});
afterEach(async () => {
  for (const release of openGates) release();
  openGates = [];
  await settle();
  uninstall?.();
  uninstall = undefined;
  client.clear();
  FakeBroadcastChannel.closeAll();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("#551 確かめの間のログインのし直しと、確かめ直しの回数", () => {
  it("#551 C-208: 前のログインの本人の操作が結果待ちのまま、確かめの間にログインし直したら、いまのログインで確かめ直し、前の操作の結果を待たずに入口を1回呼ぶ", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const operation = ownArchive.beginOwnArchive(client, USER_A.id, caseId);
    const summary = respondSummary({ 1: { hold: true } });
    hintFor(USER_A);
    await settle();
    expect(summary.calls()).toBe(1);
    setLogin(LOGIN_2);
    summary.release(1);
    await settle();
    // 前の操作の結果はまだ出ていない
    expect(summary.calls()).toBe(2);
    expect(entryCalls()).toHaveLength(1);
    expect(entryCalls()[0]?.[1]).toStrictEqual({
      ownerId: USER_A.id,
      reason: "lost",
      caseId,
    });
    operation.succeeded();
    await settle();
    expect(summary.calls()).toBe(2);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#551 C-208: 確かめの間にログインし直しても、前のログインの答えが参加者なら、確かめ直さず、入口を呼ばない", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const summary = respondSummary({
      1: { answer: "participant", hold: true },
    });
    hintFor(USER_A);
    await settle();
    setLogin(LOGIN_2);
    summary.release(1);
    await settle();
    expect(summary.calls()).toBe(1);
    expect(entryCalls()).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#551 C-208: 確かめ直しの間にもう一度ログインし直しても、確かめ直しは1回だけで、その答えで入口を1回呼ぶ", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const summary = respondSummary({ 1: { hold: true }, 2: { hold: true } });
    hintFor(USER_A);
    await settle();
    setLogin(LOGIN_2);
    summary.release(1);
    await settle();
    expect(summary.calls()).toBe(2);
    setLogin(LOGIN_3);
    summary.release(2);
    await settle();
    expect(summary.calls()).toBe(2);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("#551 確かめの間に預かった合図", () => {
  /**
   * 最初の確かめ（LOGIN_1）の間に、LOGIN_2 で合図が届いて預かる。その後 LOGIN_3 にログインし直し、最初の答えの後の確かめ直しは LOGIN_3 で行う
   * （預かった合図の LOGIN_2 とは違うので、確かめ直しは引き受けない）。返り値は、最後の確かめ直しの応答を返す関数
   */
  async function holdHintThenRecheckOnThirdLogin() {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const summary = respondSummary({ 1: { hold: true }, 2: { hold: true } });
    hintFor(USER_A);
    await settle();
    setLogin(LOGIN_2);
    hintFor(USER_A);
    await settle();
    expect(summary.calls()).toBe(1);
    setLogin(LOGIN_3);
    summary.release(1);
    await settle();
    expect(summary.calls()).toBe(2);
    return summary;
  }

  it("#551 C-208: 終わった時に、最後に確かめたログインのままなら、預かった合図で重ねて確かめない", async () => {
    const summary = await holdHintThenRecheckOnThirdLogin();
    summary.release(2);
    await settle();
    expect(summary.calls()).toBe(2);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#551 C-208: 終わった時に世代の読み取りが想定外の例外になったら、標準の報告に1回渡し、預かった合図を1回確かめる", async () => {
    const summary = await holdHintThenRecheckOnThirdLogin();
    const unexpected = new TypeError("[UNIT_TEST]551世代の読み取りの想定外");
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
    summary.release(2);
    await settle();
    expect(thrown).toBe(true);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(unexpected);
    expect(summary.calls()).toBe(3);
    expect(entryCalls()).toHaveLength(2);
  });

  it("#551 C-208: 本人の操作の結果を待つ間に、世代を読めないまま届いた合図は、結果（成功）の後に1回確かめる。成功なので入口は呼ばない", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const operation = ownArchive.beginOwnArchive(client, USER_A.id, caseId);
    const summary = respondSummary({});
    hintFor(USER_A);
    await settle();
    expect(summary.calls()).toBe(1);
    const refuse = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new DOMException("[UNIT_TEST]551保存先の拒否", "SecurityError");
      });
    hintFor(USER_A);
    await settle();
    refuse.mockRestore();
    expect(summary.calls()).toBe(1);
    operation.succeeded();
    await settle();
    expect(summary.calls()).toBe(2);
    expect(entryCalls()).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#551 C-208: 利用者 A の合図を預かったまま利用者 B の確かめ直しが進んでも、B は A の合図を引き受けず、A に戻った後に A の合図を1回確かめる", async () => {
    setLogin(LOGIN_1);
    signIn(USER_B);
    primeParticipant(USER_A);
    primeParticipant(USER_B);
    const summary = respondSummary({ 1: { hold: true }, 2: { hold: true } });
    // B の確かめ（LOGIN_1）の間に、A に替わり、別のログインで A の合図が届く（預かる）
    hintFor(USER_B);
    await settle();
    setLogin(LOGIN_2);
    signIn(USER_A);
    hintFor(USER_A);
    await settle();
    expect(summary.calls()).toBe(1);
    // B に戻って B の最初の答え（非参加）が届く：B はいまのログインで確かめ直す
    signIn(USER_B);
    summary.release(1);
    await settle();
    expect(summary.calls()).toBe(2);
    // 確かめ直しの間に A に替わり、ログインし直す。B の答えは捨てる
    signIn(USER_A);
    setLogin(LOGIN_3);
    summary.release(2);
    await settle();
    // 預かった A の合図を、A のいまのログインで1回確かめる
    expect(summary.calls()).toBe(3);
    expect(entryCalls()).toHaveLength(1);
    expect(entryCalls()[0]?.[1]).toStrictEqual({
      ownerId: USER_A.id,
      reason: "lost",
      caseId,
    });
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("#551 本人の操作の結果を待つ間の入口", () => {
  it("#551 C-208: 結果を待つ間に入口が動き出したら、操作が失敗しても、入口を重ねて呼ばない", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const operation = ownArchive.beginOwnArchive(client, USER_A.id, caseId);
    const summary = respondSummary({});
    hintFor(USER_A);
    await settle();
    expect(summary.calls()).toBe(1);
    expect(entryCalls()).toHaveLength(0);
    vi.mocked(entry.getAccessLossReloadState).mockReturnValue("waiting");
    operation.failed();
    await settle();
    expect(entryCalls()).toHaveLength(0);
    expect(summary.calls()).toBe(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#551 対照: 入口が待機のままなら、操作が失敗した後に入口を1回呼ぶ", async () => {
    setLogin(LOGIN_1);
    signIn(USER_A);
    primeParticipant(USER_A);
    const operation = ownArchive.beginOwnArchive(client, USER_A.id, caseId);
    respondSummary({});
    hintFor(USER_A);
    await settle();
    expect(entryCalls()).toHaveLength(0);
    operation.failed();
    await settle();
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });
});
