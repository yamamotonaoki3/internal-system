// #341 AC-1〜AC-4・AC-7（計画 plan-341 の 6 と 13 の T-R1〜T-R7。利用者の決定 Q1〜Q5）：別のタブで確定した資格の喪失の合図を受けたタブ（中継）。
// 合図は「確かめのきっかけ」にだけ使う（Q1）。受けたタブは、知らせの利用者とセッションのキャッシュの利用者が同じで、その案件の参加者の概要を
// キャッシュに持つときだけ、概要をキャッシュの外で1回取り、非参加・404 なら、入口を { ownerId: 知らせの利用者, reason: "lost" } で呼ぶ（Q2・Q3）。
// 受けたタブは、画面を隠して読み込み直すだけ（Q4）：片付け・下書きの消去・合図の送り返しをせず、概要のキャッシュに確かめの答えを書かない。
// 参加者のまま・5xx・403・通信の失敗なら、何もしない。想定外の例外（応答の検証の失敗など）は reportError に渡す（Q5）。
// 画面を描かずに確かめる（その案件の画面を表示していないタブ。Q3）。表示中の画面との組み合わせは pages/CaseAccessLossCrossTab.test.tsx。
// 入口は test/setup.ts の vi.fn（このファイルでは、入口の状態 getAccessLossReloadState も差し替える）。チャンネルはテスト専用の差し替え。
// 否定の確かめ（通信しない・呼ばない）は、MSW の数と、タスクを何周か進めた後の状態で見る。データはすべて架空（testuser_341_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：features/cases/case-access-loss-relay.ts の installCaseAccessLossRelay(queryClient): () => void（解除の関数を返す）。
//   入口の状態は features/access-loss の getAccessLossReloadState() で読む。概要は fetchCaseSummary（GET /api/cases/:caseId）を直接呼ぶ。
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
import { TEST_USER } from "../../test/auth-handlers";
import { caseSummary, outsiderSummary } from "../../test/case-handlers";
import {
  FakeBroadcastChannel,
  flushTasks,
  postFromOtherTab,
} from "../../test/fake-broadcast-channel";
import { apiErrorResponse } from "../../test/message-handlers";
import { server } from "../../test/server";

vi.mock("../access-loss/reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  getAccessLossReloadState: vi.fn(() => "idle"),
}));

const CHANNEL = "internal-system:access-loss:v1";
const N = 341;
const USER_A = TEST_USER.id;
const USER_B = {
  id: "01JTESTUSER341B0000000000B1",
  displayName: "testuser_341_b",
  loginId: "testuser_341_b",
};
const OTHER_CASE = "01JTESTCASE341000000000OTH1";

type Entry = typeof import("../access-loss/reload-after-access-loss");
type Relay = typeof import("./case-access-loss-relay");

let entry: Entry;
let relay: Relay;
let client: QueryClient;
let uninstall: (() => void) | undefined;
let reportError: ReturnType<typeof vi.fn>;
let caseId: string;

const summaryKey = (userId: string) => ["cases", "summary", userId, caseId];
const detailKey = (userId: string) => ["cases", "detail", userId, caseId];
const todosKey = (userId: string) => ["cases", "todos", userId, caseId];
const draftKey = (userId: string, scope: string) =>
  `internal-system:draft:v1:${userId}:${scope}`;

function sessionOf(user: { id: string; displayName: string; loginId: string }) {
  return {
    user,
    mustChangePassword: false,
    reauthenticatedAt: null,
    permissions: [],
  };
}

type Answer =
  | { kind: "participant" }
  | { kind: "outsider" }
  | { kind: "status"; status: number }
  | { kind: "network" }
  | { kind: "malformed" };

type SummaryServer = {
  calls: number;
  answer: Answer;
  gate: Promise<void> | null;
};

function respondSummary(answer: Answer): SummaryServer {
  const state: SummaryServer = { calls: 0, answer, gate: null };
  server.use(
    http.get("/api/cases/:caseId", async () => {
      state.calls += 1;
      if (state.gate !== null) await state.gate;
      const current = state.answer;
      switch (current.kind) {
        case "participant":
          return HttpResponse.json(caseSummary(N));
        case "outsider":
          return HttpResponse.json(outsiderSummary(N));
        case "network":
          return HttpResponse.error();
        case "malformed":
          return HttpResponse.json({ id: 341, isParticipant: "no" });
        case "status":
          return apiErrorResponse(
            current.status,
            current.status === 404
              ? "NOT_FOUND"
              : current.status === 403
                ? "FORBIDDEN"
                : "INTERNAL_ERROR",
            "[UNIT_TEST]341失敗",
          );
      }
    }),
  );
  return state;
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 受けたタブの状態：利用者 A のセッション、その案件の参加者の概要・詳細・TODO のキャッシュ、その部屋の下書き */
function primeParticipantTab() {
  client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
  client.setQueryData(summaryKey(USER_A), caseSummary(N));
  client.setQueryData(detailKey(USER_A), {
    sentinel: "[UNIT_TEST]341詳細",
  });
  client.setQueryData(todosKey(USER_A), { sentinel: "[UNIT_TEST]341TODO" });
}

const ROOM_DRAFT = () => draftKey(USER_A, `room:${caseSummary(N).channelId}`);
const THREAD_DRAFT = () =>
  draftKey(
    USER_A,
    `thread:${caseSummary(N).channelId}:01JTESTMSG34100000000000T1`,
  );

function writeDrafts() {
  for (const key of [ROOM_DRAFT(), THREAD_DRAFT()])
    window.localStorage.setItem(
      key,
      JSON.stringify({
        body: "[UNIT_TEST]341書きかけ",
        updatedAt: Date.now(),
      }),
    );
}

function hint(overrides: Record<string, unknown> = {}) {
  return { v: 1, userId: USER_A, caseId, ...overrides };
}

function entryCalls() {
  return vi.mocked(entry.requestAccessLossReload).mock.calls;
}

/** 中継（アプリのモジュール）が送った合図。受けたタブは送り返さない */
function relaySent() {
  return FakeBroadcastChannel.sent(CHANNEL);
}

beforeEach(async () => {
  FakeBroadcastChannel.closeAll();
  vi.stubGlobal("BroadcastChannel", FakeBroadcastChannel);
  reportError = vi.fn();
  vi.stubGlobal("reportError", reportError);
  vi.resetModules();
  entry = await import("../access-loss/reload-after-access-loss");
  relay = await import("./case-access-loss-relay");
  caseId = caseSummary(N).id;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  // vi.mock の差し替えの vi.fn は、vi.resetModules の後も同じものが使われる。前のテストの呼び出しの記録を持ち越さない
  vi.mocked(entry.requestAccessLossReload).mockClear();
  vi.mocked(entry.getAccessLossReloadState).mockClear();
  vi.mocked(entry.getAccessLossReloadState).mockReturnValue("idle");
  uninstall = relay.installCaseAccessLossRelay(client);
});
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  client.clear();
  FakeBroadcastChannel.closeAll();
  vi.unstubAllGlobals();
});

describe("#341 AC-1 T-R4 非参加・404：入口だけを呼ぶ（Q2・Q3・Q4）", () => {
  it.each([
    ["成功して非参加", { kind: "outsider" } as Answer],
    ["404", { kind: "status", status: 404 } as Answer],
  ])(
    "#341 AC-1・AC-2 T-R4: 確かめが%s：概要の GET は1回、入口は { ownerId: 知らせの利用者, reason: lost } で1回。概要のキャッシュは参加者のまま、中身のキャッシュ・部屋とスレッドの返信の下書きは消さず、合図を送り返さない",
    async (_name, answer) => {
      const summary = respondSummary(answer);
      primeParticipantTab();
      writeDrafts();
      const before = client.getQueryState(summaryKey(USER_A));
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
      expect(summary.calls).toBe(1);
      expect(entryCalls()[0]?.[0]).toBe(client);
      expect(entryCalls()[0]?.[1]).toStrictEqual({
        ownerId: USER_A,
        reason: "lost",
        caseId: caseId,
      });
      await flushTasks();
      expect(entryCalls()).toHaveLength(1);
      // 概要のキャッシュに確かめの答えを書かない（表示中の画面の (b) を動かさない。計画 6 の 5）
      expect(
        client.getQueryData<{ isParticipant: boolean }>(summaryKey(USER_A))
          ?.isParticipant,
      ).toBe(true);
      expect(client.getQueryState(summaryKey(USER_A))?.dataUpdatedAt).toBe(
        before?.dataUpdatedAt,
      );
      expect(client.getQueryState(summaryKey(USER_A))?.status).toBe("success");
      // 片付けない（読み込み直しで文書ごと消える）
      expect(client.getQueryData(detailKey(USER_A))).toBeDefined();
      expect(client.getQueryData(todosKey(USER_A))).toBeDefined();
      // 下書きを消さない（答えを返した利用者を証明できないため。Q4）
      expect(window.localStorage.getItem(ROOM_DRAFT())).not.toBeNull();
      expect(window.localStorage.getItem(THREAD_DRAFT())).not.toBeNull();
      // 送り返さない
      expect(relaySent()).toEqual([]);
      expect(reportError).not.toHaveBeenCalled();
    },
  );

  it("#341 AC-1 T-R4: 確かめの間は概要のキャッシュを取り直し中にしない（キャッシュの外で取る）", async () => {
    const summary = respondSummary({ kind: "outsider" });
    const gate = deferred();
    summary.gate = gate.promise;
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    expect(client.getQueryState(summaryKey(USER_A))?.fetchStatus).toBe("idle");
    summary.gate = null;
    gate.release();
    await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
  });
});

describe("#341 AC-2 T-R1 利用者が違う・分からない：通信しない", () => {
  it("#341 AC-2 T-R1: 知らせの利用者が、セッションのキャッシュの利用者と違う：GET は0回、入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint({ userId: USER_B.id }));
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#341 AC-2 T-R1: セッションのキャッシュが無い（ログアウトの後・401 の後）：GET は0回、入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    primeParticipantTab();
    client.removeQueries({ queryKey: ["auth", "session"] });
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#341 AC-2 T-R1: B のセッションのタブに、B の概要のキャッシュが参加者であっても、A の知らせでは GET は0回", async () => {
    const summary = respondSummary({ kind: "outsider" });
    client.setQueryData(["auth", "session"], sessionOf(USER_B));
    client.setQueryData(summaryKey(USER_B.id), caseSummary(N));
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("#341 AC-4 T-R2 参加者の概要を持たない：通信しない", () => {
  it("#341 AC-4 T-R2: その案件の概要のキャッシュが無い（部屋・スレッドの実績もない）：GET は0回、入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#341 AC-4 T-R2: その案件の概要のキャッシュが非参加（部屋・スレッドの実績もない）：GET は0回、入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
    client.setQueryData(summaryKey(USER_A), outsiderSummary(N));
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#341 AC-4 T-R2: 別の案件の参加者の概要だけを持つ：知らせの案件では GET は0回", async () => {
    const summary = respondSummary({ kind: "outsider" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint({ caseId: OTHER_CASE }));
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#341 AC-6 T-B2: 版の違う合図・形の違う合図は、捨てる（GET は0回）", async () => {
    const summary = respondSummary({ kind: "outsider" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint({ v: 2 }));
    postFromOtherTab(CHANNEL, { v: 1, userId: USER_A });
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    // 静かに捨てる（例外にせず、reportError にも渡さない。計画 6 の 2・3）
    expect(reportError).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("#341 AC-3 T-R3 確かめが参加者のまま・失敗：何もしない", () => {
  it.each([
    ["参加者のまま", { kind: "participant" } as Answer],
    ["500", { kind: "status", status: 500 } as Answer],
    ["503", { kind: "status", status: 503 } as Answer],
    ["403", { kind: "status", status: 403 } as Answer],
    ["通信の失敗", { kind: "network" } as Answer],
  ])(
    "#341 AC-3 T-R3: 確かめが%s：入口なし、概要のキャッシュは前のまま（書かれていない）、中身のキャッシュと下書きが残る、reportError なし",
    async (_name, answer) => {
      const summary = respondSummary(answer);
      primeParticipantTab();
      writeDrafts();
      const before = client.getQueryState(summaryKey(USER_A));
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(summary.calls).toBe(1));
      await flushTasks(10);
      expect(entryCalls()).toHaveLength(0);
      expect(client.getQueryState(summaryKey(USER_A))?.dataUpdatedAt).toBe(
        before?.dataUpdatedAt,
      );
      expect(client.getQueryState(summaryKey(USER_A))?.error ?? null).toBe(
        null,
      );
      expect(client.getQueryData(detailKey(USER_A))).toBeDefined();
      expect(client.getQueryData(todosKey(USER_A))).toBeDefined();
      expect(window.localStorage.getItem(ROOM_DRAFT())).not.toBeNull();
      expect(window.localStorage.getItem(THREAD_DRAFT())).not.toBeNull();
      expect(relaySent()).toEqual([]);
      expect(reportError).not.toHaveBeenCalled();
    },
  );
});

describe("#341 AC-2 T-R5 確かめの途中の切り替え・入口の状態の変化", () => {
  it("#341 AC-2 T-R5: 確かめの途中に B へ切り替わる → 非参加が届く：入口なし（比べ直しで捨てる）", async () => {
    const summary = respondSummary({ kind: "outsider" });
    const gate = deferred();
    summary.gate = gate.promise;
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    client.setQueryData(["auth", "session"], sessionOf(USER_B));
    summary.gate = null;
    gate.release();
    await flushTasks(10);
    expect(entryCalls()).toHaveLength(0);
  });

  it("#341 AC-2 T-R5: 確かめの途中にセッションが消える（ログアウト）→ 非参加が届く：入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    const gate = deferred();
    summary.gate = gate.promise;
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    client.removeQueries({ queryKey: ["auth", "session"] });
    summary.gate = null;
    gate.release();
    await flushTasks(10);
    expect(entryCalls()).toHaveLength(0);
  });

  it("#341 AC-7 T-R5: 確かめの途中に入口が idle でなくなる（自分の検出で待機に入った）→ 非参加が届く：入口を重ねて呼ばない", async () => {
    const summary = respondSummary({ kind: "outsider" });
    const gate = deferred();
    summary.gate = gate.promise;
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    vi.mocked(entry.getAccessLossReloadState).mockReturnValue("waiting");
    summary.gate = null;
    gate.release();
    await flushTasks(10);
    expect(entryCalls()).toHaveLength(0);
  });
});

describe("#341 AC-7 T-R6 重ね", () => {
  it("#341 AC-7 T-R6: 同じ知らせが続けて2回（1回目の確かめの途中）：GET は1回、入口は1回", async () => {
    const summary = respondSummary({ kind: "outsider" });
    const gate = deferred();
    summary.gate = gate.promise;
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(1);
    summary.gate = null;
    gate.release();
    await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
    await flushTasks();
    expect(summary.calls).toBe(1);
    expect(entryCalls()).toHaveLength(1);
  });

  it.each(["waiting", "reloading"] as const)(
    "#341 AC-7 T-R6: 入口が %s のときの知らせ：GET は0回、入口なし",
    async (state) => {
      const summary = respondSummary({ kind: "outsider" });
      primeParticipantTab();
      vi.mocked(entry.getAccessLossReloadState).mockReturnValue(state);
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(0);
      expect(entryCalls()).toHaveLength(0);
    },
  );

  // 計画レビュー3回目の軽微：最初の確かめで非参加・404 なら GET は1回。失敗の後に、次の合図が届けば、もう一度取りうる。読み込み直し（入口）は1回
  it("#341 AC-7 T-R6: 最初の確かめが 500 で終わった後に、次の合図が届く：もう一度確かめ（GET 2回）、非参加なら入口は1回", async () => {
    const summary = respondSummary({ kind: "status", status: 500 });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(summary.calls).toBe(1));
    await flushTasks(10);
    expect(entryCalls()).toHaveLength(0);
    summary.answer = { kind: "outsider" };
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
    expect(summary.calls).toBe(2);
    expect(entryCalls()[0]?.[1]).toStrictEqual({
      ownerId: USER_A,
      reason: "lost",
      caseId: caseId,
    });
  });

  it("#341 AC-7 T-R6: 解除した後は、知らせを受けても GET は0回", async () => {
    const summary = respondSummary({ kind: "outsider" });
    primeParticipantTab();
    uninstall?.();
    uninstall = undefined;
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
  });
});

describe("#341 Q5 T-R7 想定外の例外", () => {
  it("#341 Q5 T-R7: 概要の応答が検証に通らない：入口なし、reportError に1回渡す（未処理の Promise にしない）", async () => {
    const summary = respondSummary({ kind: "malformed" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
    expect(summary.calls).toBe(1);
    expect(reportError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
    await flushTasks();
    expect(entryCalls()).toHaveLength(0);
    expect(client.getQueryData(detailKey(USER_A))).toBeDefined();
  });

  it("#341 Q5 T-R7: 確かめが想定外の例外で終わった後も、次の知らせで確かめ直せる（確かめ中の印が残らない）", async () => {
    const summary = respondSummary({ kind: "malformed" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
    summary.answer = { kind: "outsider" };
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
    expect(summary.calls).toBe(2);
  });
});

describe("#298 AC-7（#376） 合図を受けたタブの確かめが 409 SESSION_USER_MISMATCH", () => {
  it("#298 AC-7: 概要の直接の取得が 409 SESSION_USER_MISMATCH（画面の利用者と通信の利用者の食い違い）：入口を呼ばず、概要のキャッシュ・中身・下書きは残り、合図を送り返さない", async () => {
    let calls = 0;
    server.use(
      http.get("/api/cases/:caseId", () => {
        calls += 1;
        return HttpResponse.json(
          { code: "SESSION_USER_MISMATCH", message: "[UNIT_TEST]298食い違い" },
          { status: 409 },
        );
      }),
    );
    primeParticipantTab();
    writeDrafts();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(calls).toBe(1));
    await flushTasks(10);
    expect(entryCalls()).toHaveLength(0);
    expect(client.getQueryData(summaryKey(USER_A))).toEqual(caseSummary(N));
    expect(client.getQueryData(detailKey(USER_A))).toBeDefined();
    expect(client.getQueryData(todosKey(USER_A))).toBeDefined();
    expect(window.localStorage.getItem(ROOM_DRAFT())).not.toBeNull();
    expect(window.localStorage.getItem(THREAD_DRAFT())).not.toBeNull();
    expect(relaySent()).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });
});

// ---- #339（計画 plan-339 の 3 節「別タブの合図後の確認」・5 節「決定2・3の4分岐」の中継の2件と、切り替え後の実績）----
// 決定3（C-208(3)(10) の置き換え。受け入れ条件への追記）：合図を受けて確かめるタブを、参加者の概要を持つタブに加え、
// 同じ案件の部屋・スレッドの取得の実績を持つタブまで広げる。受けたタブは入口だけを呼び、片付け・下書きの消去・合図の送り返しはしない（変えない）。
// 実績は、正常に取得した返信のデータ（caseId つき）・スレッド一覧の行（caseId つき）。案件一覧の行・案件の詳細だけでは、実績にしない（計画 2 節）。
// 実績は実際の取得（fetchQuery）で作る（手での書き込みは実績にしない）。キャッシュの削除・利用者の切り替えの後は、実績として使わない。
const ROOM_339 = caseSummary(N).channelId ?? "";
const PARENT_339 = "01JTESTMSG3390000000000RL1";

function parent339(id: string, roomId: string) {
  return {
    id,
    roomId,
    author: {
      id: "01JTESTUSER339000000000RL9",
      displayName: "testuser_339_author",
      isActive: true,
    },
    body: "[UNIT_TEST]339親",
    createdAt: "2026-11-25T00:00:00.000Z",
    editedAt: null,
    deleted: false,
    parentMessageId: null,
    replyCount: 0,
    mentions: [],
    reactions: [],
    attachments: [],
  };
}

function repliesData339(
  caseIdValue: string | null,
  parentId = PARENT_339,
  roomId = ROOM_339,
) {
  return {
    parent: parent339(parentId, roomId),
    replies: [],
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
    caseRoom: caseIdValue !== null,
    caseId: caseIdValue,
  };
}

/** このタブで、その案件のスレッドの返信を正常に取得した（概要は持たない） */
async function fetchedCaseReplies() {
  await client.fetchQuery({
    queryKey: ["messages", "thread", PARENT_339],
    queryFn: () => Promise.resolve(repliesData339(caseId)),
  });
}

/** このタブで、スレッド一覧（S-35）を正常に取得した。その案件の行がある */
async function fetchedCaseThreadRow() {
  await client.fetchInfiniteQuery({
    queryKey: ["threads", "list"],
    queryFn: () =>
      Promise.resolve({
        items: [
          {
            parent: parent339(PARENT_339, ROOM_339),
            room: { kind: "channel", id: ROOM_339, name: "[UNIT_TEST]339部屋" },
            lastReplyAt: "2026-11-25T00:00:00.000Z",
            unreadCount: 0,
            caseId,
          },
        ],
        nextCursor: null,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: () => undefined,
  });
}

describe("#339 AC-1 決定3：概要がなく、部屋・スレッドの取得の実績があるタブ", () => {
  it.each([
    ["返信を取得した", "成功して非参加", "replies", { kind: "outsider" }],
    ["返信を取得した", "404", "replies", { kind: "status", status: 404 }],
    [
      "スレッド一覧の行を取得した",
      "成功して非参加",
      "list",
      { kind: "outsider" },
    ],
    [
      "スレッド一覧の行を取得した",
      "404",
      "list",
      { kind: "status", status: 404 },
    ],
  ] as const)(
    "#339 AC-1: 概要がなくスレッドの取得実績があるタブは、合図から確認して入口だけを呼ぶ（%s・確かめが%s）：GET 1回、入口1回。片付け・下書き消去・送り返しは0",
    async (_evidenceName, _answerName, evidence, answer) => {
      const summary = respondSummary(answer as Answer);
      client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
      if (evidence === "replies") await fetchedCaseReplies();
      else await fetchedCaseThreadRow();
      writeDrafts();
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
      await flushTasks();
      expect(summary.calls).toBe(1);
      expect(entryCalls()).toHaveLength(1);
      expect(entryCalls()[0]?.[0]).toBe(client);
      expect(entryCalls()[0]?.[1]).toStrictEqual({
        ownerId: USER_A,
        reason: "lost",
        caseId: caseId,
      });
      // 片付けない（キャッシュは残る。概要のキャッシュは作らない）
      if (evidence === "replies")
        expect(
          client.getQueryData(["messages", "thread", PARENT_339]),
        ).toBeDefined();
      else expect(client.getQueryData(["threads", "list"])).toBeDefined();
      expect(client.getQueryData(summaryKey(USER_A))).toBeUndefined();
      // 下書きを消さない・送り返さない
      expect(window.localStorage.getItem(ROOM_DRAFT())).not.toBeNull();
      expect(window.localStorage.getItem(THREAD_DRAFT())).not.toBeNull();
      expect(relaySent()).toEqual([]);
      expect(reportError).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["参加者のまま", { kind: "participant" }],
    ["500", { kind: "status", status: 500 }],
    ["通信の失敗", { kind: "network" }],
  ] as const)(
    "#339 AC-1: 概要がなくスレッドの取得実績があるタブは、合図から確認して入口だけを呼ぶ：確かめが%sなら、入口を呼ばない",
    async (_name, answer) => {
      const summary = respondSummary(answer as Answer);
      client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
      await fetchedCaseReplies();
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(summary.calls).toBe(1));
      // 1回目の確かめが終わったこと（同じ案件の確かめ中の印が外れたこと）を、次の合図で2回目の GET が出ることで待つ
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(summary.calls).toBe(2));
      expect(entryCalls()).toHaveLength(0);
      expect(reportError).not.toHaveBeenCalled();
    },
  );

  it("#339 AC-1: 概要も部屋・スレッドの取得実績もないタブは、合図を受けても通信しない：案件一覧の行・案件の詳細・ほかの案件の返信・通常の部屋の返信・取得が初回から失敗した返信だけを持つ：GET 0回、入口なし", async () => {
    const summary = respondSummary({ kind: "outsider" });
    client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
    // 案件一覧の行（実績にしない）
    await client.fetchInfiniteQuery({
      queryKey: ["cases", "list", USER_A, "all", "active"],
      queryFn: () =>
        Promise.resolve({ items: [outsiderSummary(N)], nextCursor: null }),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: () => undefined,
    });
    // 案件の詳細（実績にしない）
    await client.fetchQuery({
      queryKey: detailKey(USER_A),
      queryFn: () => Promise.resolve({ sentinel: "[UNIT_TEST]339詳細" }),
    });
    // ほかの案件の返信・通常の部屋の返信
    await client.fetchQuery({
      queryKey: ["messages", "thread", "01JTESTMSG3390000000000RL2"],
      queryFn: () =>
        Promise.resolve(
          repliesData339(
            OTHER_CASE,
            "01JTESTMSG3390000000000RL2",
            "01JTESTROOM339000000000RL2",
          ),
        ),
    });
    await client.fetchQuery({
      queryKey: ["messages", "thread", "01JTESTMSG3390000000000RL3"],
      queryFn: () =>
        Promise.resolve(
          repliesData339(
            null,
            "01JTESTMSG3390000000000RL3",
            "01JTESTROOM339000000000RL3",
          ),
        ),
    });
    // その案件の部屋の返信の取得が、初回から失敗した（成功のデータが無い）
    await client
      .fetchQuery({
        queryKey: ["messages", "thread", PARENT_339],
        queryFn: () =>
          Promise.reject({
            status: 404,
            code: "NOT_FOUND",
            message: "[UNIT_TEST]339",
          }),
      })
      .catch(() => undefined);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks(10);
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
    expect(relaySent()).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("#339 AC-1 利用者の切り替えの後の合図は、前の利用者の実績を使わない", () => {
  it("#339 AC-1: 切り替え後の合図は前の利用者の実績を使わない：A でスレッドを取得 → 利用者の切り替えの見張りが B への切り替えでキャッシュを捨てる → B の合図：GET 0回、入口なし", async () => {
    const { installUserSwitchGuard } = await import("../auth");
    const stopGuard = installUserSwitchGuard(client);
    try {
      const summary = respondSummary({ kind: "outsider" });
      client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
      await fetchedCaseReplies();
      await fetchedCaseThreadRow();
      client.setQueryData(["auth", "session"], sessionOf(USER_B));
      postFromOtherTab(CHANNEL, hint({ userId: USER_B.id }));
      await flushTasks(10);
      expect(summary.calls).toBe(0);
      expect(entryCalls()).toHaveLength(0);
    } finally {
      stopGuard();
    }
  });

  it("#339 AC-1: 切り替え後の合図は前の利用者の実績を使わない：A の返信の取得の途中に B へ切り替わり、遅れて A の応答が届いても、B の合図では GET 0回", async () => {
    const { installUserSwitchGuard } = await import("../auth");
    const stopGuard = installUserSwitchGuard(client);
    try {
      const summary = respondSummary({ kind: "outsider" });
      client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
      const gate = deferred();
      const late = client
        .fetchQuery({
          queryKey: ["messages", "thread", PARENT_339],
          queryFn: async () => {
            await gate.promise;
            return repliesData339(caseId);
          },
        })
        .catch((error: unknown) => error);
      await flushTasks();
      client.setQueryData(["auth", "session"], sessionOf(USER_B));
      gate.release();
      await late;
      postFromOtherTab(CHANNEL, hint({ userId: USER_B.id }));
      await flushTasks(10);
      expect(summary.calls).toBe(0);
      expect(entryCalls()).toHaveLength(0);
    } finally {
      stopGuard();
    }
  });
});

describe("#339 AC-1 チャンネルの詳細で分かる対応（コードレビュー1回目の指摘4。計画 2 節）", () => {
  function channelDetail339(caseIdValue: string | null) {
    return {
      id: ROOM_339,
      roomId: ROOM_339,
      name: "[UNIT_TEST]339チャンネル",
      description: "",
      visibility: "private",
      departmentId: null,
      joined: true,
      isCaseChannel: caseIdValue !== null,
      moderation: null,
      caseId: caseIdValue,
      canPost: true,
      readOnly: false,
      archived: false,
      version: 1,
      manage: {
        canRename: false,
        canEditDescription: false,
        canArchive: false,
      },
    };
  }

  it.each([
    ["成功して非参加", { kind: "outsider" }],
    ["404", { kind: "status", status: 404 }],
  ] as const)(
    "#339 AC-1: チャンネルの詳細（caseId つき）と、正常に取得した空の部屋のメッセージだけがあるタブは、合図から確かめて入口だけを呼ぶ（確かめが%s）",
    async (_name, answer) => {
      const summary = respondSummary(answer as Answer);
      client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
      await client.fetchQuery({
        queryKey: ["channels", "detail", ROOM_339],
        queryFn: () => Promise.resolve(channelDetail339(caseId)),
      });
      await client.fetchQuery({
        queryKey: ["messages", "room", ROOM_339],
        queryFn: () => Promise.resolve([]),
      });
      writeDrafts();
      postFromOtherTab(CHANNEL, hint());
      await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
      expect(summary.calls).toBe(1);
      expect(entryCalls()[0]?.[1]).toStrictEqual({
        ownerId: USER_A,
        reason: "lost",
        caseId: caseId,
      });
      expect(client.getQueryData(["messages", "room", ROOM_339])).toEqual([]);
      expect(window.localStorage.getItem(ROOM_DRAFT())).not.toBeNull();
      expect(relaySent()).toEqual([]);
    },
  );

  it("#339 AC-1: チャンネルの詳細だけ（部屋のメッセージの取得が無い）のタブは、合図を受けても通信しない", async () => {
    const summary = respondSummary({ kind: "outsider" });
    client.setQueryData(["auth", "session"], sessionOf(TEST_USER));
    await client.fetchQuery({
      queryKey: ["channels", "detail", ROOM_339],
      queryFn: () => Promise.resolve(channelDetail339(caseId)),
    });
    postFromOtherTab(CHANNEL, hint());
    await flushTasks(10);
    expect(summary.calls).toBe(0);
    expect(entryCalls()).toHaveLength(0);
  });
});

// #391 AC-5（計画 plan391b の 5-2 節「中継にも復元の状態による抑止はない」、8-1 の「直接確認」）：復元の覆いの間（守りの prepared）でも、
// 中継の概要の直接の取得は、読み取りの失敗の方針に待たされず、すぐに答える（通信の失敗なら「分からない」で終わり、次の合図を受けられる）。
// 中継の直接の取得は、専用の取得（fetchCaseSummaryForVerification。readFailureMode: "immediate"）で送る。404 とその他の失敗の判定は変えない。
// このファイルは各テストで vi.resetModules するので、守り・方針・api-client は、同じ新しい文書のものを、テストの中で読み込む。
// 後始末は、方針を先に、守りを後に解除する（計画 8-5）。
describe("#391 AC-5 計画 8-1 直接確認：覆いの間も、中継の概要の直接の取得は待たずに答える", () => {
  it("#391 AC-5: 覆いの間に、1回目の合図の確かめが通信の失敗でも、待たずに終わり、2回目の合図の確かめ（非参加）で入口を1回呼ぶ", async () => {
    const accessLoss = await import("../access-loss");
    const api = await import("../../services/api-client");
    const coverClient = new QueryClient();
    coverClient.setQueryData(["auth", "session"], sessionOf(USER_B));
    const stopGuard = accessLoss.installPageRestoreGuard({
      queryClient: coverClient,
      verifySession: () => Promise.resolve("unknown"),
      onOtherUser: () => undefined,
      listTargets: () => [{ caseId: OTHER_CASE, roomId: null }],
      contextOf: (userId, target) => ({
        userId,
        caseId: target.caseId,
        roomId: target.roomId,
        generation: 0,
        period: 0,
        login: null,
        since: 0,
      }),
      verifyCase: () =>
        Promise.resolve({ verdict: "unverified", failureStatus: 0 }),
      settleCase: () => "unverified",
    });
    let stopPolicy: () => void = () => undefined;
    onTestFinished(() => {
      stopPolicy();
      stopGuard();
      coverClient.clear();
    });
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    const guard = await import("../access-loss/page-restore-guard");
    expect(guard.getPageRestoreState()).toBe("prepared");
    stopPolicy = accessLoss.installPageRestoreReadPolicy({
      isImmediateRequest: () => false,
    });
    let answered = 0;
    const onEnd = ({ request }: { request: Request }) => {
      if (new URL(request.url).pathname === `/api/cases/${caseId}`)
        answered += 1;
    };
    server.events.on("request:end", onEnd);
    onTestFinished(() => {
      server.events.removeListener("request:end", onEnd);
    });
    server.use(
      http.get("/api/test-391/relay-later", () => HttpResponse.json({})),
    );
    const summary = respondSummary({ kind: "network" });
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(answered).toBe(1));
    // 1回目の確かめの続き（判定・印を外す）が終わるのを、後からの1往復で待つ
    await api.apiClient.get("/test-391/relay-later");
    expect(entryCalls()).toHaveLength(0);
    summary.answer = { kind: "outsider" };
    postFromOtherTab(CHANNEL, hint());
    await vi.waitFor(() => expect(entryCalls()).toHaveLength(1));
    expect(summary.calls).toBe(2);
    expect(entryCalls()[0]?.[1]).toStrictEqual({
      ownerId: USER_A,
      reason: "lost",
      caseId: caseId,
    });
  });
});

// #151 再レビュー（969cf32a）中継：本人のアーカイブの結果を待つのは、確かめを始めた時点のログインで送った操作だけ。
// 前のログインで送った操作が結果待ちのまま、別のタブで同じ人がログインし直した後に届いた合図の確かめが 404 なら、前の操作は待たない
describe("#151 再レビュー 中継：確かめを始めた時点のログインの本人の操作だけを待つ", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  it.each([
    ["ログインし直した後（前の操作は待たない）", true, 1],
    ["同じログインのまま（対照：結果を待つ）", false, 0],
  ] as const)(
    "#151 中継: 前のログインの本人の操作が結果待ちで、%s、合図の確かめが 404",
    async (_name, relogin, callsBeforeResult) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      respondSummary({ kind: "status", status: 404 });
      primeParticipantTab();
      const ownArchive = await import("./case-own-archive");
      const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
      if (relogin)
        window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(entryCalls()).toHaveLength(callsBeforeResult);
      operation.failed();
      await flushTasks();
      expect(entryCalls()).toHaveLength(1);
      expect(entryCalls()[0]?.[1]).toStrictEqual({
        ownerId: USER_A,
        reason: "lost",
        caseId,
      });
      expect(reportError).not.toHaveBeenCalled();
    },
  );
});

// #151 再レビュー（ab13afc3）：中継の確かめの印は、世代の取得の想定外の例外でも必ず外し（次の合図で確かめ直せる）、例外は標準の報告に渡す。
// 確かめを始めた後に別のタブで同じ人がログインし直したら、前のログインで得た答えだけで喪失の知らせを出さず、いまのログインで確かめ直す
describe("#151 再レビュー（ab13afc3）中継：世代の例外と、確かめの途中のログインのし直し", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  it("#151 中継: 世代の取得が想定外の例外を1回投げても、標準の報告に1回渡し、同じ案件の次の合図で確かめ直す", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = respondSummary({ kind: "status", status: 404 });
    primeParticipantTab();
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
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    await flushTasks();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(unexpected);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    await flushTasks();
    expect(summary.calls).toBe(1);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["いまのログインでは参加者", "participant", 0],
    ["いまのログインでも 404（対照）", "notFound", 1],
  ] as const)(
    "#151 中継: 確かめの途中で別のタブがログインし直し、前のログインの 404 が届いたら、いまのログインで確かめ直す（%s）",
    async (_name, second, expectedCalls) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const gate = deferred();
      const summary = { calls: 0 };
      server.use(
        http.get("/api/cases/:caseId", async () => {
          summary.calls += 1;
          if (summary.calls === 1) await gate.promise;
          return summary.calls > 1 && second === "participant"
            ? HttpResponse.json(caseSummary(N))
            : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        }),
      );
      primeParticipantTab();
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(1);
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      gate.release();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(2);
      expect(entryCalls()).toHaveLength(expectedCalls);
      expect(reportError).not.toHaveBeenCalled();
    },
  );
});

// #151 再レビュー（9baf8eb8）重大2：同じログインのまま 404 を得て本人の操作の結果を待つ間に、別のタブで同じ人がログインし直した。
// 操作が失敗・時間切れになっても、待つ前の答えを使い回さず、いまのログインで確かめ直す（参加者なら入口を呼ばない）
describe("#151 再レビュー（9baf8eb8）中継：本人の操作の結果を待った後のログインのし直し", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  it.each([
    ["いまのログインでは参加者", "participant", 0],
    ["いまのログインでも 404（対照）", "notFound", 1],
  ] as const)(
    "#151 中継: 待つ間に再ログインし、操作が失敗したら、いまのログインで確かめ直す（%s）",
    async (_name, second, expectedCalls) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = { calls: 0 };
      server.use(
        http.get("/api/cases/:caseId", () => {
          summary.calls += 1;
          return summary.calls > 1 && second === "participant"
            ? HttpResponse.json(caseSummary(N))
            : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        }),
      );
      primeParticipantTab();
      const ownArchive = await import("./case-own-archive");
      const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(1);
      expect(entryCalls()).toHaveLength(0);
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      operation.failed();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(2);
      expect(entryCalls()).toHaveLength(expectedCalls);
      expect(reportError).not.toHaveBeenCalled();
    },
  );
});

// #151 再レビュー（436c94cc）②：中継は、本人の操作の結果を待つ間と、待った後のいまのログインでの確かめ直しの間も、同じ案件の確かめ中の印を持つ
// （C-208(10)：同じ案件の確かめを重ねない）。成功・破棄・時間切れ・例外のどれでも1回だけ外す。待つ間に別のログインで届いた独立した合図は捨てず、
// 待った後に、そのログインでまだ確かめていなければ1回確かめる。時間切れは、操作の 30 秒のタイマーの処理を直接呼んで起こす（時間の推測をしない）
describe("#151 再レビュー（436c94cc）中継：本人の操作の結果を待つ間と、その後の確かめ直しの間は、同じ案件の確かめを重ねない", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  /** 1回目（前のログインの確かめ）は 404。2回目以降は second（2回目は門で止められる） */
  function respond(second: "participant" | "notFound") {
    const state = { calls: 0, gate: deferred() };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 2) await state.gate.promise;
        return state.calls > 1 && second === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
      }),
    );
    return state;
  }

  // 差し替えたタイマーは、試験ごとに必ず戻す（戻さないと、次の差し替えが差し替え済みの関数を元として呼び続ける）
  let timerSpy: { mockRestore: () => void } | undefined;
  afterEach(() => {
    timerSpy?.mockRestore();
    timerSpy = undefined;
  });

  /** 本人の操作の 30 秒の時間切れのタイマー（操作を始めた後に登録された待ちのもの） */
  async function captureVerdictTimers() {
    const { OWN_ARCHIVE_VERDICT_TIMEOUT_MS } =
      await import("./case-own-archive");
    const timers: (() => void)[] = [];
    const original = globalThis.setTimeout;
    timerSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      handler: () => void,
      delay?: number,
      ...rest: unknown[]
    ) => {
      if (delay === OWN_ARCHIVE_VERDICT_TIMEOUT_MS) {
        timers.push(handler);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return original(handler, delay, ...rest);
    }) as typeof setTimeout);
    return timers;
  }

  it.each([
    ["失敗", "failed"],
    ["時間切れ", "timedOut"],
  ] as const)(
    "#151 中（%s）: 待つ間に再ログイン → いまのログインの確かめ直しの最中に合図が重なっても GET は2回・入口は1回。終われば印を外し、次の合図で確かめる",
    async (_name, end) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = respond("notFound");
      const timers = await captureVerdictTimers();
      primeParticipantTab();
      const ownArchive = await import("./case-own-archive");
      const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(1);
      // 待つ間に、同じログインの合図が重なる：確かめを重ねない
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(1);
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      if (end === "failed") operation.failed();
      else {
        expect(timers).toHaveLength(1);
        timers[0]?.();
      }
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(2);
      // いまのログインの確かめ直しの最中に、同じログインの合図が重なる：確かめを重ねない
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(2);
      summary.gate.release();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(2);
      expect(entryCalls()).toHaveLength(1);
      expect(reportError).not.toHaveBeenCalled();
      // 印は外れている：次の合図で確かめる
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(3);
    },
  );

  it.each([
    ["別のログインの合図（捨てずに、いまのログインで1回確かめる）", true, 2, 1],
    ["同じログインの合図（対照：重ねない）", false, 1, 0],
  ] as const)(
    "#151 中: 本人の操作を待つ間に%s。操作は成功",
    async (_name, relogin, expectedCalls, expectedEntries) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const summary = respond("notFound");
      summary.gate.release();
      primeParticipantTab();
      const ownArchive = await import("./case-own-archive");
      const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(1);
      if (relogin)
        window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(1);
      operation.succeeded();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(expectedCalls);
      expect(entryCalls()).toHaveLength(expectedEntries);
      expect(reportError).not.toHaveBeenCalled();
    },
  );

  it("#151 中: 待った後の処理の想定外の例外は標準の報告に1回渡し、印を外して、次の合図で確かめ直す", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const summary = respond("notFound");
    summary.gate.release();
    primeParticipantTab();
    const unexpected = new TypeError("[UNIT_TEST]551待った後の想定外");
    vi.mocked(entry.requestAccessLossReload).mockImplementationOnce(() => {
      throw unexpected;
    });
    const ownArchive = await import("./case-own-archive");
    const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    await flushTasks();
    operation.failed();
    await flushTasks();
    await flushTasks();
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(unexpected);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    await flushTasks();
    expect(summary.calls).toBe(2);
    expect(entryCalls()).toHaveLength(2);
  });
});

// #151 再レビュー（550a4bfb）②：本人の操作を待つ間に別のログインで届いて預かった合図を、待った後の処理の例外でも失わない。
// 追加の合図なしで、例外の後に預かった合図を回収し、いまの本人・入口・ログインを確かめて1回だけ確かめ直す
describe("#151 再レビュー（550a4bfb）中継：待った後の例外でも、預かった合図を回収して1回確かめる", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  /** 待った後の世代の照らし合わせを1回だけ投げさせる（armed にしてから最初の読み取り） */
  function throwOnceOnGeneration(unexpected: Error) {
    // 前の試験の差し替えが残っていれば戻してから差し替える（差し替え済みの関数を元として呼ぶと、自分自身を呼び続ける）
    const leftover = Storage.prototype.getItem;
    if (vi.isMockFunction(leftover)) leftover.mockRestore();
    const getItem = Storage.prototype.getItem;
    const state = { armed: false, thrown: false };
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (state.armed && !state.thrown && key === GENERATION_KEY) {
          state.thrown = true;
          throw unexpected;
        }
        return getItem.call(this, key);
      });
    onTestFinished(() => spy.mockRestore());
    return state;
  }

  it.each([
    ["別のログインの合図を預かっていた", true, 2, 1],
    ["預かった合図なし（対照：確かめ直さない）", false, 1, 0],
  ] as const)(
    "#151 中（%s）: 待った後の世代の照らし合わせが1回投げても、報告は1回で、追加の合図なしで預かった合図をいまのログインで確かめる",
    async (_name, hinted, expectedCalls, expectedEntries) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      let calls = 0;
      server.use(
        http.get("/api/cases/:caseId", () => {
          calls += 1;
          return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        }),
      );
      primeParticipantTab();
      const unexpected = new TypeError("[UNIT_TEST]551待った後の世代の想定外");
      const generation = throwOnceOnGeneration(unexpected);
      const ownArchive = await import("./case-own-archive");
      const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      await flushTasks();
      expect(calls).toBe(1);
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      if (hinted) {
        postFromOtherTab(CHANNEL, hint());
        await flushTasks();
        expect(calls).toBe(1);
      }
      generation.armed = true;
      operation.failed();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(generation.thrown).toBe(true);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledWith(unexpected);
      expect(calls).toBe(expectedCalls);
      expect(entryCalls()).toHaveLength(expectedEntries);
    },
  );
});

// #151 再レビュー（4878420a）②：預かった合図を、それと同じログインで確かめ終えた後の片付けで、世代を読めないだけを理由に重ねて取らない
// （確認済みの余分な3回目を防ぐ）。確かめ直しが例外で終わったときは、預かった合図を未確認として残し、1回確かめる。
// 追加の取得の直前にも、本人・入口・実績を照らし、別人・入口の開始・実績の消失なら取得しない
describe("#151 再レビュー（4878420a）中継：確認済みの合図を重ねて取らず、未確認の合図は1回確かめ、追加の取得の前に照らす", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  /** 次の世代の読み取りから、保存先の参照を拒まれる（見分けられない） */
  function unreadableFromNow() {
    const leftover = Storage.prototype.getItem;
    if (vi.isMockFunction(leftover)) leftover.mockRestore();
    const getItem = Storage.prototype.getItem;
    const state = { armed: false, reads: 0 };
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (state.armed && key === GENERATION_KEY) {
          state.reads += 1;
          throw new DOMException("[UNIT_TEST]551保存先の拒否", "SecurityError");
        }
        return getItem.call(this, key);
      });
    onTestFinished(() => spy.mockRestore());
    return state;
  }

  /** G の 404 で本人の操作を待つ間に、H にログインし直して届いた合図を預け、操作の失敗の後に H で確かめ直す */
  async function heldDuringWait(
    second: "participant" | "malformed",
    afterSecond: () => void,
  ) {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", () => {
        state.calls += 1;
        if (state.calls === 1)
          return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        if (state.calls === 2) {
          afterSecond();
          return second === "malformed"
            ? HttpResponse.json({ id: 341, isParticipant: "no" })
            : HttpResponse.json(caseSummary(N));
        }
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
      }),
    );
    primeParticipantTab();
    const ownArchive = await import("./case-own-archive");
    const operation = ownArchive.beginOwnArchive(client, USER_A, caseId);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    await flushTasks();
    expect(state.calls).toBe(1);
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(state.calls).toBe(1);
    operation.failed();
    await flushTasks();
    await flushTasks();
    await flushTasks();
    await flushTasks();
    return state;
  }

  it("#151 中（預かった H の合図を H で確かめて参加者だった後、片付けで世代を読めない）: 同じ合図で3回目を取らず、入口も呼ばない", async () => {
    const unreadable = unreadableFromNow();
    const state = await heldDuringWait("participant", () => {
      unreadable.armed = true;
    });
    expect(state.calls).toBe(2);
    expect(entryCalls()).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#151 中（対照：H での確かめ直しが想定外の例外）: 預かった合図は未確認として残し、例外を1回報告して1回だけ確かめる", async () => {
    const state = await heldDuringWait("malformed", () => undefined);
    expect(state.calls).toBe(3);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["別の利用者に替わった", "switched"],
    ["入口が動き出した", "entry"],
    ["実績が消えた", "evidence"],
    ["変化なし（対照）", "none"],
  ] as const)(
    "#151 中（確かめの途中で別のログインになり、前のログインの 404 の後、追加の取得の前に%s）: 追加の取得は照らした後だけ",
    async (_name, change) => {
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
      const gate = deferred();
      const summary = { calls: 0 };
      server.use(
        http.get("/api/cases/:caseId", async () => {
          summary.calls += 1;
          if (summary.calls === 1) await gate.promise;
          return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        }),
      );
      primeParticipantTab();
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
      expect(summary.calls).toBe(1);
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
      if (change === "switched")
        client.setQueryData(["auth", "session"], sessionOf(USER_B));
      if (change === "entry")
        vi.mocked(entry.getAccessLossReloadState).mockReturnValue("waiting");
      if (change === "evidence") client.removeQueries({ queryKey: ["cases"] });
      gate.release();
      await flushTasks();
      await flushTasks();
      await flushTasks();
      expect(summary.calls).toBe(change === "none" ? 2 : 1);
      expect(entryCalls()).toHaveLength(change === "none" ? 1 : 0);
      expect(reportError).not.toHaveBeenCalled();
    },
  );
});

// #151 再レビュー（1f93afbd）②：既知の世代 G で確かめている間に、別のタブの同じ人のログインで、旧い世代の削除だけが成功し、
// 新しい世代の保存に失敗した（鍵が消えた）。そこへ届いた別の合図を捨てず、未確認の別の合図として預かり、終わった後に、
// いまの本人・入口・実績を照らして1回だけ確かめる。保存先の参照の拒否（質問71）・最初から双方に世代が無い場合とは分ける
describe("#151 再レビュー（1f93afbd）中継：世代の鍵が消えた後に届いた合図を取りこぼさない", () => {
  const GENERATION_KEY = "internal-system:login-generation:v1";

  type Current = "vanished" | "renewed" | "unreadable";

  async function run(current: Current, hints = 1) {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const gate = deferred();
    const summary = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        summary.calls += 1;
        if (summary.calls === 1) {
          await gate.promise;
          return HttpResponse.json(caseSummary(N));
        }
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
      }),
    );
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(summary.calls).toBe(1);
    let restore: (() => void) | undefined;
    if (current === "vanished") window.localStorage.removeItem(GENERATION_KEY);
    if (current === "renewed")
      window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
    if (current === "unreadable") {
      const getItem = Storage.prototype.getItem;
      const spy = vi
        .spyOn(Storage.prototype, "getItem")
        .mockImplementation(function (this: Storage, key: string) {
          if (key === GENERATION_KEY)
            throw new DOMException(
              "[UNIT_TEST]551保存先の拒否",
              "SecurityError",
            );
          return getItem.call(this, key);
        });
      restore = () => spy.mockRestore();
    }
    for (let index = 0; index < hints; index += 1) {
      postFromOtherTab(CHANNEL, hint());
      await flushTasks();
    }
    expect(summary.calls).toBe(1);
    restore?.();
    gate.release();
    await flushTasks();
    await flushTasks();
    await flushTasks();
    return summary;
  }

  it.each([
    ["鍵が消えた（合図1件）", "vanished", 1, 2, 1],
    ["鍵が消えた（合図2件を1回にまとめる）", "vanished", 2, 2, 1],
    ["新しい世代を保存できた（対照）", "renewed", 1, 2, 1],
    [
      "保存先の参照を拒まれた（対照：質問71 の範囲。預からない）",
      "unreadable",
      1,
      1,
      0,
    ],
  ] as const)(
    "#151 中（G の確かめが参加者を返す前に%s）: 確かめは決まった回数だけで、入口・報告も決まった回数",
    async (_name, current, hints, calls, entries) => {
      const summary = await run(current, hints);
      expect(summary.calls).toBe(calls);
      expect(entryCalls()).toHaveLength(entries);
      expect(reportError).not.toHaveBeenCalled();
      expect(relaySent()).toHaveLength(0);
    },
  );

  it("#151 中（鍵が消えた後の合図の確かめの直前に、別の利用者に替わった）: 預かった合図を確かめない", async () => {
    window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
    const gate = deferred();
    const summary = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        summary.calls += 1;
        await gate.promise;
        return HttpResponse.json(caseSummary(N));
      }),
    );
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    window.localStorage.removeItem(GENERATION_KEY);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    client.setQueryData(["auth", "session"], sessionOf(USER_B));
    gate.release();
    await flushTasks();
    await flushTasks();
    expect(summary.calls).toBe(1);
    expect(entryCalls()).toHaveLength(0);
  });
});

// #151 再レビュー（8ff1e9aa）④：本人の操作なし。G の確かめの 404 が遅れている間に、別のタブの同じ人のログインで鍵が消え（空）、
// その間に届いた合図を預ける。G が返る前に H が保存され、G の非参加の後に H で確かめ直す。
// 空の合図より後に始めた H の確かめが、その合図を引き受けたかを、受けた順と確かめを始めた順で結ぶ（空を全世代に一致させない）。
//   H が形式不正の例外：引き受けた空の合図を未確認として回収し、1回だけ確かめる（報告1）
//   H が参加者で、片付けの時だけ保存先の参照を拒まれる：引き受けた合図をもう一度取らない
//   H の確かめの最中に届いた新しい空の合図：引き受けていないので、終わった後に1回確かめる
//   通常の失敗（5xx）・別の利用者に替わった・最初から双方に記録がない・保存先の参照の拒否（質問71）は、それぞれの既存の扱いのまま
describe("#151 再レビュー（8ff1e9aa）中継：空の合図と、後から保存された世代での確かめ", () => {
  const GENERATION = "internal-system:login-generation:v1";

  type Second = "malformed" | "participant" | "status500";

  async function run({
    second,
    beforeH = () => undefined,
    duringH = () => undefined,
    afterH = () => undefined,
    third = "notFound",
  }: {
    second: Second;
    beforeH?: () => void;
    duringH?: () => void;
    afterH?: () => void;
    third?: "notFound" | "participant";
  }) {
    window.localStorage.setItem(GENERATION, "unit-test-generation-old");
    const gGate = deferred();
    const hGate = deferred();
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await gGate.promise;
          return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
        }
        if (state.calls === 2) {
          await hGate.promise;
          afterH();
          if (second === "malformed")
            return HttpResponse.json({ id: 341, isParticipant: "no" });
          if (second === "status500")
            return apiErrorResponse(
              500,
              "INTERNAL_ERROR",
              "[UNIT_TEST]551概要の500",
            );
          return HttpResponse.json(caseSummary(N));
        }
        return third === "participant"
          ? HttpResponse.json(caseSummary(N))
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
      }),
    );
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    expect(state.calls).toBe(1);
    // 別のタブのログイン：前の世代の削除だけが成功し、空の間に合図が届く
    window.localStorage.removeItem(GENERATION);
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    // G が返る前に、H が保存された
    window.localStorage.setItem(GENERATION, "unit-test-generation-new");
    beforeH();
    gGate.release();
    await flushTasks();
    await flushTasks();
    duringH();
    await flushTasks();
    hGate.release();
    for (let index = 0; index < 6; index += 1) await flushTasks();
    return state;
  }

  it("#151 中（H が形式不正の例外）: 引き受けた空の合図を未確認として回収し、例外を1回報告して1回だけ確かめる", async () => {
    const state = await run({ second: "malformed" });
    expect(state.calls).toBe(3);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(relaySent()).toHaveLength(0);
  });

  it("#151 中（H が参加者で、片付けの時だけ保存先の参照を拒まれる）: 引き受けた空の合図をもう一度取らない", async () => {
    const getItem = Storage.prototype.getItem;
    const blocked = { armed: false };
    const spy = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key: string) {
        if (blocked.armed && key === GENERATION)
          throw new DOMException("[UNIT_TEST]551保存先の拒否", "SecurityError");
        return getItem.call(this, key);
      });
    onTestFinished(() => spy.mockRestore());
    const state = await run({
      second: "participant",
      afterH: () => {
        blocked.armed = true;
      },
    });
    expect(state.calls).toBe(2);
    expect(entryCalls()).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#151 中（対照：H の確かめの最中に、新しい空の合図が届いた）: 引き受けていない新しい合図を、終わった後に1回確かめる", async () => {
    const state = await run({
      second: "participant",
      duringH: () => {
        window.localStorage.removeItem(GENERATION);
        postFromOtherTab(CHANNEL, hint());
      },
    });
    expect(state.calls).toBe(3);
    expect(entryCalls()).toHaveLength(1);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#151 中（対照：H の確かめが通常の失敗〔5xx〕）: 例外ではないので報告せず、引き受けた合図を重ねて取らない", async () => {
    const state = await run({ second: "status500" });
    expect(state.calls).toBe(2);
    expect(entryCalls()).toHaveLength(0);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("#151 中（対照：H の確かめの前に別の利用者に替わった）: H でも、預かった合図でも取得しない", async () => {
    const state = await run({
      second: "participant",
      beforeH: () => {
        client.setQueryData(["auth", "session"], sessionOf(USER_B));
      },
    });
    expect(state.calls).toBe(1);
    expect(entryCalls()).toHaveLength(0);
  });

  it("#151 中（対照：最初から双方に記録がない〔世代を書けない〕）: 空の合図を預からず、G の確かめの答えだけで進む", async () => {
    const setItem = Storage.prototype.setItem;
    const spy = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === GENERATION)
          throw new DOMException(
            "[UNIT_TEST]551保存の失敗",
            "QuotaExceededError",
          );
        setItem.call(this, key, value);
      });
    onTestFinished(() => spy.mockRestore());
    window.localStorage.removeItem(GENERATION);
    const gGate = deferred();
    const state = { calls: 0 };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        await gGate.promise;
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]551概要の404");
      }),
    );
    primeParticipantTab();
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    postFromOtherTab(CHANNEL, hint());
    await flushTasks();
    gGate.release();
    for (let index = 0; index < 6; index += 1) await flushTasks();
    expect(state.calls).toBe(1);
    expect(entryCalls()).toHaveLength(1);
  });
});
