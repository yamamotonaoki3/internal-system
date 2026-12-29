// #151：アーカイブの確定の後片付け（forgetArchivedCase）で、整理スペースのどの項目を「アーカイブされた」に書き換えるか。
// 書き換えるのは、取得できている（available）この案件そのものと、この部屋のメッセージ・ファイルだけ。
// 取得できない項目（削除済み・見られない）と、チャンネル・DM の項目は、そのまま残す。
// 取得が失敗した一覧を初期化するときも、ほかの Query は巻き込まない。データは架空（[UNIT_TEST]）。
// 本人の整理スペースは、同じ対象を1件までしか持たない（C-72）ため、1つの一覧の項目は対象ごとに別の ID にする。
// 期待は、呼び出しの前に、投入するものとは別のオブジェクトとして作る（投入したものの中身が書き換えられても、期待は変わらない）。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { forgetArchivedCase } from "./useCaseWrites";

const USER = "01JTESTMEMBER5510000000A01";
const CASE = "01JTESTCASE147A00000000551";
const ROOM = "01JTESTRM55100000000000001";
const CHANNEL = "01JTESTCHAN551000000000001";
const DM_ROOM = "01JTESTDM55100000000000001";
const MESSAGE = "01JTESTMSG5510000000000001";
const ATTACHMENT = "01JTESTATCH551000000000001";
// 取得できない（表示の内容・移動先なし）メッセージとファイル。この部屋のものかは、サーバーの応答からは分からない
const UNAVAILABLE_MESSAGE = "01JTESTMSG5510000000000002";
const UNAVAILABLE_ATTACHMENT = "01JTESTATCH551000000000002";
// キーは本番の関数を使わず、リテラルで独立に書く（["personal-space", "items", 利用者, フォルダ, ページ数]）
const ITEMS_KEY = ["personal-space", "items", USER, "none", 1];
const UNRELATED_KEY = ["test-551-unrelated"];

type Page = { items: PersonalItem[]; hasMore: boolean };

const base = (n: number) => ({
  itemId: `01JTESTPERS55100000000000${n}`,
  folderId: null,
  registeredAt: "2026-12-29T00:00:00.000Z",
});

const caseItem = (n: number): PersonalItem => ({
  ...base(n),
  targetId: CASE,
  targetType: "case",
  sourceStatus: "available",
  display: {
    caseNumber: "QZA-261229-0551",
    title: "[UNIT_TEST]551アーカイブする案件",
  },
  destination: { caseId: CASE },
});

const roomDisplay = {
  roomName: "[UNIT_TEST]551案件の部屋",
  roomKind: "case" as const,
};
const messageDestination = {
  roomId: ROOM,
  roomKind: "case" as const,
  messageId: MESSAGE,
  parentMessageId: null,
};

const messageItem = (n: number): PersonalItem => ({
  ...base(n),
  targetId: MESSAGE,
  targetType: "message",
  sourceStatus: "available",
  display: {
    ...roomDisplay,
    authorDisplayName: "testuser_551",
    createdAt: "2026-12-29T00:00:00.000Z",
    isReply: false,
    excerpt: "[UNIT_TEST]551案件の部屋の本文",
    hasBody: true,
    hasAttachments: true,
  },
  destination: messageDestination,
});

const fileItem = (n: number): PersonalItem => ({
  ...base(n),
  targetId: ATTACHMENT,
  targetType: "file",
  sourceStatus: "available",
  display: { ...roomDisplay, name: "[UNIT_TEST]551案件の部屋のファイル.txt" },
  destination: { ...messageDestination, attachmentId: ATTACHMENT },
});

const channelItem = (n: number): PersonalItem => ({
  ...base(n),
  targetId: CHANNEL,
  targetType: "channel",
  sourceStatus: "available",
  display: { name: "[UNIT_TEST]551チャンネル", visibility: "public" },
  destination: { channelId: CHANNEL },
});

const dmItem = (n: number): PersonalItem => ({
  ...base(n),
  targetId: DM_ROOM,
  targetType: "dm",
  sourceStatus: "available",
  display: { partnerDisplayName: "testuser_552", partnerRetired: false },
  destination: { roomId: DM_ROOM },
});

/** サーバーが取得できない項目に返す形（表示の内容・移動先なし） */
const unavailableItem = (
  n: number,
  targetType: PersonalItem["targetType"],
  targetId: string,
  sourceStatus: "deleted" | "inaccessible",
): PersonalItem => ({
  ...base(n),
  targetId,
  targetType,
  sourceStatus,
  display: null,
  destination: null,
});

const archived = (item: PersonalItem): PersonalItem => ({
  itemId: item.itemId,
  targetId: item.targetId,
  folderId: item.folderId,
  registeredAt: item.registeredAt,
  targetType: item.targetType,
  sourceStatus: "archived",
  display: null,
  destination: null,
});

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
});
afterEach(() => {
  client.clear();
});

const itemsNow = () => client.getQueryData<Page>(ITEMS_KEY)?.items;

describe("#151 アーカイブの確定で、整理スペースのこの案件・この部屋の項目だけを隠す", () => {
  it("#151: 取得できる案件は隠し、取得できない項目（見られないメッセージ・削除済みのファイル）は、状態を書き換えずに残す", async () => {
    const items = [
      caseItem(1),
      unavailableItem(2, "message", UNAVAILABLE_MESSAGE, "inaccessible"),
      unavailableItem(3, "file", UNAVAILABLE_ATTACHMENT, "deleted"),
    ];
    client.setQueryData<Page>(ITEMS_KEY, { items, hasMore: false });
    const expected = [
      archived(caseItem(1)),
      unavailableItem(2, "message", UNAVAILABLE_MESSAGE, "inaccessible"),
      unavailableItem(3, "file", UNAVAILABLE_ATTACHMENT, "deleted"),
    ];

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(itemsNow()).toEqual(expected);
  });

  it("#151: 削除済みのこの案件の項目は、状態を書き換えずに残す", async () => {
    client.setQueryData<Page>(ITEMS_KEY, {
      items: [unavailableItem(1, "case", CASE, "deleted")],
      hasMore: false,
    });
    const expected = [unavailableItem(1, "case", CASE, "deleted")];

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(itemsNow()).toEqual(expected);
  });

  it("#151: この部屋のメッセージ・ファイルは隠し、チャンネル・DM の項目は表示の内容ごと残す", async () => {
    const items = [messageItem(1), fileItem(2), channelItem(3), dmItem(4)];
    client.setQueryData<Page>(ITEMS_KEY, { items, hasMore: false });
    const expected = [
      archived(messageItem(1)),
      archived(fileItem(2)),
      channelItem(3),
      dmItem(4),
    ];

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(itemsNow()).toEqual(expected);
  });

  it("#151: 取り直しが失敗した一覧は初期の状態に戻すが、関係のない Query のデータは残す", async () => {
    await client.fetchQuery({
      queryKey: ITEMS_KEY,
      queryFn: () =>
        Promise.resolve<Page>({ items: [caseItem(1)], hasMore: false }),
    });
    await expect(
      client.fetchQuery({
        queryKey: ITEMS_KEY,
        queryFn: () => Promise.reject(new Error("[UNIT_TEST]取り直しの失敗")),
        staleTime: 0,
      }),
    ).rejects.toThrow("[UNIT_TEST]取り直しの失敗");
    expect(client.getQueryState(ITEMS_KEY)?.status).toBe("error");
    const unrelated = { note: "[UNIT_TEST]551関係のないデータ" };
    client.setQueryData(UNRELATED_KEY, unrelated);

    await forgetArchivedCase(client, USER, CASE, ROOM);

    expect(client.getQueryState(ITEMS_KEY)?.status).toBe("pending");
    expect(itemsNow()).toBeUndefined();
    expect(client.getQueryData(UNRELATED_KEY)).toEqual(unrelated);
  });
});
