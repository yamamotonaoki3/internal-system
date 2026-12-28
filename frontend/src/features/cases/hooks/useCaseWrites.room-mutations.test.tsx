// #551（151-b の仕上げ。計画 第3版 第4節・第5節 N8）：案件の片付けで、その部屋の投稿・返信・共有の操作の記録と、決定事項の共有の確かめを残さない。
// 操作の記録（MutationCache）は、変数に本文を持つ。共有の確かめ（#561）は、案件の件名・番号を持つ。
//   - 完了した投稿・返信・共有（部屋への投稿）の記録は、本人のアーカイブの成功の片付け（forgetArchivedCase）と、資格の喪失の片付け（forgetCaseContent に部屋を渡す）で取り除く
//   - 進行中の投稿は取り消さず、成功の処理を最後まで行った後に取り除く
//   - 別の部屋の記録・ほかの種類の操作は残す。部屋が分からないときは、投稿の記録を回収しない（全部の部屋を対象にしない）
//   - 共有の確かめは、その利用者・案件の全部の回を対象にする。取得中は取り消し、後から届いた答えを書き戻さない。開いている確認画面の値も捨てる。取り直さない
//   - 別の案件の確かめは残す。失敗の答え（404 など）は、確認画面が中止を伝えるのに使うので、表示の状態を変えない
// 記録は、キーではなく変数の本文で探す（キーの形を期待に入れない）。実物の usePostMessage と QueryClient を使い、API は MSW。データは架空（[UNIT_TEST]）。
import {
  MutationObserver,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { server } from "../../../test/server";
import { usePostMessage } from "../../messages";
import { forgetArchivedCase, forgetCaseContent } from "./useCaseWrites";

const USER = "01JTESTUSER5510000000000N81";
const CASE = "01JTESTCASE5510000000000N81";
const OTHER_CASE = "01JTESTCASE5510000000000N82";
const ROOM = "01JTESTROOM5510000000000N81";
const OTHER_ROOM = "01JTESTROOM5510000000000N82";
const PARENT = "01JTESTMSG55100000000000N81";
const OTHER_PARENT = "01JTESTMSG55100000000000N82";

const POST_BODY = "[UNIT_TEST]551N8部屋への投稿";
const REPLY_BODY = "[UNIT_TEST]551N8スレッドの返信";
const SHARE_BODY = "[UNIT_TEST]551N8決定事項の共有";
const OTHER_ROOM_BODY = "[UNIT_TEST]551N8別の部屋の投稿";
const OTHER_REPLY_BODY = "[UNIT_TEST]551N8別の部屋の返信";
const PENDING_BODY = "[UNIT_TEST]551N8送信中の投稿";

let client: QueryClient;
const stops: (() => void)[] = [];

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  client.clear();
});

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** 部屋への投稿・返信の API。gate を渡したら、投稿の応答をそれが解けるまで待たせる */
function respondPosts(gate?: Promise<void>) {
  server.use(
    http.post("/api/rooms/:roomId/messages", async ({ params }) => {
      if (gate !== undefined) await gate;
      return HttpResponse.json(
        {
          id: "01JTESTMSG55100000000000N89",
          roomId: String(params.roomId),
          createdAt: "2026-12-28T00:00:00.000Z",
        },
        { status: 201 },
      );
    }),
    http.post("/api/messages/:parentId/replies", ({ params }) =>
      HttpResponse.json(
        {
          id: "01JTESTMSG55100000000000N88",
          parentMessageId: String(params.parentId),
          createdAt: "2026-12-28T00:00:00.000Z",
        },
        { status: 201 },
      ),
    ),
  );
}

/** 実物の usePostMessage で送る（parentMessageId があれば返信） */
function poster(roomId: string, parentMessageId?: string) {
  return renderHook(() => usePostMessage(roomId, parentMessageId), {
    wrapper,
  }).result;
}

/** MutationCache に、その本文を変数に持つ操作の記録があるか */
function recordOf(body: string) {
  return client
    .getMutationCache()
    .getAll()
    .find((mutation) => {
      const variables: unknown = mutation.state.variables;
      return typeof variables === "string"
        ? variables === body
        : typeof variables === "object" &&
            variables !== null &&
            (variables as { body?: unknown }).body === body;
    });
}

/** 部屋の投稿・スレッドの返信・決定事項の共有（部屋への投稿に操作の番号を付けたもの）を、それぞれ完了させる */
async function completeRoomWrites(roomId: string, parentId: string) {
  const post = poster(roomId);
  const replyTo = poster(roomId, parentId);
  const share = poster(roomId);
  await post.current.mutateAsync(POST_BODY);
  await replyTo.current.mutateAsync({ body: REPLY_BODY, mentions: [] });
  await share.current.mutateAsync({
    body: SHARE_BODY,
    mentions: [],
    decisionShareKey: "00000000-0000-4000-8000-000000000551",
  });
}

describe("#551 N8 案件の片付けで、その部屋の投稿・返信・共有の操作の記録を残さない", () => {
  it("#551 N8: 完了した投稿・返信・共有の記録は、本人のアーカイブの成功の片付けで取り除く", async () => {
    respondPosts();
    await completeRoomWrites(ROOM, PARENT);
    // 否定の確認が空振りしないよう、先に記録があることを確かめる
    for (const body of [POST_BODY, REPLY_BODY, SHARE_BODY])
      expect(recordOf(body)?.state.status).toBe("success");

    await forgetArchivedCase(client, USER, CASE, ROOM);

    for (const body of [POST_BODY, REPLY_BODY, SHARE_BODY])
      expect(recordOf(body)).toBeUndefined();
  });

  it("#551 N8: 資格の喪失の片付け（部屋が分かる）でも、その部屋の投稿・返信・共有の記録を取り除く", async () => {
    respondPosts();
    await completeRoomWrites(ROOM, PARENT);
    expect(recordOf(POST_BODY)).toBeDefined();

    await forgetCaseContent(client, USER, CASE, ROOM);

    for (const body of [POST_BODY, REPLY_BODY, SHARE_BODY])
      expect(recordOf(body)).toBeUndefined();
  });

  it("#551 N8: 進行中の投稿は取り消さず、成功の処理を最後まで行った後に取り除く", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    respondPosts(gate);
    const post = poster(ROOM);
    const sent = post.current.mutateAsync(PENDING_BODY);
    await waitFor(() =>
      expect(recordOf(PENDING_BODY)?.state.status).toBe("pending"),
    );

    await forgetArchivedCase(client, USER, CASE, ROOM);
    // 進行中のものは残す（取り消さない）
    expect(recordOf(PENDING_BODY)?.state.status).toBe("pending");

    release();
    // 投稿の成功（成功の処理を含む）は、片付けの後も最後まで行い、送った画面には成功として届く
    await expect(sent).resolves.toBeUndefined();
    await waitFor(() => expect(post.current.isSuccess).toBe(true));
    await waitFor(() => expect(recordOf(PENDING_BODY)).toBeUndefined());
  });

  it("#551 N8: 別の部屋の投稿・返信の記録と、ほかの種類の操作は残す", async () => {
    respondPosts();
    await completeRoomWrites(ROOM, PARENT);
    await poster(OTHER_ROOM).current.mutateAsync(OTHER_ROOM_BODY);
    await poster(OTHER_ROOM, OTHER_PARENT).current.mutateAsync({
      body: OTHER_REPLY_BODY,
      mentions: [],
    });
    // 同じ部屋の ID を含む、投稿でない操作（種類の違うキー）
    const otherKind = new MutationObserver<string, Error, string>(client, {
      mutationKey: ["messageEdit", ROOM],
      mutationFn: (body) => Promise.resolve(`${body}の応答`),
    });
    await otherKind.mutate("[UNIT_TEST]551N8編集の本文");

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(recordOf(POST_BODY)).toBeUndefined();
    expect(recordOf(OTHER_ROOM_BODY)?.state.status).toBe("success");
    expect(recordOf(OTHER_REPLY_BODY)?.state.status).toBe("success");
    expect(
      client
        .getMutationCache()
        .find({ mutationKey: ["messageEdit", ROOM], exact: true }),
    ).toBeDefined();
  });

  it("#551 N8: 部屋が分からないときは、投稿・返信・共有の記録を回収しない（全部の部屋を対象にしない）", async () => {
    respondPosts();
    await completeRoomWrites(ROOM, PARENT);

    await forgetCaseContent(client, USER, CASE, null);
    await forgetArchivedCase(client, USER, CASE, null);

    for (const body of [POST_BODY, REPLY_BODY, SHARE_BODY])
      expect(recordOf(body)?.state.status).toBe("success");
  });
});

type Summary = { title: string; caseNumber: string };
type CheckAnswer = { summary: Summary; start: number };

const CHECK_TITLE = "[UNIT_TEST]551N8共有先の件名";
const checkKey = (caseId: string, opened: number) => [
  "cases",
  "decisionShareCheck",
  USER,
  caseId,
  opened,
];
const answer = (): CheckAnswer => ({
  summary: { title: CHECK_TITLE, caseNumber: "QAR-261228-0551" },
  start: 1,
});

/** 確認画面が開いている（購読先つき）。取得の関数は、呼ばれた順に answers を使い、呼ばれた回数を数える */
function openCheck(
  caseId: string,
  opened: number,
  answers: (() => Promise<CheckAnswer>)[],
) {
  let calls = 0;
  const observer = new QueryObserver<CheckAnswer>(client, {
    queryKey: checkKey(caseId, opened),
    queryFn: () => {
      const next = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (next === undefined) throw new Error("[UNIT_TEST]準備の誤り");
      return next();
    },
    retry: false,
    gcTime: 0,
  });
  const seen: (CheckAnswer | undefined)[] = [];
  stops.push(observer.subscribe((result) => seen.push(result.data)));
  return { observer, seen, calls: () => calls };
}

const showsTitle = (data: CheckAnswer | undefined) =>
  data?.summary.title === CHECK_TITLE;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("#551 N8 案件の片付けで、決定事項の共有の確かめ（件名・番号）を残さない", () => {
  it("#551 N8: 開いている確認画面の確かめは、片付けで表示中の値も捨て、取り直さない", async () => {
    const { observer, seen, calls } = openCheck(CASE, 1, [
      () => Promise.resolve(answer()),
    ]);
    await waitFor(() =>
      expect(showsTitle(observer.getCurrentResult().data)).toBe(true),
    );
    const before = seen.length;

    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();

    expect(seen.length).toBeGreaterThan(before);
    expect(showsTitle(observer.getCurrentResult().data)).toBe(false);
    expect(showsTitle(client.getQueryData(checkKey(CASE, 1)))).toBe(false);
    expect(calls()).toBe(1);
  });

  it("#551 N8: 部屋が分からない資格の喪失の片付けでも、開いている確認画面の値を捨てる", async () => {
    const { observer } = openCheck(CASE, 2, [() => Promise.resolve(answer())]);
    await waitFor(() =>
      expect(showsTitle(observer.getCurrentResult().data)).toBe(true),
    );

    await forgetCaseContent(client, USER, CASE, null);
    await settle();

    expect(showsTitle(observer.getCurrentResult().data)).toBe(false);
  });

  it("#551 N8: 取得中の確かめは取り消し、片付けの後に届いた答え（件名・番号）を書き戻さない", async () => {
    let resolve: (value: CheckAnswer) => void = () => undefined;
    const late = new Promise<CheckAnswer>((done) => {
      resolve = done;
    });
    const { observer, seen, calls } = openCheck(CASE, 3, [() => late]);
    await waitFor(() =>
      expect(client.isFetching({ queryKey: checkKey(CASE, 3) })).toBe(1),
    );

    await forgetArchivedCase(client, USER, CASE, ROOM);
    resolve(answer());
    await settle();
    await settle();

    expect(showsTitle(observer.getCurrentResult().data)).toBe(false);
    expect(seen.some(showsTitle)).toBe(false);
    expect(showsTitle(client.getQueryData(checkKey(CASE, 3)))).toBe(false);
    expect(calls()).toBe(1);
  });

  it("#551 N8: 開いていない回の確かめも、キャッシュから取り除く", async () => {
    client.setQueryData(checkKey(CASE, 4), answer());

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(client.getQueryData(checkKey(CASE, 4))).toBeUndefined();
  });

  it("#551 N8 対照: 別の案件の確かめは残し、取り直さない", async () => {
    const { observer, calls } = openCheck(OTHER_CASE, 5, [
      () => Promise.resolve(answer()),
    ]);
    await waitFor(() =>
      expect(showsTitle(observer.getCurrentResult().data)).toBe(true),
    );

    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();

    expect(showsTitle(observer.getCurrentResult().data)).toBe(true);
    expect(calls()).toBe(1);
  });

  it("#551 N8 対照: 失敗の答え（404）の確かめは、表示の状態を変えない（確認画面が中止を伝えるのに使う）", async () => {
    const notFound = { status: 404, code: "NOT_FOUND", message: "[UNIT_TEST]" };
    const { observer, calls } = openCheck(CASE, 6, [
      () => Promise.reject(notFound),
    ]);
    await waitFor(() =>
      expect(observer.getCurrentResult().status).toBe("error"),
    );

    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();

    expect(observer.getCurrentResult().status).toBe("error");
    expect(observer.getCurrentResult().error).toBe(notFound);
    expect(calls()).toBe(1);
  });
});
