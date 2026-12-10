import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { uploadedId } from "../../test/attachment-handlers";
import { caseId, outsiderSummary } from "../../test/case-handlers";
import {
  apiErrorResponse,
  message,
  reply,
  ROOM_ID,
} from "../../test/message-handlers";
import { reaction } from "../../test/reaction-handlers";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import { newClient, renderInApp, respondSelf } from "../../test/thread-harness";
import { installCaseAccessLossMonitor } from "../cases";
import type { RoomMessage } from "./api/message-api";
import { RoomMessages } from "./components/RoomMessages";
import { ThreadReplies } from "./components/ThreadReplies";
import { useDeleteAttachment } from "./hooks/useDeleteAttachment";
import { useEditMessage } from "./hooks/useEditMessage";
import { usePostMessage } from "./hooks/usePostMessage";
import { useToggleReaction } from "./hooks/useToggleReaction";
import type { ThreadRepliesData } from "./hooks/useThreadReplies";

const ATTACHMENT = {
  id: uploadedId(1),
  name: "[UNIT_TEST]添付.pdf",
  kind: "document",
  contentType: "application/pdf",
  size: 10,
} as const;
const PARENT = message(431, { replyCount: 1, attachments: [ATTACHMENT] });
const OTHER_POST = message(432, { replyCount: 3 });
const REPLY_BODY = "[UNIT_TEST]返信の本文";
const REPLY = reply(PARENT, 1, { body: REPLY_BODY });
const EDITED = "[UNIT_TEST]編集した本文";
const ERROR_TEXT = "[UNIT_TEST]取得に失敗しました";
const ROOM_PATH = `/api/rooms/${ROOM_ID}/messages`;
const THREAD_PATH = `/api/messages/${PARENT.id}/replies`;
const KEYS = {
  room: ["messages", "room", ROOM_ID],
  thread: ["messages", "thread", PARENT.id],
} as const;
const VIEWS = {
  room: { label: "部屋", hidden: "このチャンネルは表示できません" },
  thread: { label: "スレッド", hidden: "スレッドが見つかりません" },
} as const;
type Destination = keyof typeof VIEWS;
type Operation =
  | "editRoom"
  | "deleteAttachment"
  | "editReply"
  | "reactParent"
  | "reactReply"
  | "postReply";

const CASES = [
  { title: "W1 部屋の投稿の編集", destination: "room", operation: "editRoom" },
  {
    title: "W2 スレッドの親の添付の削除",
    destination: "thread",
    operation: "deleteAttachment",
  },
  { title: "W3 返信の編集", destination: "thread", operation: "editReply" },
  {
    title: "W4 部屋の親のリアクション",
    destination: "room",
    operation: "reactParent",
  },
  {
    title: "W5 スレッドの親のリアクション",
    destination: "thread",
    operation: "reactParent",
  },
  {
    title: "W6 返信のリアクション",
    destination: "thread",
    operation: "reactReply",
  },
  {
    title: "W7 返信後の部屋の返信件数",
    destination: "room",
    operation: "postReply",
  },
] as const satisfies readonly {
  title: string;
  destination: Destination;
  operation: Operation;
}[];

function OperationControl({ operation }: { operation: Operation }) {
  const editRoom = useEditMessage(ROOM_ID);
  const editReply = useEditMessage(ROOM_ID, PARENT.id);
  const deleteAttachment = useDeleteAttachment({
    roomId: ROOM_ID,
    messageId: PARENT.id,
    parentMessageId: null,
  });
  const reactParent = useToggleReaction({
    roomId: ROOM_ID,
    parentMessageId: null,
  });
  const reactReply = useToggleReaction({
    roomId: ROOM_ID,
    parentMessageId: PARENT.id,
  });
  const postReply = usePostMessage(ROOM_ID, PARENT.id);
  const mutation = {
    editRoom,
    editReply,
    deleteAttachment,
    reactParent,
    reactReply,
    postReply,
  }[operation];
  const run = {
    editRoom: () =>
      editRoom.mutate({ messageId: PARENT.id, body: EDITED, mentions: [] }),
    editReply: () =>
      editReply.mutate({ messageId: REPLY.id, body: EDITED, mentions: [] }),
    deleteAttachment: () => deleteAttachment.mutate(ATTACHMENT.id),
    reactParent: () =>
      reactParent.mutate({
        messageId: PARENT.id,
        kind: "emoji",
        value: "👍",
        reactedByMe: false,
      }),
    reactReply: () =>
      reactReply.mutate({
        messageId: REPLY.id,
        kind: "emoji",
        value: "👍",
        reactedByMe: false,
      }),
    postReply: () => postReply.mutate("[UNIT_TEST]新しい返信"),
  }[operation];
  return (
    <>
      <button type="button" onClick={run}>
        操作を送る
      </button>
      {mutation.isSuccess && <p>操作が成功しました</p>}
      {mutation.isError && <p>操作に失敗しました</p>}
    </>
  );
}

function holdOperation() {
  const arrived = vi.fn();
  const gate = deferred();
  onTestFinished(gate.release);
  server.use(
    http.patch("/api/messages/:id", async ({ params }) => {
      arrived();
      await gate.promise;
      return HttpResponse.json({
        id: params.id,
        body: EDITED,
        editedAt: "2026-12-03T00:00:00Z",
        mentions: [],
      });
    }),
    http.delete(`/api/attachments/${ATTACHMENT.id}`, async () => {
      arrived();
      await gate.promise;
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/messages/:id/reactions", async ({ params }) => {
      arrived();
      await gate.promise;
      return HttpResponse.json({
        messageId: params.id,
        reactions: [reaction("emoji", "👍", { mine: true })],
      });
    }),
    http.post(THREAD_PATH, async () => {
      arrived();
      await gate.promise;
      return HttpResponse.json(
        {
          id: reply(PARENT, 2).id,
          parentMessageId: PARENT.id,
          createdAt: REPLY.createdAt,
        },
        { status: 201 },
      );
    }),
  );
  return {
    async send(times = 1) {
      fireEvent.click(screen.getByRole("button", { name: "操作を送る" }));
      await waitFor(() => expect(arrived).toHaveBeenCalledTimes(times));
    },
    async finish() {
      gate.release();
      await screen.findByText("操作が成功しました");
      expect(screen.queryByText("操作に失敗しました")).toBeNull();
    },
  };
}

function respondToReads(caseId: string | null) {
  const replyPage = {
    parent: PARENT,
    replyBlockedReason: null,
    joined: true,
    roomWritable: true,
    caseRoom: caseId !== null,
    caseId,
  };
  const reads = {
    room: { count: 0, status: 200 },
    thread: { count: 0, status: 200 },
  };
  server.use(
    http.get(ROOM_PATH, ({ request }) => {
      reads.room.count += 1;
      if (reads.room.status !== 200)
        return apiErrorResponse(reads.room.status, "TEST_ERROR", ERROR_TEXT);
      const after = new URL(request.url).searchParams.has("after");
      return HttpResponse.json({
        items: after ? [] : [OTHER_POST, PARENT],
        nextCursor: null,
        hasMore: false,
      });
    }),
    http.get(THREAD_PATH, ({ request }) => {
      reads.thread.count += 1;
      if (reads.thread.status !== 200)
        return apiErrorResponse(reads.thread.status, "TEST_ERROR", ERROR_TEXT);
      const after = new URL(request.url).searchParams.has("after");
      return HttpResponse.json({
        ...replyPage,
        items: after ? [] : [REPLY],
        nextCursor: null,
        hasMore: false,
      });
    }),
  );
  return reads;
}

const area = (destination: Destination) =>
  within(screen.getByRole("region", { name: VIEWS[destination].label }));
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function setup(
  operation: Operation,
  destinations: readonly Destination[],
  options: { client?: QueryClient; caseId?: string } = {},
) {
  respondSelf();
  const reads = respondToReads(options.caseId ?? null);
  const action = holdOperation();
  const { client } = renderInApp(
    <>
      {destinations.includes("room") && (
        <section aria-label="部屋">
          <RoomMessages
            roomId={ROOM_ID}
            canPost
            joined
            canModifyOwn
            onOpenThread={vi.fn()}
          />
        </section>
      )}
      {destinations.includes("thread") && (
        <section aria-label="スレッド">
          <ThreadReplies parentMessageId={PARENT.id} />
        </section>
      )}
      <OperationControl operation={operation} />
    </>,
    { client: options.client, fakeTimers: true },
  );
  for (const destination of destinations) {
    await area(destination).findByText(PARENT.body);
    expect(reads[destination].count).toBe(1);
  }
  return { client, reads, action };
}

function expectHidden(destination: Destination) {
  const view = area(destination);
  expect(view.getByText(VIEWS[destination].hidden)).toBeTruthy();
  expect(view.queryByText(PARENT.body)).toBeNull();
  expect(view.queryByText(REPLY_BODY)).toBeNull();
  expect(view.queryByRole("link", { name: ATTACHMENT.name })).toBeNull();
  expect(view.queryByRole("log")).toBeNull();
  expect(view.queryByRole("textbox")).toBeNull();
}

async function expectReadError(
  client: QueryClient,
  destination: Destination,
  status: number,
) {
  const view = area(destination);
  await view.findByText(
    status === 404 ? VIEWS[destination].hidden : ERROR_TEXT,
  );
  const state = client.getQueryState(KEYS[destination]);
  expect(state).toMatchObject({ status: "error", error: { status } });
  if (status === 500) expect(state?.data).toBeUndefined();
  else expect(state?.data).toBeDefined();
  if (status === 404) expectHidden(destination);
  return state;
}

function expectSameError(
  client: QueryClient,
  destination: Destination,
  before: ReturnType<QueryClient["getQueryState"]>,
) {
  const state = client.getQueryState(KEYS[destination]);
  expect(state?.status).toBe("error");
  expect(state?.error).toBe(before?.error);
  expect(state?.data).toBe(before?.data);
  expect(state?.dataUpdatedAt).toBe(before?.dataUpdatedAt);
  expect(state?.dataUpdateCount).toBe(before?.dataUpdateCount);
}

function expectApplied(
  client: QueryClient,
  destination: Destination,
  operation: Operation,
) {
  const view = area(destination);
  expect(client.getQueryState(KEYS[destination])?.status).toBe("success");
  if (operation === "editRoom" || operation === "editReply") {
    expect(view.getByText(EDITED)).toBeTruthy();
  } else if (operation === "deleteAttachment") {
    expect(view.queryByRole("link", { name: ATTACHMENT.name })).toBeNull();
  } else if (operation === "postReply") {
    expect(view.getByRole("button", { name: /返信 2 件/ })).toBeTruthy();
    expect(view.getByRole("button", { name: /返信 3 件/ })).toBeTruthy();
  } else {
    const thread = client.getQueryData<ThreadRepliesData>(KEYS.thread);
    const messages = client.getQueryData<RoomMessage[]>(KEYS.room);
    const target =
      operation === "reactReply"
        ? thread?.replies[0]
        : destination === "thread"
          ? thread?.parent
          : messages?.[0];
    expect(target?.reactions).toEqual([
      expect.objectContaining({ value: "👍", count: 1, reactedByMe: true }),
    ]);
    expect(view.getByText("👍 1")).toBeTruthy();
  }
}

beforeEach(() =>
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    now: new Date("2026-12-03T00:00:00Z"),
  }),
);
afterEach(() => vi.useRealTimers());

it("#431 AC-3: 返信先の部屋の問い合わせにデータがなければ、返信成功後に件数を作らない", async () => {
  const client = newClient();
  client.getQueryCache().build(client, { queryKey: KEYS.room });
  const before = client.getQueryState(KEYS.room);
  expect(before?.status).toBe("pending");
  const { action } = await setup("postReply", [], { client });
  await action.send();
  await action.finish();
  expect(client.getQueryState(KEYS.room)).toBe(before);
});

it.each(CASES)(
  "#431 AC-3: $title は取り消し直後に次の取得が始まっても、正常なデータに反映する",
  async ({ operation, destination }) => {
    const { client, action } = await setup(operation, [destination]);
    const queryKey = KEYS[destination];
    const otherKey = ["testuser_431", "別の取得"];
    const otherResponse = deferred();
    const other = client
      .fetchQuery({
        queryKey: otherKey,
        queryFn: async () => {
          await otherResponse.promise;
          return "[UNIT_TEST]別の取得の結果";
        },
      })
      .then(
        () => "success",
        () => "cancelled",
      );
    const nextResponse = deferred();
    let next: Promise<unknown> | undefined;
    const cancel = client.cancelQueries.bind(client);
    // 取り消しの完了と操作結果の反映の間に、次の取得が始まる順序に固定する。
    const cancellation = vi
      .spyOn(client, "cancelQueries")
      .mockImplementation(async (filters, options) => {
        await cancel(filters, options);
        if (filters?.queryKey?.[1] === destination) {
          next = client.fetchQuery({
            queryKey,
            queryFn: async () => {
              await nextResponse.promise;
              return client.getQueryData(queryKey);
            },
          });
        }
      });
    try {
      await action.send();
      await action.finish();
      expect(client.getQueryState(queryKey)).toMatchObject({
        status: "success",
        fetchStatus: "fetching",
      });
      expect(client.getQueryState(otherKey)?.fetchStatus).toBe("fetching");
      expectApplied(client, destination, operation);
    } finally {
      cancellation.mockRestore();
      otherResponse.release();
      nextResponse.release();
      await next;
      await expect(other).resolves.toBe("success");
    }
  },
);

it.each(CASES)(
  "#431 AC-1・AC-2: $title の処理が終わっても取得の404を保つ",
  async ({ operation, destination }) => {
    const { client, reads, action } = await setup(
      operation,
      operation === "reactParent" ? ["room", "thread"] : [destination],
    );
    await action.send();
    reads[destination].status = 404;
    await advance(2000);
    const before = await expectReadError(client, destination, 404);
    const count = reads[destination].count;
    expect(count).toBe(2);
    await action.finish();
    expectSameError(client, destination, before);
    expectHidden(destination);
    if (operation === "reactParent")
      expectApplied(
        client,
        destination === "room" ? "thread" : "room",
        operation,
      );
    await advance(6000);
    expect(reads[destination].count).toBe(count);
    expectHidden(destination);
  },
);

it.each(CASES)(
  "#431 AC-2・AC-3: $title は取得が正常なら反映され、その後の404で隠れる",
  async ({ operation, destination }) => {
    const { client, reads, action } = await setup(operation, [destination]);
    if (operation === "deleteAttachment")
      expect(
        area(destination).getByRole("link", { name: ATTACHMENT.name }),
      ).toBeTruthy();
    await action.send();
    await action.finish();
    expectApplied(client, destination, operation);
    reads[destination].status = 404;
    await advance(2000);
    await expectReadError(client, destination, 404);
    const count = reads[destination].count;
    expect(count).toBe(2);
    await advance(6000);
    expect(reads[destination].count).toBe(count);
  },
);

it.each([CASES[0], CASES[2]])(
  "#431 AC-1・AC-2: $title の処理が終わっても取得の403を保つ",
  async ({ operation, destination }) => {
    const { client, reads, action } = await setup(operation, [destination]);
    await action.send();
    reads[destination].status = 403;
    await advance(2000);
    const before = await expectReadError(client, destination, 403);
    await action.finish();
    expectSameError(client, destination, before);
    expect(area(destination).getByRole("alert").textContent).toContain(
      ERROR_TEXT,
    );
    await advance(6000);
    expect(reads[destination].count).toBe(2);
  },
);

it.each([CASES[0], CASES[3], CASES[6]])(
  "#431 AC-1・AC-3: $title は取得の500の間は抑止され、取得の回復後の操作は反映される",
  async ({ operation, destination }) => {
    const { client, reads, action } = await setup(operation, [destination]);
    await action.send();
    reads[destination].status = 500;
    await advance(2000);
    const before = await expectReadError(client, destination, 500);
    await action.finish();
    expectSameError(client, destination, before);
    expect(area(destination).getByRole("alert").textContent).toContain(
      ERROR_TEXT,
    );

    reads[destination].status = 200;
    await advance(2000);
    await waitFor(() =>
      expect(client.getQueryState(KEYS[destination])).toMatchObject({
        status: "success",
        error: null,
      }),
    );
    await waitFor(() =>
      expect(area(destination).queryByRole("alert")).toBeNull(),
    );
    expect(reads[destination].count).toBe(3);
    await action.send(2);
    await action.finish();
    expectApplied(client, destination, operation);
  },
);

it.each([
  {
    title: "P-01 返信の編集が後",
    operation: "editReply",
    destinations: ["thread"],
    actionFirst: false,
  },
  {
    title: "P-02 親のリアクションが後",
    operation: "reactParent",
    destinations: ["room", "thread"],
    actionFirst: false,
  },
  {
    title: "P-03 返信の編集が先",
    operation: "editReply",
    destinations: ["thread"],
    actionFirst: true,
  },
] as const)(
  "#431 AC-1・AC-2・AC-3: $title でも案件の資格を確かめる間は取得のエラーを保つ",
  async ({ operation, destinations, actionFirst }) => {
    const client = newClient();
    onTestFinished(installCaseAccessLossMonitor(client));
    const summary = deferred();
    onTestFinished(summary.release);
    const requested = vi.fn();
    server.use(
      http.get(`/api/cases/${caseId(431)}`, async () => {
        requested();
        await summary.promise;
        return HttpResponse.json(outsiderSummary(431));
      }),
    );
    const { reads, action } = await setup(operation, destinations, {
      client,
      caseId: caseId(431),
    });
    await action.send();
    if (actionFirst) {
      await action.finish();
      expectApplied(client, "thread", operation);
    }
    for (const destination of destinations) reads[destination].status = 404;
    await advance(2000);
    await waitFor(() => expect(requested).toHaveBeenCalledTimes(1));
    const states = await Promise.all(
      destinations.map(async (destination) => ({
        destination,
        before: await expectReadError(client, destination, 404),
      })),
    );
    if (!actionFirst) await action.finish();
    await advance(6000);
    for (const { destination, before } of states) {
      expectSameError(client, destination, before);
      expectHidden(destination);
      expect(reads[destination].count).toBe(2);
    }
    expect(requested).toHaveBeenCalledTimes(1);
    summary.release();
    await waitFor(() => {
      for (const destination of destinations)
        expect(client.getQueryState(KEYS[destination])).toBeUndefined();
    });
    expect(requested).toHaveBeenCalledTimes(1);
  },
);
