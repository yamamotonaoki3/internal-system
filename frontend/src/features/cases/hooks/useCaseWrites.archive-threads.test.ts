// #151（レビュー5回目 重大2・表K3）：アーカイブの確定の後片付け（forgetArchivedCase）で、その部屋のスレッドの返信を戻さない。
// (a) 初回の取得の途中（まだデータが無く、部屋が分からない）の返信：確定の前の本文の応答が後から届いても、キャッシュにも購読先にも戻さない。
// (b) 取得済みで表示中の返信：キャッシュから外すだけでなく、購読先（画面）にも知らせ、前の本文を出し続けない。
// (c) 別の部屋の取得済みの返信：残し、取り直しもしない。
// 実物の QueryClient と QueryObserver で確かめる。サーバーの代わりに、取得の関数を手で保留する。データは架空（[UNIT_TEST]）。
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { message, reply } from "../../../test/message-handlers";
import { forgetArchivedCase } from "./useCaseWrites";

const USER = "01JTESTUSER5515000000000K31";
const CASE = "01JTESTCASE5515000000000K31";
const ROOM = "01JTESTROOM5515000000000K31";
const OTHER_ROOM = "01JTESTROOM5515000000000K32";
const OLD_BODY = "[UNIT_TEST]5515確定の前の返信";

const threadKey = (parentId: string) => ["messages", "thread", parentId];

function repliesData(parentId: string, roomId: string) {
  const parent = message(1, { id: parentId, roomId, replyCount: 1 });
  return {
    parent,
    replies: [reply(parent, 1, { body: OLD_BODY })],
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
    caseRoom: roomId === ROOM,
    caseId: roomId === ROOM ? CASE : null,
  };
}
type Replies = ReturnType<typeof repliesData>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** 確定の後の取り直しは、アーカイブされた部屋なので拒否される */
const archivedError = { status: 404, code: "NOT_FOUND", message: "archived" };

let client: QueryClient;
const stops: (() => void)[] = [];

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  client.clear();
});

/** 返信を表示している（購読先つき）。取得の関数は、呼ばれた順に answers を使う */
function showReplies(
  parentId: string,
  answers: (() => Promise<Replies>)[],
): { observer: QueryObserver<Replies>; seen: (Replies | undefined)[] } {
  let calls = 0;
  const observer = new QueryObserver<Replies>(client, {
    queryKey: threadKey(parentId),
    queryFn: () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (answer === undefined) throw new Error("[UNIT_TEST]準備の誤り");
      return answer();
    },
  });
  const seen: (Replies | undefined)[] = [];
  stops.push(observer.subscribe((result) => seen.push(result.data)));
  return { observer, seen };
}

const hasOldBody = (data: Replies | undefined) =>
  data?.replies.some((r) => r.body === OLD_BODY) ?? false;

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("#151 レビュー5回目 重大2 K3 アーカイブの確定の後に、その部屋の返信を戻さない", () => {
  it("#151 重大2 K3 (a): 初回の取得の途中に確定し、その後に確定の前の本文が届いても、キャッシュにも購読先にも戻らない", async () => {
    const PARENT = "01JTESTMSG55150000000K3P01";
    const first = deferred<Replies>();
    const { observer, seen } = showReplies(PARENT, [
      () => first.promise,
      () => Promise.reject(archivedError),
    ]);
    expect(client.isFetching({ queryKey: threadKey(PARENT) })).toBe(1);
    await forgetArchivedCase(client, USER, CASE, ROOM);
    const afterArchive = seen.length;
    first.resolve(repliesData(PARENT, ROOM));
    await settle();
    await settle();
    expect(hasOldBody(client.getQueryData<Replies>(threadKey(PARENT)))).toBe(
      false,
    );
    expect(hasOldBody(observer.getCurrentResult().data)).toBe(false);
    expect(seen.slice(afterArchive).some(hasOldBody)).toBe(false);
  });

  it("#151 重大2 K3 (b): 取得済みで表示中の返信は、確定で購読先にも知らせ、前の本文を出し続けない", async () => {
    const PARENT = "01JTESTMSG55150000000K3P02";
    const { observer, seen } = showReplies(PARENT, [
      () => Promise.resolve(repliesData(PARENT, ROOM)),
      () => Promise.reject(archivedError),
    ]);
    await settle();
    expect(hasOldBody(observer.getCurrentResult().data)).toBe(true);
    const before = seen.length;
    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();
    expect(seen.length).toBeGreaterThan(before);
    expect(hasOldBody(observer.getCurrentResult().data)).toBe(false);
    expect(hasOldBody(client.getQueryData<Replies>(threadKey(PARENT)))).toBe(
      false,
    );
  });

  it("#151 重大2 K3 (c): 別の部屋の取得済みの返信は残し、取り直しもしない", async () => {
    const PARENT = "01JTESTMSG55150000000K3P03";
    let fetches = 0;
    const { observer } = showReplies(PARENT, [
      () => {
        fetches += 1;
        return Promise.resolve(repliesData(PARENT, OTHER_ROOM));
      },
    ]);
    await settle();
    expect(fetches).toBe(1);
    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();
    expect(fetches).toBe(1);
    expect(hasOldBody(observer.getCurrentResult().data)).toBe(true);
    expect(client.getQueryData<Replies>(threadKey(PARENT))?.parent.roomId).toBe(
      OTHER_ROOM,
    );
  });
});
