import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { message, reply } from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { newClient, SELF } from "../../../test/thread-harness";
import { authKeys, type SessionInfo } from "../../auth";
import { messageKeys } from "../api/query-keys";
import {
  markThreadParentDeletedForSession,
  replaceMessageForSession,
  toDeletedAnnouncementMessage,
} from "./announcement-cache";
import { refetchTargetMessage } from "./refetch-target-message";
import { captureSession } from "./replace-message-reactions";
import type { ThreadRepliesData } from "./useThreadReplies";

const parent = message(482);
const oldest = reply(parent, 1);
const latest = reply(parent, 2);
const deleted = { ...parent, deleted: true, body: null };
const target = {
  messageId: parent.id,
  roomId: parent.roomId,
  parentMessageId: null,
};
const roomKey = messageKeys.room(parent.roomId);
const threadKey = messageKeys.thread(parent.id);
const thread: ThreadRepliesData = {
  parent,
  replies: [oldest, latest],
  olderCursor: "開いていたページ",
  joined: true,
  roomWritable: true,
  replyBlockedReason: null,
  caseRoom: false,
  caseId: null,
};

function prepare() {
  const client = newClient();
  client.setQueryData(roomKey, [parent]);
  client.setQueryData(threadKey, thread);
  const session = captureSession(client);
  const changeUser = () =>
    client.setQueryData<SessionInfo>(authKeys.session, {
      user: { ...SELF, id: "testuser_480_other" },
      permissions: [],
      mustChangePassword: false,
      reauthenticatedAt: null,
    });
  return { client, session, changeUser };
}

function page(
  items: typeof thread.replies,
  nextCursor: string | null,
  root = parent,
) {
  return HttpResponse.json({
    parent: root,
    items,
    nextCursor,
    hasMore: nextCursor !== null,
    joined: true,
    roomWritable: true,
    replyBlockedReason: null,
    caseRoom: false,
    caseId: null,
  });
}

it.each(["parent", "reply", "check"] as const)(
  "#480 7-2 AC-3: cancelQueries の待ちの間に利用者が替わると %s を書かない",
  async (operation) => {
    const { client, session, changeUser } = prepare();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cancel = vi.spyOn(client, "cancelQueries").mockReturnValue(held);
    server.use(
      http.get("/api/messages/:messageId/replies", () =>
        HttpResponse.json({
          parent: deleted,
          items: [],
          nextCursor: null,
          hasMore: false,
          joined: true,
          roomWritable: true,
          replyBlockedReason: "deleted_parent",
          caseRoom: false,
          caseId: null,
        }),
      ),
    );
    try {
      const pending =
        operation === "parent"
          ? markThreadParentDeletedForSession(client, target, session)
          : operation === "reply"
            ? replaceMessageForSession(
                client,
                { ...target, messageId: oldest.id, parentMessageId: parent.id },
                session,
                (row) => ({ ...row, deleted: true, body: null }),
              )
            : refetchTargetMessage(
                client,
                target,
                session,
                new AbortController().signal,
              );
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
      changeUser();
      release();
      await pending;
      expect(client.getQueryData(roomKey)).toEqual([parent]);
      expect(client.getQueryData(threadKey)).toEqual(thread);
    } finally {
      release();
      cancel.mockRestore();
    }
  },
);

it("#480 7-2 AC-3: 初回取得より古い返信を探し、開いていたページとほかの返信を保つ", async () => {
  const { client, session } = prepare();
  const removed = { ...oldest, deleted: true, body: null };
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) =>
      new URL(request.url).searchParams.has("cursor")
        ? page([removed], null)
        : page([latest], "古い返信"),
    ),
  );
  const result = await refetchTargetMessage(
    client,
    { ...target, messageId: oldest.id, parentMessageId: parent.id },
    session,
    new AbortController().signal,
  );
  expect(result).toMatchObject({ id: oldest.id, deleted: true });
  expect(client.getQueryData(threadKey)).toEqual({
    ...thread,
    replies: [removed, latest],
  });
  expect(client.getQueryData(roomKey)).toEqual([parent]);
});

it("#480 7-2 AC-3: 利用者が替わったキャッシュでは対象の確認を始めない", async () => {
  const { client, session, changeUser } = prepare();
  const request = vi.fn(() => page([], null));
  server.use(http.get("/api/messages/:messageId/replies", request));
  changeUser();
  expect(
    await refetchTargetMessage(
      client,
      target,
      session,
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("#480 7-2 AC-3: 反映する前に利用者が替わっていれば、その利用者の取得を止めない", async () => {
  const { client, session, changeUser } = prepare();
  changeUser();
  const cancel = vi.spyOn(client, "cancelQueries");
  await markThreadParentDeletedForSession(client, target, session);
  expect(cancel).not.toHaveBeenCalled();
  expect(client.getQueryData(roomKey)).toEqual([parent]);
  expect(client.getQueryData(threadKey)).toEqual(thread);
});

it.each(["parent", "reply"] as const)(
  "#480 7-2 AC-3: %s の削除だけに関係する取得を取り消す",
  async (kind) => {
    const { client, session } = prepare();
    const cancel = vi.spyOn(client, "cancelQueries");
    const roomUpdateCount = client.getQueryState(roomKey)?.dataUpdateCount;
    if (kind === "parent") {
      await markThreadParentDeletedForSession(client, target, session);
      expect(cancel.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
        threadKey,
        roomKey,
      ]);
    } else {
      await replaceMessageForSession(
        client,
        { ...target, messageId: oldest.id, parentMessageId: parent.id },
        session,
        toDeletedAnnouncementMessage,
      );
      expect(cancel.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
        threadKey,
      ]);
      expect(client.getQueryState(roomKey)?.dataUpdateCount).toBe(
        roomUpdateCount,
      );
    }
  },
);

it("#480 7-2 AC-3: 削除を反映しても確定済みの一覧取得エラーを保つ", async () => {
  const { client, session } = prepare();
  const denied = new Error("一覧を取得できませんでした");
  await expect(
    client.fetchQuery({
      queryKey: roomKey,
      queryFn: () => Promise.reject(denied),
    }),
  ).rejects.toBe(denied);
  await markThreadParentDeletedForSession(client, target, session);
  expect(client.getQueryState(roomKey)).toMatchObject({
    status: "error",
    error: denied,
    data: [{ id: parent.id, deleted: true, body: null }],
  });
  expect(client.getQueryData(threadKey)).toMatchObject({
    parent: { deleted: true },
    replyBlockedReason: "deleted_parent",
  });
});

it("#480 7-2 AC-3: 削除した行から本文と添付とリアクションを取り除き、ほかの行は保つ", async () => {
  const { client, session } = prepare();
  const withContent = {
    ...parent,
    editedAt: "2026-12-08T04:00:00.000Z",
    mentions: [{ userId: SELF.id, start: 0, end: 1 }],
    reactions: [
      {
        kind: "emoji" as const,
        value: "👍",
        users: [{ ...SELF, isActive: true }],
        count: 1,
        reactedByMe: true,
      },
    ],
    attachments: [
      {
        id: "sample",
        name: "test.txt",
        kind: "document" as const,
        contentType: "text/plain",
        size: 12,
      },
    ],
  };
  const neighbour = message(483);
  client.setQueryData(roomKey, [withContent, neighbour]);
  client.setQueryData(threadKey, { ...thread, parent: withContent });
  await markThreadParentDeletedForSession(client, target, session);
  const expected = {
    ...withContent,
    deleted: true,
    body: null,
    editedAt: null,
    mentions: [],
    reactions: [],
    attachments: [],
  };
  expect(client.getQueryData(roomKey)).toEqual([expected, neighbour]);
  expect(client.getQueryData(threadKey)).toEqual({
    ...thread,
    parent: expected,
    replyBlockedReason: "deleted_parent",
  });
});

it("#480 7-2 AC-3: 返信を20ページまで探して見つからなければ行を保つ", async () => {
  const { client, session } = prepare();
  const request = vi.fn((url: string) => {
    const cursor = new URL(url).searchParams.get("cursor");
    return page([latest], String(Number(cursor) + 1));
  });
  server.use(
    http.get("/api/messages/:messageId/replies", (info) =>
      request(info.request.url),
    ),
  );
  expect(
    await refetchTargetMessage(
      client,
      { ...target, messageId: oldest.id, parentMessageId: parent.id },
      session,
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(request).toHaveBeenCalledTimes(20);
  expect(client.getQueryData(threadKey)).toEqual(thread);
});
