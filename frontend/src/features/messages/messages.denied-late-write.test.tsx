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
  continueEditing,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import {
  apiErrorResponse,
  message,
  reply,
  ROOM_ID,
} from "../../test/message-handlers";
import { reaction } from "../../test/reaction-handlers";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import {
  newClient,
  renderInApp,
  respondSelf,
  SELF,
} from "../../test/thread-harness";
import { installCaseAccessLossMonitor } from "../cases";
import { authKeys } from "../auth";
import type { RoomMessage } from "./api/message-api";
import { RoomMessages } from "./components/RoomMessages";
import { ThreadReplies } from "./components/ThreadReplies";
import { replaceRoomMessage } from "./hooks/replace-room-message";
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
  { caseThread = false } = {},
) {
  const view = area(destination);
  // #505 C-240-5: 案件でないスレッドは、拒否（403・404）で問い合わせごと捨てて「見つかりません」を出す
  const discarded = destination === "thread" && status !== 500 && !caseThread;
  await view.findByText(
    status === 404 || discarded ? VIEWS[destination].hidden : ERROR_TEXT,
  );
  const state = client.getQueryState(KEYS[destination]);
  if (discarded) {
    expect(state).toBeUndefined();
  } else {
    expect(state).toMatchObject({ status: "error", error: { status } });
    if (status === 500) expect(state?.data).toBeUndefined();
    else expect(state?.data).toBeDefined();
  }
  if (status === 404 || discarded) expectHidden(destination);
  return state;
}

function expectSameError(
  client: QueryClient,
  destination: Destination,
  before: ReturnType<QueryClient["getQueryState"]>,
) {
  const state = client.getQueryState(KEYS[destination]);
  // 捨てた問い合わせは、遅れた書き込みで作り直さない
  if (before === undefined) {
    expect(state).toBeUndefined();
    return;
  }
  expect(state?.status).toBe("error");
  expect(state?.error).toBe(before.error);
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

it("#505 レビュー1: 取得の失敗と編集完了が重なっても、旧本文と添付を戻さず最新から取り直す", async () => {
  const { client, reads } = await setup("editRoom", ["room"]);
  const filter = { queryKey: KEYS.room, exact: true };
  const query = client.getQueryCache().find(filter);
  const afters: (string | null)[] = [];
  const fresh = message(433);
  server.use(
    http.get(ROOM_PATH, ({ request }) => {
      afters.push(new URL(request.url).searchParams.get("after"));
      return reads.room.status === 500
        ? apiErrorResponse(500, "TEST_ERROR", ERROR_TEXT)
        : HttpResponse.json({
            items: [fresh],
            nextCursor: null,
            hasMore: false,
          });
    }),
  );
  let edit: Promise<void> | undefined;
  const cacheAfterDiscard: unknown[] = [];
  const stop = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.query !== query) return;
    const data = event.query.state.data;
    if (edit !== undefined || cacheAfterDiscard.length > 0) {
      if (data !== undefined) cacheAfterDiscard.push(data);
      return;
    }
    if (data !== undefined) return;
    // 完了した編集の処理を、失敗した取得が初めてデータを捨てた通知に重ねる。
    cacheAfterDiscard.push(data);
    edit = replaceRoomMessage(client, ROOM_ID, PARENT.id, (post) => ({
      ...post,
      body: EDITED,
    }));
  });
  try {
    reads.room.status = 500;
    await act(() => client.refetchQueries(filter));
    await act(async () => edit);
    expect(edit).toBeDefined();
    expect(cacheAfterDiscard).toEqual([undefined]);
    await expectReadError(client, "room", 500);
    expect(area("room").queryByText(PARENT.body)).toBeNull();
    expect(area("room").queryByText(EDITED)).toBeNull();
    expect(
      area("room").queryByRole("link", { name: ATTACHMENT.name }),
    ).toBeNull();
  } finally {
    stop();
  }
  reads.room.status = 200;
  await act(() => client.refetchQueries(filter));
  await area("room").findByText(fresh.body);
  expect(afters).toEqual([OTHER_POST.id, null]);
});

it.each([
  ["部屋", "room", "拒否"],
  ["スレッド", "thread", "利用者の切り替え"],
] as const)(
  "#505 レビュー3: %s の本人の編集は 500 と回復の間も残り、%s の %s で破棄される",
  async (_view, destination, closeBy) => {
    const reads = respondToReads(null);
    const isRoom = destination === "room";
    const { client, user, router } = renderLeaveGuard(
      isRoom ? (
        <RoomMessages roomId={ROOM_ID} canPost joined canModifyOwn />
      ) : (
        <ThreadReplies parentMessageId={PARENT.id} />
      ),
      isRoom ? "/form" : `/form?thread=${PARENT.id}`,
    );
    act(() => {
      client.setQueryData(authKeys.session, {
        user: SELF,
        permissions: [],
        mustChangePassword: false,
      });
    });
    const original = isRoom ? PARENT.body : REPLY_BODY;
    const editing = () =>
      screen.queryByRole("textbox", { name: "メッセージの編集" });
    const editPost = async () => {
      const row = (await screen.findByText(original)).closest("li");
      if (row === null) throw new Error("投稿の行がありません");
      await user.click(within(row).getByRole("button", { name: "編集" }));
      return screen.getByRole("textbox", { name: "メッセージの編集" });
    };
    const draft = await editPost();
    fireEvent.change(draft, { target: { value: EDITED } });
    const refresh = () =>
      client.refetchQueries({ queryKey: KEYS[destination], exact: true });
    reads[destination].status = 500;
    await act(refresh);
    await screen.findByText(ERROR_TEXT);
    expect(screen.queryByText(original)).toBeNull();
    expect(screen.queryByRole("link", { name: ATTACHMENT.name })).toBeNull();
    expect(editing()).toBe(draft);
    expect(draft).toHaveProperty("value", EDITED);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled,
    ).toBe(true);
    await user.click(leaveLink());
    await user.click(await continueEditing());
    expect(editing()).toBe(draft);
    expect(router.state.location.pathname).toBe("/form");

    reads[destination].status = 200;
    await act(refresh);
    await screen.findByRole("log");
    expect(editing()).toBe(draft);
    expect(draft).toHaveProperty("value", EDITED);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled,
    ).toBe(false);

    reads[destination].status = 500;
    await act(refresh);
    await screen.findByText(ERROR_TEXT);
    if (closeBy === "拒否") {
      reads[destination].status = 404;
      await act(refresh);
      await screen.findByText(VIEWS[destination].hidden);
    } else {
      act(() => {
        client.setQueryData(authKeys.session, {
          user: { ...SELF, id: "01JTESTUSER000000000000002" },
          permissions: [],
          mustChangePassword: false,
        });
      });
    }
    await waitFor(() => expect(editing()).toBeNull());
    expect(screen.queryByDisplayValue(EDITED)).toBeNull();
  },
);

it("#505 レビュー3: 編集を開いただけの本文は取得が失敗したときに表示しない", async () => {
  const reads = respondToReads(null);
  const { client, user } = renderInApp(
    <RoomMessages roomId={ROOM_ID} joined canPost canModifyOwn />,
    { fakeTimers: true },
  );
  const row = (await screen.findByText(PARENT.body)).closest("li");
  if (row === null) throw new Error("投稿の行がありません");
  await user.click(within(row).getByRole("button", { name: "編集" }));
  expect(screen.getByDisplayValue(PARENT.body)).toBeTruthy();
  reads.room.status = 500;
  await act(() => client.refetchQueries({ queryKey: KEYS.room }));
  await screen.findByText(ERROR_TEXT);
  expect(screen.queryByDisplayValue(PARENT.body)).toBeNull();
  expect(screen.queryByText(PARENT.body)).toBeNull();
  const updated = "[UNIT_TEST]取り直した本人の投稿";
  server.use(
    http.get(ROOM_PATH, () =>
      HttpResponse.json({
        items: [{ ...PARENT, body: updated }],
        nextCursor: null,
        hasMore: false,
      }),
    ),
  );
  await act(() => client.refetchQueries({ queryKey: KEYS.room }));
  await screen.findByText(updated);
  expect(screen.queryByDisplayValue(PARENT.body)).toBeNull();
});

it("#505 レビュー3: 初めて利用者が確定しても既存の投稿の行を作り直さない", async () => {
  respondToReads(null);
  const client = newClient(false);
  renderInApp(<RoomMessages roomId={ROOM_ID} joined canPost canModifyOwn />, {
    client,
    fakeTimers: true,
  });
  const row = (await screen.findByText(PARENT.body)).closest("li");
  if (row === null) throw new Error("投稿の行がありません");
  expect(within(row).queryByRole("button", { name: "編集" })).toBeNull();
  act(() => {
    client.setQueryData(authKeys.session, {
      user: SELF,
      permissions: [],
      mustChangePassword: false,
    });
  });
  const current = (await screen.findByText(PARENT.body)).closest("li");
  expect(current).toBe(row);
  expect(within(row).getByRole("button", { name: "編集" })).toBeTruthy();
});

it("#505 レビュー3: 同じ投稿 ID の行が別の利用者の表示に替わっても入力を引き継がない", async () => {
  respondToReads(null);
  const { client, user } = renderInApp(
    <RoomMessages roomId={ROOM_ID} joined canPost canModifyOwn />,
    { fakeTimers: true },
  );
  const row = (await screen.findByText(PARENT.body)).closest("li");
  if (row === null) throw new Error("投稿の行がありません");
  await user.click(within(row).getByRole("button", { name: "編集" }));
  fireEvent.change(screen.getByRole("textbox", { name: "メッセージの編集" }), {
    target: { value: EDITED },
  });
  const nextUser = { ...SELF, id: "01JTESTUSER000000000000002" };
  const nextBody = "[UNIT_TEST_505]切り替え先の本文";
  act(() => {
    client.setQueryData(authKeys.session, {
      user: nextUser,
      permissions: [],
      mustChangePassword: false,
    });
    client.setQueryData(KEYS.room, [
      {
        ...PARENT,
        body: nextBody,
        author: { ...PARENT.author, ...nextUser },
        attachments: [],
      },
    ]);
  });
  await screen.findByText(nextBody);
  expect(
    screen.queryByRole("textbox", { name: "メッセージの編集" }),
  ).toBeNull();
  expect(screen.queryByRole("link", { name: ATTACHMENT.name })).toBeNull();
});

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

it("#505 レビュー2回目・2: 同じ投稿の保存の後着で新しい編集の入力と離脱確認を消さない", async () => {
  const reads = respondToReads(null);
  const saving = deferred();
  let patchCount = 0;
  server.use(
    http.patch(`/api/messages/${PARENT.id}`, async () => {
      patchCount += 1;
      await saving.promise;
      return HttpResponse.json({
        id: PARENT.id,
        body: EDITED,
        editedAt: PARENT.createdAt,
        mentions: [],
      });
    }),
  );
  const { client, user } = renderLeaveGuard(
    <RoomMessages roomId={ROOM_ID} canPost joined canModifyOwn />,
  );
  act(() => {
    client.setQueryData(authKeys.session, {
      user: SELF,
      permissions: [],
      mustChangePassword: false,
    });
  });
  const edit = async () => {
    const row = (await screen.findByText(PARENT.body)).closest("li");
    if (row === null) throw new Error("投稿の行がありません");
    await user.click(within(row).getByRole("button", { name: "編集" }));
    return screen.getByRole("textbox", { name: "メッセージの編集" });
  };
  try {
    fireEvent.change(await edit(), { target: { value: EDITED } });
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(patchCount).toBe(1));
    await user.click(screen.getByRole("button", { name: "キャンセル" }));
    const editor = await edit();
    const draft = "[UNIT_TEST_505]開き直した編集の入力";
    fireEvent.change(editor, { target: { value: draft } });
    const [previous] = client.getMutationCache().getAll();
    await act(async () => {
      saving.release();
      await vi.waitFor(() => expect(previous?.state.status).toBe("success"));
    });
    expect(screen.getByDisplayValue(draft)).toBe(editor);
    reads.room.status = 500;
    await act(() => client.refetchQueries({ queryKey: KEYS.room }));
    await screen.findByText(ERROR_TEXT);
    expect(screen.getByDisplayValue(draft)).toBe(editor);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled,
    ).toBe(true);
    await user.click(leaveLink());
    await user.click(await continueEditing());
    expect(screen.getByDisplayValue(draft)).toBe(editor);
    expect(patchCount).toBe(1);
  } finally {
    saving.release();
  }
});

it.each(["キャンセル", "元の入力に戻す", "取得の拒否"] as const)(
  "#505 レビュー2回目・2: 編集を終えた後は欠けた投稿の行を残さない（%s）",
  async (outcome) => {
    const reads = respondToReads(null);
    const { client, user } = renderLeaveGuard(
      <RoomMessages roomId={ROOM_ID} canPost joined canModifyOwn />,
    );
    act(() => {
      client.setQueryData(authKeys.session, {
        user: SELF,
        permissions: [],
        mustChangePassword: false,
      });
    });
    const row = (await screen.findByText(PARENT.body)).closest("li");
    if (row === null) throw new Error("投稿の行がありません");
    await user.click(within(row).getByRole("button", { name: "編集" }));
    const editor = screen.getByRole("textbox", { name: "メッセージの編集" });
    fireEvent.change(editor, { target: { value: EDITED } });
    if (outcome === "元の入力に戻す")
      fireEvent.change(editor, { target: { value: PARENT.body } });

    const refetch = () => client.refetchQueries({ queryKey: KEYS.room });
    reads.room.status = 500;
    await act(refetch);
    await screen.findByText(ERROR_TEXT);
    expect(screen.queryByRole("log", { name: "メッセージ一覧" })).toBeNull();
    if (outcome === "キャンセル") {
      expect(screen.getByDisplayValue(EDITED)).toBe(editor);
      await user.click(screen.getByRole("button", { name: "キャンセル" }));
    } else if (outcome === "取得の拒否") {
      expect(screen.getByDisplayValue(EDITED)).toBe(editor);
      reads.room.status = 403;
      await act(refetch);
    }
    expect(
      screen.queryByRole("textbox", { name: "メッセージの編集" }),
    ).toBeNull();
    expect(screen.queryByRole("listitem")).toBeNull();
  },
);

it.each([false, true])(
  "#505 レビュー2回目: 部屋の最新の表示を既読へ伝え、復旧要求を重ねない（取得済みを保つ: %s）",
  async (keepLoadedOnFailure) => {
    const recovered = message(433);
    const release = deferred();
    const onLatestMessageIdChange = vi.fn<(id: string) => void>();
    let phase: "initial" | "failure" | "recovery" = "initial";
    const recoveryRequests: AbortSignal[] = [];
    server.use(
      http.get(ROOM_PATH, async ({ request }) => {
        if (phase === "failure")
          return apiErrorResponse(500, "TEST_ERROR", ERROR_TEXT);
        if (phase === "recovery") {
          recoveryRequests.push(request.signal);
          await release.promise;
        }
        return HttpResponse.json({
          items: phase === "recovery" ? [recovered] : [OTHER_POST, PARENT],
          nextCursor: null,
          hasMore: false,
        });
      }),
    );
    const { client, user } = renderInApp(
      <RoomMessages
        roomId={ROOM_ID}
        canPost={false}
        joined
        keepLoadedOnFailure={keepLoadedOnFailure}
        onLatestMessageIdChange={onLatestMessageIdChange}
      />,
    );
    const refetch = () => client.refetchQueries({ queryKey: KEYS.room });
    try {
      await screen.findByText(OTHER_POST.body);
      expect(onLatestMessageIdChange.mock.calls).toEqual([[OTHER_POST.id]]);
      phase = "failure";
      await act(refetch);
      await screen.findByText(ERROR_TEXT);
      expect(onLatestMessageIdChange.mock.calls).toEqual([[OTHER_POST.id]]);
      expect(screen.queryByText(OTHER_POST.body) !== null).toBe(
        keepLoadedOnFailure,
      );

      phase = "recovery";
      const retry = screen.getByRole("button", { name: "もう一度読み込む" });
      await user.click(retry);
      await waitFor(() => expect(recoveryRequests).toHaveLength(1));
      await user.click(retry);
      expect(recoveryRequests.map((signal) => signal.aborted)).toEqual([false]);
      release.release();
      await screen.findByText(recovered.body);
      expect(onLatestMessageIdChange.mock.calls).toEqual([
        [OTHER_POST.id],
        [recovered.id],
      ]);
      expect(recoveryRequests).toHaveLength(1);
    } finally {
      release.release();
    }
  },
);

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
    if (destination === "thread") expectHidden(destination);
    else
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
        before: await expectReadError(client, destination, 404, {
          caseThread: true,
        }),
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
