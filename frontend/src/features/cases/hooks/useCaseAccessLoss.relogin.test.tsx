// #151 質問48（利用者の回答 A。2026-12-17）：S-17（useCaseAccessLoss）で、別のタブで同じ利用者がログインし直した後に喪失を見たとき。
// 参加者として見始めた時点・確かめを始めた時点のログインの世代と、いまの世代を照らす：
//   同じ：従来どおり、その部屋の投稿・返信の下書きを消し、合図を送る（対照）。
//   別のログインと見分けた：いまのログインで概要を直接確かめ直す。喪失（非参加・404）が確定したら、既存の保護どおり消して合図を送る。
//     参加者なら消さない。確かめられない（500）なら、消さずに残っている可能性を知らせる（noteDraftsRemain）。
//   見分けられない（照合の時だけ保存先を読めない）：確かめ直さず、消さずに知らせる。
// 確かめ直しの答えは MSW（GET /api/cases/:caseId）、画面の概要の取り直しは Query の queryFn で返す。
// 別のタブは、同じ端末の保存先（localStorage）の世代の書き換えで表す。キーはリテラルで独立に書く。データは架空。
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
  noteDraftsRemain,
  requestAccessLossReload,
} from "../../access-loss/reload-after-access-loss";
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
} from "../case-access-loss-monitor";
import { isApiError } from "../describe-error";
import { useCaseAccessLoss } from "./useCaseAccessLoss";

vi.mock(
  "../../access-loss/reload-after-access-loss",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    requestAccessLossReload: vi.fn(() => Promise.resolve()),
    noteDraftsRemain: vi.fn(),
  }),
);

const N = 5516;
const USER = TEST_USER.id;
const OTHER_USER = "01JTESTUSER551600000000RL2";
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);
const OTHER_ROOM = "01JTESTROOM551600000000RL2";
const PARENT = "01JTESTMSG5516000000000RP1";
const CHANNEL = "internal-system:access-loss:v1";
const GENERATION_KEY = "internal-system:login-generation:v1";

const SUMMARY = ["cases", "summary", USER, CASE] as const;
const TODOS = ["cases", "todos", USER, CASE] as const;
const SESSION = {
  user: TEST_USER,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
};

const draftKey = (userId: string, scope: string) =>
  `internal-system:draft:v1:${userId}:${scope}`;
/** この案件の部屋の、持ち主の投稿と返信の下書き */
const ROOM_DRAFTS = [
  draftKey(USER, `room:${ROOM}`),
  draftKey(USER, `thread:${ROOM}:${PARENT}`),
];
/** どの場合も残すもの：ほかの部屋・ほかの利用者 */
const OTHER_DRAFTS = [
  draftKey(USER, `room:${OTHER_ROOM}`),
  draftKey(OTHER_USER, `room:${ROOM}`),
];

function saveDrafts() {
  for (const key of [...ROOM_DRAFTS, ...OTHER_DRAFTS])
    window.localStorage.setItem(
      key,
      JSON.stringify({
        body: "[UNIT_TEST]5516書きかけ",
        updatedAt: Date.now(),
      }),
    );
}
const present = (keys: string[]) =>
  keys.filter((key) => window.localStorage.getItem(key) !== null);

/** 別のタブで、同じ利用者がログインし直した（世代を書き換えた） */
function otherTabLogsIn() {
  window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-new");
}

type Recheck = "participant" | "lost" | "notFound" | 500;
/** いまのログインでの確かめ直し（概要の直接の取得）の答え */
function respondRecheck(answer: Recheck) {
  const state = { calls: 0 };
  server.use(
    http.get("/api/cases/:caseId", () => {
      state.calls += 1;
      if (answer === "participant") return HttpResponse.json(caseSummary(N));
      if (answer === "lost")
        return HttpResponse.json(
          caseSummary(N, { isParticipant: false, channelId: null }),
        );
      if (answer === 500)
        return apiErrorResponse(500, "INTERNAL", "[UNIT_TEST]5516概要の500");
      return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5516概要の404");
    }),
  );
  return state;
}

type Props = { isParticipant: boolean; outsider: boolean };

function setup() {
  const screen: {
    answer: "participant" | "lost";
    gate: Promise<void> | null;
  } = { answer: "participant", gate: null };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], SESSION);
  client.setQueryDefaults([...SUMMARY], {
    queryFn: async () => {
      if (screen.gate !== null) await screen.gate;
      return screen.answer === "participant"
        ? caseSummary(N)
        : caseSummary(N, { isParticipant: false, channelId: null });
    },
  });
  client.setQueryData([...SUMMARY], caseSummary(N));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(
    (props: Props) =>
      useCaseAccessLoss({
        caseId: CASE,
        userId: USER,
        roomId: ROOM,
        participantRoomId: ROOM,
        isParticipant: props.isParticipant,
        outsider: props.outsider,
        onLost: () => undefined,
      }),
    { wrapper, initialProps: { isParticipant: true, outsider: false } },
  );
  return { client, screen, ...view };
}

/** (b) 参加者として見た後に、概要が非参加になった */
function becomeOutsider(rerender: (props: Props) => void) {
  rerender({ isParticipant: false, outsider: true });
}

async function settleRecheck(state: { calls: number }) {
  await waitFor(() => expect(state.calls).toBe(1));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function expectErased() {
  expect(present(ROOM_DRAFTS)).toEqual([]);
  expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
  expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(1);
  expect(noteDraftsRemain).not.toHaveBeenCalled();
}

function expectKept() {
  expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
  expect(present(OTHER_DRAFTS)).toEqual(OTHER_DRAFTS);
  expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
}

beforeEach(() => {
  window.localStorage.setItem(GENERATION_KEY, "unit-test-generation-old");
  vi.mocked(requestAccessLossReload).mockClear();
  vi.mocked(noteDraftsRemain).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("#151 質問48 S-17：参加者として見た後の喪失（画面の概要が非参加になった）", () => {
  it("#151 質問48 対照（ログインし直していない）: 確かめ直さず、その部屋の投稿・返信の下書きを消し、合図を1回送る。ほかの部屋・ほかの利用者は残す", () => {
    const recheck = respondRecheck("lost");
    // 喪失の根拠（参加者として見始めた時点）より前から在る下書き（後に書いた分は、#151 再レビュー 重大2 の試験で扱う）
    saveDrafts();
    const { rerender } = setup();
    becomeOutsider(rerender);
    expectErased();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    expect(recheck.calls).toBe(0);
  });

  it.each([
    ["非参加", "lost"],
    ["404", "notFound"],
  ] as const)(
    "#151 質問48（別のタブで再ログイン後）: いまのログインの確かめ直しで喪失（%s）が確定したら、既存の保護どおり消して合図を1回送る",
    async (_name, answer) => {
      const recheck = respondRecheck(answer);
      const { rerender } = setup();
      otherTabLogsIn();
      saveDrafts();
      becomeOutsider(rerender);
      // 確かめ直しの答えまでは消さない
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      await settleRecheck(recheck);
      expectErased();
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
    },
  );

  it("#151 質問48（別のタブで再ログイン後）: いまのログインの確かめ直しで参加者なら、新しいセッションの下書きを消さず、合図も知らせもしない", async () => {
    const recheck = respondRecheck("participant");
    const { rerender } = setup();
    otherTabLogsIn();
    saveDrafts();
    becomeOutsider(rerender);
    await settleRecheck(recheck);
    expectKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#151 質問48（別のタブで再ログイン後）: 確かめ直しが確かめられない（500）なら、消さず、残っている可能性を持ち主に知らせる", async () => {
    const recheck = respondRecheck(500);
    const { rerender } = setup();
    otherTabLogsIn();
    saveDrafts();
    becomeOutsider(rerender);
    await settleRecheck(recheck);
    expectKept();
    expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
  });

  it.each([
    ["別のタブで再ログインあり", true],
    ["再ログインなし", false],
  ] as const)(
    "#151 質問48（%s）: 照合の時だけ保存先を読めずにすぐ回復しても、確かめ直さず、消さず、残っている可能性を持ち主に知らせる",
    (_name, relogin) => {
      const recheck = respondRecheck("lost");
      const { rerender } = setup();
      if (relogin) otherTabLogsIn();
      saveDrafts();
      const getItem = Storage.prototype.getItem;
      let refused = false;
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
        this: Storage,
        key: string,
      ) {
        if (key === GENERATION_KEY && !refused) {
          refused = true;
          throw new DOMException("[UNIT_TEST]5516拒否", "SecurityError");
        }
        return getItem.call(this, key);
      });
      becomeOutsider(rerender);
      expectKept();
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
      expect(noteDraftsRemain).toHaveBeenCalledWith(USER);
      expect(recheck.calls).toBe(0);
    },
  );
});

describe("#151 質問48 S-17：拒否の後の確かめ（概要の取り直し）が、再ログインより前に始まっていた", () => {
  async function rejectTodos(client: QueryClient) {
    await client
      .fetchQuery({
        queryKey: [...TODOS],
        queryFn: () =>
          Promise.reject({
            status: 403,
            code: "FORBIDDEN",
            message: "[UNIT_TEST]5516拒否",
          }),
        staleTime: 0,
      })
      .catch(() => undefined);
  }

  it.each([
    ["喪失", "lost", true],
    ["参加者", "participant", false],
  ] as const)(
    "#151 質問48: 画面の確かめの非参加の後、いまのログインの確かめ直しが%sなら、消すのはそのときだけ",
    async (_name, answer, erased) => {
      const recheck = respondRecheck(answer);
      const { client, screen } = setup();
      screen.answer = "lost";
      let release!: () => void;
      screen.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await rejectTodos(client);
      await waitFor(() =>
        expect(client.isFetching({ queryKey: [...SUMMARY] })).toBe(1),
      );
      // 確かめ（画面の概要の取り直し）を始めた後に、別のタブでログインし直し、新しい下書きを書いた
      otherTabLogsIn();
      saveDrafts();
      release();
      await settleRecheck(recheck);
      if (erased) expectErased();
      else expectKept();
    },
  );
});

// #151 再レビュー（41134512）重大1：参加者の概要をキャッシュに持ったまま、前のログインで始めた概要の取り直しの途中に画面を離れ、
// 別のタブで同じ人がログインし直して新しい下書きを書いた後に、S-17 を開き直した（キャッシュの参加者で描かれる）。
// その後に届いた前のログインの非参加の答えは、取り直しを始めた時点の世代で照らす（開き直した時点の世代ではない）。
describe("#151 再レビュー 重大1 S-17 を開き直した後に届いた、前のログインで始めた概要の取り直しの非参加", () => {
  function reopen(client: QueryClient) {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(
      (props: Props) =>
        useCaseAccessLoss({
          caseId: CASE,
          userId: USER,
          roomId: ROOM,
          participantRoomId: ROOM,
          isParticipant: props.isParticipant,
          outsider: props.outsider,
          onLost: () => undefined,
        }),
      { wrapper, initialProps: { isParticipant: true, outsider: false } },
    );
  }

  /** drafts：下書きを書くのが、前のログインの取り直しの開始より前か後か（時計を進めて、同じミリ秒にしない） */
  async function run(relogin: boolean, drafts: "beforeFetch" | "afterFetch") {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const first = setup();
    const { client, screen } = first;
    clock.now += 1_000;
    if (drafts === "beforeFetch") saveDrafts();
    clock.now += 1_000;
    // main.tsx と同じく、画面とは別に見張りを登録しておく（画面を離れても、取得の開始の世代を控え続ける）
    const uninstall = installCaseAccessLossMonitor(client);
    let release!: () => void;
    screen.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    screen.answer = "lost";
    // 前のログインで、概要の取り直しを始める（非参加の答えは保留）
    const refetch = client.refetchQueries({ queryKey: [...SUMMARY] });
    clock.now += 1_000;
    first.unmount();
    if (relogin) otherTabLogsIn();
    if (drafts === "afterFetch") saveDrafts();
    clock.now += 1_000;
    // 開き直す：キャッシュの参加者で描かれる
    const second = reopen(client);
    await act(async () => {
      release();
      await refetch;
    });
    expect(
      (client.getQueryData([...SUMMARY]) as { isParticipant: boolean })
        .isParticipant,
    ).toBe(false);
    second.rerender({ isParticipant: false, outsider: true });
    return { uninstall, second };
  }

  it("#151 再レビュー 重大1: 別のタブでのログインし直しの後なら、いまのログインで確かめ直し、参加者なら新しい投稿・返信の下書きを消さず、合図も喪失の知らせの消去もしない", async () => {
    const recheck = respondRecheck("participant");
    const { uninstall, second } = await run(true, "afterFetch");
    await settleRecheck(recheck);
    expectKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    second.unmount();
    uninstall();
  });

  it("#151 再レビュー 重大1 対照: いまのログインの確かめ直しでも非参加なら、従来どおり消して合図を1回送る", async () => {
    const recheck = respondRecheck("lost");
    const { uninstall, second } = await run(true, "afterFetch");
    await settleRecheck(recheck);
    expectErased();
    second.unmount();
    uninstall();
  });

  it("#151 再レビュー 重大2（S-17）: ログインし直したと見分けられなくても、取り直しを始めた後に書かれた下書きは、その答えで消さず、いまのログインで確かめ直す（参加者なら残す）", async () => {
    const recheck = respondRecheck("participant");
    const { uninstall, second } = await run(false, "afterFetch");
    await settleRecheck(recheck);
    expectKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
    second.unmount();
    uninstall();
  });

  it("#151 再レビュー 重大1 対照: ログインし直しておらず、下書きが取り直しの開始より前からあれば、確かめ直さず、従来どおり消して合図を1回送る", async () => {
    const recheck = respondRecheck("participant");
    const { uninstall, second } = await run(false, "beforeFetch");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(recheck.calls).toBe(0);
    expectErased();
    second.unmount();
    uninstall();
  });
});

// #151 再レビュー（57e90d6b）指摘1：実際の概要の購読（useQuery）で、前の取得 a の非参加の答えが届いた後、画面への配布の前に
// 同じ概要の取得 b が始まった（再接続・書き込みの後の無効化など）。画面は a の答えを描くので、根拠は a の開始の世代・時刻で照らす
// （b の開始の組を使うと、a の後に別のタブでログインし直して書いた下書きを、確かめ直さずに消してしまう）。
// 画面の概要の購読と判定は CaseDetailView と同じ形で写す（isParticipantOf・isOutsiderOf）。配布は notifyManager の予定を止めて順を作る
describe("#151 再レビュー 指摘1 取得 a の答えの配布の前に取得 b が始まっても、a の開始の組で照らす", () => {
  type Answer = "participant" | "lost" | 500;
  type Gate = { release: () => void };

  function subscribedScreen() {
    const fetches: { answer: Answer; gate: Promise<void> }[] = [];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(["auth", "session"], SESSION);
    client.setQueryDefaults([...SUMMARY], {
      queryFn: async () => {
        const next = fetches.shift();
        if (next === undefined) return caseSummary(N);
        await next.gate;
        if (next.answer === 500)
          throw Object.assign(new Error("[UNIT_TEST]5516概要の500"), {
            status: 500,
            code: "INTERNAL",
          });
        return next.answer === "participant"
          ? caseSummary(N)
          : caseSummary(N, { isParticipant: false, channelId: null });
      },
    });
    client.setQueryData([...SUMMARY], caseSummary(N));
    // main.tsx と同じく、見張りを描画より先に登録する
    const uninstall = installCaseAccessLossMonitor(client);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(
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
    /** 概要の取得を始める（答えは release まで保留） */
    function startFetch(answer: Answer): Gate & { done: Promise<void> } {
      let release!: () => void;
      fetches.push({
        answer,
        gate: new Promise<void>((resolve) => {
          release = resolve;
        }),
      });
      const done = client.refetchQueries({ queryKey: [...SUMMARY] });
      return { release, done };
    }
    return { client, uninstall, startFetch, ...view };
  }

  async function flushTicks() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  /**
   * a を始める → （relogin なら別のタブでログインし直す）→ 下書きを書く（drafts）→ a の非参加が届く（配布は止める）→
   * b を始める → 止めた配布を流す（画面は a の非参加を描き、b は取得中）。時計は固定し、出来事ごとに進める
   */
  async function aThenB(
    relogin: boolean,
    drafts: "beforeA" | "afterA",
    bAnswer: Answer | null,
  ) {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const screen = subscribedScreen();
    clock.now += 1_000;
    if (drafts === "beforeA") saveDrafts();
    clock.now += 1_000;
    const a = screen.startFetch("lost");
    clock.now += 1_000;
    if (relogin) otherTabLogsIn();
    if (drafts === "afterA") saveDrafts();
    clock.now += 1_000;
    const queue: (() => void)[] = [];
    notifyManager.setScheduler((callback) => queue.push(callback));
    let b: (Gate & { done: Promise<void> }) | null = null;
    try {
      a.release();
      await a.done;
      expect(
        (screen.client.getQueryData([...SUMMARY]) as { isParticipant: boolean })
          .isParticipant,
      ).toBe(false);
      if (bAnswer !== null) b = screen.startFetch(bAnswer);
      clock.now += 1_000;
    } finally {
      notifyManager.setScheduler(defaultScheduler);
    }
    await act(async () => {
      for (const callback of queue.splice(0)) callback();
    });
    return { ...screen, b };
  }

  async function finish(
    screen: Awaited<ReturnType<typeof aThenB>>,
    recheck: { calls: number },
    expectedRechecks: number,
  ) {
    await flushTicks();
    if (expectedRechecks > 0)
      await waitFor(() => expect(recheck.calls).toBe(expectedRechecks));
    await flushTicks();
    if (screen.b !== null) {
      screen.b.release();
      await act(async () => {
        await screen.b?.done;
      });
      await flushTicks();
    }
    expect(recheck.calls).toBe(expectedRechecks);
    screen.unmount();
    screen.uninstall();
  }

  it.each(["participant", "lost", 500] as const)(
    "#151 指摘1: a の後に別のタブでログインし直して書いた下書きは、b（答え %s）の開始の世代で消さず、いまのログインで確かめ直す。参加者なら残し、合図も知らせもしない",
    async (bAnswer) => {
      const recheck = respondRecheck("participant");
      const screen = await aThenB(true, "afterA", bAnswer);
      await finish(screen, recheck, 1);
      expectKept();
      expect(noteDraftsRemain).not.toHaveBeenCalled();
    },
  );

  it("#151 指摘1: ログインし直していなくても、a の開始の後に書いた下書きは、b の開始の時刻で消さず、いまのログインで確かめ直す（参加者なら残す）", async () => {
    const recheck = respondRecheck("participant");
    const screen = await aThenB(false, "afterA", "participant");
    await finish(screen, recheck, 1);
    expectKept();
    expect(noteDraftsRemain).not.toHaveBeenCalled();
  });

  it("#151 指摘1 対照: いまのログインの確かめ直しでも非参加なら、確かめ直しの後に消して合図を1回送る", async () => {
    const recheck = respondRecheck("lost");
    const screen = await aThenB(true, "afterA", "lost");
    await finish(screen, recheck, 1);
    expectErased();
  });

  it("#151 指摘1 対照（取得1本）: ログインし直しておらず、下書きが a の開始より前からあれば、確かめ直さずに消して合図を1回送る", async () => {
    const recheck = respondRecheck("participant");
    const screen = await aThenB(false, "beforeA", null);
    await finish(screen, recheck, 0);
    expectErased();
    expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
  });
});

// #151 再レビュー（969cf32a）重大：画面の外の確かめの古い答え（成功の非参加）を、見張りが概要へ手で書き換えた非参加は、
// 取得した根拠ではない。参加者として描いていた S-17 は、これを新しい喪失の根拠にせず、見張りのいまのログインの確かめ直しに任せる
// （確かめ直しの答えの前に、合図・消去しない）。旧ログインで画面の外の確かめを始めた後に、別のタブで同じ人がログインし直して
// 新しい下書きを書き、元のタブで S-17 を参加者のキャッシュで開き直した。
describe("#151 再レビュー 手で書いた非参加で、確かめ直しを飛び越えない", () => {
  type First = "outsider" | "notFound";
  type Second = "participant" | "lost";

  function gate() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  function serverAnswers(first: First, second: Second) {
    const state = {
      calls: 0,
      firstGate: gate(),
      secondGate: gate(),
    };
    server.use(
      http.get("/api/cases/:caseId", async () => {
        state.calls += 1;
        if (state.calls === 1) {
          await state.firstGate.promise;
          return first === "outsider"
            ? HttpResponse.json(
                caseSummary(N, { isParticipant: false, channelId: null }),
              )
            : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5516概要の404");
        }
        await state.secondGate.promise;
        return second === "participant"
          ? HttpResponse.json(caseSummary(N))
          : HttpResponse.json(
              caseSummary(N, { isParticipant: false, channelId: null }),
            );
      }),
    );
    return state;
  }

  /** 画面を閉じている間に、取得済みの返信の取り直しが 404 になり、見張りが概要の確かめを始める */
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
        apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5516返信の404"),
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

  async function run(
    first: First,
    second: Second,
    order: "manualFirst" | "recheckFirst",
  ) {
    const clock = { now: 1_700_000_000_000 };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    const answers = serverAnswers(first, second);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(["auth", "session"], SESSION);
    client.setQueryDefaults([...SUMMARY], {
      queryFn: () => Promise.resolve(caseSummary(N)),
    });
    client.setQueryData([...SUMMARY], caseSummary(N));
    const uninstall = installCaseAccessLossMonitor(client);
    await startOutsideVerification(client);
    await waitFor(() => expect(answers.calls).toBe(1));
    clock.now += 1_000;
    otherTabLogsIn();
    saveDrafts();
    clock.now += 1_000;
    const screen = screenOf(client);
    clock.now += 1_000;
    if (order === "recheckFirst") {
      // 確かめ直しの答えを、手で書いた非参加の配布より先に届ける
      answers.secondGate.resolve();
      const queue: (() => void)[] = [];
      notifyManager.setScheduler((callback) => queue.push(callback));
      try {
        answers.firstGate.resolve();
        await waitFor(() => expect(answers.calls).toBe(2));
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));
      } finally {
        notifyManager.setScheduler(defaultScheduler);
      }
      await act(async () => {
        for (const callback of queue.splice(0)) callback();
      });
      await flushTicks();
    } else {
      answers.firstGate.resolve();
      await flushTicks();
      if (first === "outsider")
        await waitFor(() => expect(answers.calls).toBe(2));
      // 確かめ直しの答えの前：消さない・合図しない
      expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
      expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
      answers.secondGate.resolve();
      await flushTicks();
      await flushTicks();
    }
    return { answers, screen, uninstall };
  }

  it.each([
    ["手で書いた非参加の配布が先", "manualFirst"],
    ["確かめ直しの答えが先", "recheckFirst"],
  ] as const)(
    "#151 重大（%s）: いまのログインの確かめ直しが参加者なら、新しい下書きを消さず、合図も知らせもしない",
    async (_name, order) => {
      const { answers, screen, uninstall } = await run(
        "outsider",
        "participant",
        order,
      );
      expect(answers.calls).toBe(2);
      expectKept();
      expect(noteDraftsRemain).not.toHaveBeenCalled();
      screen.unmount();
      uninstall();
    },
  );

  it("#151 重大 対照: いまのログインの確かめ直しでも非参加なら、その答えの後に消して合図を1回送る（画面と重ねない）", async () => {
    const { answers, screen, uninstall } = await run(
      "outsider",
      "lost",
      "manualFirst",
    );
    expect(answers.calls).toBe(2);
    expectErased();
    screen.unmount();
    uninstall();
  });

  it("#151 重大 対照（前の答えが 404）: 概要を手で書き換えないので、画面は参加者のまま。確かめ直しが参加者なら消さない", async () => {
    const { answers, screen, uninstall } = await run(
      "notFound",
      "participant",
      "manualFirst",
    );
    expect(answers.calls).toBe(2);
    expectKept();
    screen.unmount();
    uninstall();
  });
});

// #151 再レビュー（9baf8eb8）重大3：S-17 で中身の拒否を受けて確かめの担当を得た後、確かめの文脈の世代の取得が想定外の例外を投げても、
// 例外を標準の報告に1回渡し、見分けられない根拠として確かめを続け（消さない）、確かめ中の印を残さない（次の確かめを担当できる）
describe("#151 再レビュー（9baf8eb8）S-17 の確かめを始めるときの世代の取得の例外", () => {
  it("#151 重大3: 標準の報告に1回渡し、確かめを続けて消さず、終わったら確かめ中の印を残さない", async () => {
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const { client, screen } = setup();
    screen.answer = "lost";
    const updatesBefore = client.getQueryState([...SUMMARY])?.dataUpdateCount;
    const summary = {
      get fetches() {
        return (
          (client.getQueryState([...SUMMARY])?.dataUpdateCount ?? 0) -
          (updatesBefore ?? 0)
        );
      },
    };
    saveDrafts();
    const unexpected = new TypeError("[UNIT_TEST]5516世代の取得の想定外");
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
    await act(async () => {
      await client
        .fetchQuery({
          queryKey: [...TODOS],
          queryFn: () =>
            Promise.reject({ status: 403, code: "FORBIDDEN", message: "x" }),
          staleTime: 0,
        })
        .catch((error: unknown) => {
          if ((error as { status?: number }).status !== 403) throw error;
        });
    });
    // 確かめ（概要の取り直し）が行われた（非参加の答えと、その後の片付けの書き換えで、更新の数は1以上）
    await waitFor(() => expect(summary.fetches).toBeGreaterThan(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(thrown).toBe(true);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(unexpected);
    // 見分けられない根拠：消さず、合図もしない
    expect(present(ROOM_DRAFTS)).toEqual(ROOM_DRAFTS);
    expect(FakeBroadcastChannel.sent(CHANNEL)).toHaveLength(0);
    // 確かめ中の印は外れている（次の確かめを担当できる）
    const next = claimCaseVerification(client, USER, CASE, "content");
    expect(next).not.toBeNull();
    next?.release();
  });
});
