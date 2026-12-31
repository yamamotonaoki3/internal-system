// #151（レビュー5回目 重大3・表K12）：アーカイブの確定の後片付け（forgetArchivedCase）で、整理スペースに古い件名・番号・リンクを残さない。
// 登録済みの案件（件名・案件番号・案件へのリンク）と、その部屋のメッセージ・ファイル（部屋の名前・抜粋・リンク）を、
// サーバーと同じく「アーカイブされた」（display・destination なし）にして、表示中の購読先にも知らせる。取得の途中の確定の前の内容も戻さない。
// 別の案件・別の部屋の項目は残す。実物の QueryClient と QueryObserver で確かめる。データは架空（[UNIT_TEST]）。
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { forgetArchivedCase } from "./useCaseWrites";

const USER = "01JTESTUSER5515000000000K12";
const CASE = "01JTESTCASE5515000000000K12";
const ROOM = "01JTESTROOM5515000000000K12";
const OTHER_CASE = "01JTESTCASE5515000000000K13";
const OTHER_ROOM = "01JTESTROOM5515000000000K13";
const TITLE = "[UNIT_TEST]5515アーカイブする案件";
const CASE_NUMBER = "C-5515";
const EXCERPT = "[UNIT_TEST]5515案件の部屋の本文";
const FILE_NAME = "[UNIT_TEST]5515案件の部屋のファイル.txt";
// キーは本番の関数を使わず、リテラルで独立に書く（["personal-space", "items", 利用者, フォルダ, ページ数]）
const ITEMS_KEY = ["personal-space", "items", USER, "none", 1];

type Page = { items: PersonalItem[]; hasMore: boolean };

const base = (n: number) => ({
  itemId: `01JTESTPITM55150000000K${String(n).padStart(3, "0")}`,
  folderId: null,
  registeredAt: "2026-12-17T00:00:00.000Z",
});

function caseItem(
  n: number,
  caseId: string,
  title: string,
  caseNumber: string,
): PersonalItem {
  return {
    ...base(n),
    targetId: caseId,
    targetType: "case",
    sourceStatus: "available",
    display: { caseNumber, title },
    destination: { caseId },
  };
}

const messageDestination = (roomId: string) => ({
  roomId,
  roomKind: "case" as const,
  messageId: "01JTESTMSG55150000000K12M01",
  parentMessageId: null,
});

function messageItem(n: number, roomId: string): PersonalItem {
  return {
    ...base(n),
    targetId: "01JTESTMSG55150000000K12M01",
    targetType: "message",
    sourceStatus: "available",
    display: {
      roomName: "[UNIT_TEST]5515案件の部屋",
      roomKind: "case",
      authorDisplayName: "testuser_5515",
      createdAt: "2026-12-17T00:00:00.000Z",
      isReply: false,
      excerpt: roomId === ROOM ? EXCERPT : "[UNIT_TEST]5515別の部屋の本文",
      hasBody: true,
      hasAttachments: false,
    },
    destination: messageDestination(roomId),
  };
}

function fileItem(n: number, roomId: string): PersonalItem {
  return {
    ...base(n),
    targetId: "01JTESTFILE5515000000K12F01",
    targetType: "file",
    sourceStatus: "available",
    display: {
      roomName: "[UNIT_TEST]5515案件の部屋",
      roomKind: "case",
      name: FILE_NAME,
    },
    destination: {
      ...messageDestination(roomId),
      attachmentId: "01JTESTFILE5515000000K12F01",
    },
  };
}

/** 確定の前の一覧：この案件・この部屋の3つと、別の案件・別の部屋の2つ */
const beforeArchive = (): Page => ({
  items: [
    caseItem(1, CASE, TITLE, CASE_NUMBER),
    messageItem(2, ROOM),
    fileItem(3, ROOM),
    caseItem(4, OTHER_CASE, "[UNIT_TEST]5515別の案件", "C-5516"),
    messageItem(5, OTHER_ROOM),
  ],
  hasMore: false,
});
/** 確定の後のサーバーの答え（この案件・この部屋の分はアーカイブされた） */
const afterArchive = (): Page => ({
  items: beforeArchive().items.map((item, index) =>
    index < 3
      ? {
          itemId: item.itemId,
          targetId: item.targetId,
          folderId: item.folderId,
          registeredAt: item.registeredAt,
          targetType: item.targetType,
          sourceStatus: "archived",
          display: null,
          destination: null,
        }
      : item,
  ),
  hasMore: false,
});

/** 古い件名・番号・本文・ファイル名・リンク先のどれかが見えるか */
function showsArchivedContent(page: Page | undefined): boolean {
  const text = JSON.stringify(page?.items ?? []);
  return (
    [TITLE, CASE_NUMBER, EXCERPT, FILE_NAME].some((word) =>
      text.includes(word),
    ) ||
    (page?.items ?? []).some((item) => {
      const destination = item.destination as {
        caseId?: string;
        roomId?: string;
      } | null;
      return destination?.caseId === CASE || destination?.roomId === ROOM;
    })
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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

/** 整理スペースを表示している（購読先つき）。取得の関数は、呼ばれた順に answers を使う */
function showPersonalSpace(answers: (() => Promise<Page>)[]) {
  let calls = 0;
  const observer = new QueryObserver<Page>(client, {
    queryKey: ITEMS_KEY,
    queryFn: () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      if (answer === undefined) throw new Error("[UNIT_TEST]準備の誤り");
      return answer();
    },
    staleTime: 0,
    gcTime: 0,
  });
  const seen: (Page | undefined)[] = [];
  stops.push(observer.subscribe((result) => seen.push(result.data)));
  return { observer, seen, calls: () => calls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("#151 レビュー5回目 重大3 K12 アーカイブの確定の後に、整理スペースに古い件名・番号・リンクを残さない", () => {
  it("#151 重大3 K12 (a): 表示中の登録済みの案件・メッセージ・ファイルは、確定ですぐにアーカイブされた表示になり、サーバーから取り直す。別の案件・部屋の項目は残す", async () => {
    const server = deferred<Page>();
    const { observer, seen, calls } = showPersonalSpace([
      () => Promise.resolve(beforeArchive()),
      () => server.promise,
    ]);
    await settle();
    expect(showsArchivedContent(observer.getCurrentResult().data)).toBe(true);
    const before = seen.length;
    await forgetArchivedCase(client, USER, CASE, ROOM);
    // 取り直しの応答を待たずに、購読先へ知らせている
    expect(seen.length).toBeGreaterThan(before);
    const now = observer.getCurrentResult().data;
    expect(showsArchivedContent(now)).toBe(false);
    expect(now?.items.slice(0, 3).map((item) => item.sourceStatus)).toEqual([
      "archived",
      "archived",
      "archived",
    ]);
    expect(now?.items.slice(3)).toEqual(beforeArchive().items.slice(3));
    expect(calls()).toBe(2);
    server.resolve(afterArchive());
    await settle();
    expect(observer.getCurrentResult().data).toEqual(afterArchive());
    expect(seen.slice(before).some(showsArchivedContent)).toBe(false);
  });

  it("#151 重大3 K12 (b): 初回の取得の途中に確定し、その後に確定の前の内容が届いても、件名・番号・リンクを表示しない", async () => {
    const first = deferred<Page>();
    const { observer, seen } = showPersonalSpace([
      () => first.promise,
      () => Promise.resolve(afterArchive()),
    ]);
    expect(client.isFetching({ queryKey: ITEMS_KEY })).toBe(1);
    await forgetArchivedCase(client, USER, CASE, ROOM);
    const after = seen.length;
    first.resolve(beforeArchive());
    await settle();
    await settle();
    expect(seen.slice(after).some(showsArchivedContent)).toBe(false);
    expect(observer.getCurrentResult().data).toEqual(afterArchive());
  });

  it("#151 重大3 K12 (c): 表示中の取り直しの途中に確定し、その後に確定の前の内容が届いても、件名・番号・リンクを表示しない", async () => {
    const refetch = deferred<Page>();
    const { observer, seen } = showPersonalSpace([
      () => Promise.resolve(beforeArchive()),
      () => refetch.promise,
      () => Promise.resolve(afterArchive()),
    ]);
    await settle();
    void observer.refetch();
    expect(client.isFetching({ queryKey: ITEMS_KEY })).toBe(1);
    await forgetArchivedCase(client, USER, CASE, ROOM);
    const after = seen.length;
    refetch.resolve(beforeArchive());
    await settle();
    await settle();
    expect(seen.slice(after).some(showsArchivedContent)).toBe(false);
    expect(observer.getCurrentResult().data).toEqual(afterArchive());
  });

  it("#151 重大3 K12 (d): 取り直しが失敗した状態の一覧（前の内容が残る）は、成功に書き換えず、初期の状態に戻して取り直す", async () => {
    const { observer, seen } = showPersonalSpace([
      () => Promise.resolve(beforeArchive()),
      () => Promise.reject(new Error("[UNIT_TEST]5515取り直しの失敗")),
      () => Promise.resolve(afterArchive()),
    ]);
    await settle();
    await observer.refetch();
    expect(client.getQueryState(ITEMS_KEY)?.status).toBe("error");
    const after = seen.length;
    await forgetArchivedCase(client, USER, CASE, ROOM);
    await settle();
    await settle();
    expect(seen.slice(after).some(showsArchivedContent)).toBe(false);
    expect(observer.getCurrentResult().data).toEqual(afterArchive());
  });
});
