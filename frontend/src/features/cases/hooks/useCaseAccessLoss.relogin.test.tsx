// #151 質問48（利用者の回答 A。2026-12-17）：S-17（useCaseAccessLoss）で、別のタブで同じ利用者がログインし直した後に喪失を見たとき。
// 参加者として見始めた時点・確かめを始めた時点のログインの世代と、いまの世代を照らす：
//   同じ：従来どおり、その部屋の投稿・返信の下書きを消し、合図を送る（対照）。
//   別のログインと見分けた：いまのログインで概要を直接確かめ直す。喪失（非参加・404）が確定したら、既存の保護どおり消して合図を送る。
//     参加者なら消さない。確かめられない（500）なら、消さずに残っている可能性を知らせる（noteDraftsRemain）。
//   見分けられない（照合の時だけ保存先を読めない）：確かめ直さず、消さずに知らせる。
// 確かめ直しの答えは MSW（GET /api/cases/:caseId）、画面の概要の取り直しは Query の queryFn で返す。
// 別のタブは、同じ端末の保存先（localStorage）の世代の書き換えで表す。キーはリテラルで独立に書く。データは架空。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { apiErrorResponse } from "../../../test/message-handlers";
import { server } from "../../../test/server";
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
    const { rerender } = setup();
    saveDrafts();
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
