import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { flushSync } from "react-dom";
import { beforeEach, expect, it } from "vitest";
import { uploadedId } from "../../test/attachment-handlers";
import {
  apiErrorResponse,
  message,
  OTHER_AUTHOR,
  reply,
  respondMessages,
  respondReplies,
  ROOM_ID,
} from "../../test/message-handlers";
import { createRenderWatch } from "../../test/render-watch";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { ChannelDetailView } from "./index";

const attached = "test_505_old.pdf";
const post = message(1, {
  author: OTHER_AUTHOR,
  attachments: [
    {
      id: uploadedId(1),
      name: attached,
      kind: "document",
      contentType: "application/pdf",
      size: 10,
    },
  ],
});
const roomKey = ["messages", "room", ROOM_ID];
const roomUrl = `/api/rooms/${ROOM_ID}/messages`;
const retry = () => screen.getByRole("button", { name: "もう一度読み込む" });
const input = () => screen.getByRole("textbox", { name: "メッセージ" });
const channelUrl = `/api/channels/${ROOM_ID}`;
const announcement = {
  id: ROOM_ID,
  roomId: ROOM_ID,
  name: "[UNIT_TEST_505]お知らせ",
  description: "",
  visibility: "public",
  departmentId: "dept505",
  isCaseChannel: false,
  caseId: null,
  moderation: "owner",
  isAnnouncement: true,
  joined: true,
  canPost: true,
  readOnly: false,
  archived: false,
  version: 1,
  manage: {
    canRename: false,
    canEditDescription: false,
    canArchive: false,
  },
  memberCount: 1,
  members: [SELF],
};

beforeEach(() => {
  respondSelf();
  respondMessages([post]);
  server.use(
    http.get(channelUrl, () => HttpResponse.json(announcement)),
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
});

it("#505 C-240-2: S-05 の一覧取得が失敗すると本文と添付を隠し、書きかけと添付を保って重複なく取り直せる", async () => {
  const watch = createRenderWatch([post.body, attached]);
  const { client, user } = renderInApp(
    <watch.Watch>
      <ChannelDetailView channelId={ROOM_ID} />
    </watch.Watch>,
  );
  await screen.findByText(post.body);
  await screen.findByRole("link", { name: attached });
  const composer = input();
  fireEvent.change(composer, { target: { value: "testuser_505 下書き" } });
  await user.upload(
    screen.getByLabelText("ファイルを添付"),
    new File(["test"], "test_505_draft.txt", { type: "text/plain" }),
  );

  const held = deferred();
  const cursors: (string | null)[] = [];
  const fresh = message(2);
  server.use(
    http.get(roomUrl, async ({ request }) => {
      cursors.push(new URL(request.url).searchParams.get("after"));
      if (cursors.length === 1) return apiErrorResponse(500, "INTERNAL");
      await held.promise;
      return HttpResponse.json({
        items: [fresh],
        nextCursor: null,
        hasMore: false,
      });
    }),
  );
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (
      event.type === "updated" &&
      event.action.type === "setState" &&
      event.action.state.status === "error" &&
      event.query ===
        client.getQueryCache().find({ queryKey: roomKey, exact: true })
    )
      watch.arm();
  });
  try {
    await act(() => client.refetchQueries({ queryKey: roomKey, exact: true }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "メッセージ一覧を読み込めませんでした。",
    );
    expect(input()).toBe(composer);
    expect(composer).toHaveProperty("value", "testuser_505 下書き");
    expect(
      screen.getByRole("list", { name: "送信前の添付" }).textContent,
    ).toContain("test_505_draft.txt");
    expect(screen.queryByText("まだメッセージはありません")).toBeNull();

    fireEvent.click(retry());
    fireEvent.click(retry());
    await waitFor(() => expect(cursors).toEqual([post.id, null]));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(watch.commits()).toBeGreaterThan(0);
    expect(watch.hits).toEqual([]);
    held.release();
    await screen.findByText(fresh.body);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(cursors).toEqual([post.id, null]);
  } finally {
    held.release();
    unsubscribe();
  }
});

it("#505 レビュー1: 失敗確定と同時に別の部品が描画されても旧本文・添付が出ない", async () => {
  function UnrelatedNotice() {
    const [updated, setUpdated] = useState(false);
    return (
      <button type="button" onClick={() => setUpdated(true)}>
        {updated ? "別の部品が更新済み" : "別の部品を更新する"}
      </button>
    );
  }
  const watch = createRenderWatch([post.body, attached]);
  const { client } = renderInApp(
    <watch.Watch>
      <ChannelDetailView channelId={ROOM_ID} />
      <UnrelatedNotice />
    </watch.Watch>,
  );
  await screen.findByText(post.body);
  await screen.findByRole("link", { name: attached });
  const sibling = screen.getByRole("button", { name: "別の部品を更新する" });
  const filter = { queryKey: roomKey, exact: true };
  const query = client.getQueryCache().find(filter);
  server.use(http.get(roomUrl, () => apiErrorResponse(500, "INTERNAL")));
  const stop = client.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.query !== query ||
      event.action.type !== "setState" ||
      event.action.state.status !== "error"
    )
      return;
    watch.arm();
    // 一覧の通常の購読通知を待たず、無関係な部品だけの更新を確定させる。
    flushSync(() => fireEvent.click(sibling));
  });
  try {
    await act(() => client.refetchQueries(filter));
    expect(screen.getByRole("button", { name: "別の部品が更新済み" })).toBe(
      sibling,
    );
    await screen.findByText(/メッセージ一覧を読み込めませんでした/);
    expect(watch.commits()).toBeGreaterThan(0);
    expect(watch.hits).toEqual([]);
  } finally {
    stop();
  }
});

function respondOpenDetails(target: typeof post, secondTarget = target) {
  const editReason = "[UNIT_TEST_505]掲載日の修正を依頼";
  const emergencyReason = "[UNIT_TEST_505]緊急削除の理由";
  const pending = deferred();
  let detailRequests = 0;
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items: [
          { kind: "edit", messageId: target.id },
          { kind: "emergency_deletion", messageId: secondTarget.id },
        ],
        nextCursor: null,
      }),
    ),
    http.get(`/api/messages/${target.id}/change-requests`, () =>
      HttpResponse.json({
        items: [
          {
            id: "01JTEST0000000000000000501",
            kind: "edit",
            reason: editReason,
            requestedBy: SELF,
            createdAt: target.createdAt,
          },
        ],
      }),
    ),
    http.get("/api/emergency-deletion-requests", async () => {
      detailRequests += 1;
      if (detailRequests > 1) await pending.promise;
      return HttpResponse.json({
        items: [
          {
            id: "01JTEST0000000000000000502",
            status: "pending",
            reason: emergencyReason,
            rejectReason: null,
            requestedBy: SELF,
            message: {
              id: secondTarget.id,
              channelId: ROOM_ID,
              channelName: "[UNIT_TEST_505]お知らせ",
              parentMessageId: secondTarget.parentMessageId,
              author: secondTarget.author,
              body: secondTarget.body,
              deleted: false,
              createdAt: secondTarget.createdAt,
            },
            decidedBy: null,
            decidedAt: null,
            closedAt: null,
            createdAt: secondTarget.createdAt,
          },
        ],
        nextCursor: null,
      });
    }),
  );
  return {
    editReason,
    emergencyReason,
    pending,
    detailRequests: () => detailRequests,
  };
}

it("#505 C-240-2（AC-3）: S-05 の開いた依頼と緊急削除の詳細は部屋の 500 で残り、拒否後に後着しても戻らない", async () => {
  const { editReason, emergencyReason, pending, detailRequests } =
    respondOpenDetails(post);
  let roomStatus = 500;
  const { client, user } = renderInApp(
    <ChannelDetailView channelId={ROOM_ID} />,
  );
  await user.click(
    await screen.findByRole("button", { name: "編集が依頼されています" }),
  );
  await user.click(
    screen.getByRole("button", { name: "緊急削除が申請中です" }),
  );
  const edit = await screen.findByText(editReason);
  const emergency = await screen.findByText(emergencyReason);
  const editKey = ["change-request-detail", ROOM_ID, post.id];
  const emergencyKey = ["emergency-deletion-detail", ROOM_ID, post.id];
  const queries = (queryKey: string[]) =>
    client.getQueryCache().findAll({ queryKey });
  server.use(
    http.get(roomUrl, () => apiErrorResponse(roomStatus, "TEST_ERROR")),
  );
  const refetchRoom = () =>
    client.refetchQueries({ queryKey: roomKey, exact: true });
  try {
    await act(refetchRoom);
    await screen.findByRole("alert");
    expect(screen.queryByText(post.body)).toBeNull();
    expect(screen.queryByRole("link", { name: attached })).toBeNull();
    expect(screen.getByText(editReason)).toBe(edit);
    expect(screen.getByText(emergencyReason)).toBe(emergency);
    expect(queries(editKey)).toHaveLength(1);
    expect(queries(emergencyKey)).toHaveLength(1);

    let later: Promise<void> | undefined;
    act(() => {
      later = client.refetchQueries({ queryKey: emergencyKey });
    });
    await waitFor(() => expect(detailRequests()).toBe(2));
    roomStatus = 404;
    await act(refetchRoom);
    await screen.findByText("チャンネルが見つかりません");
    expect(screen.getByTestId("url").textContent).toBe("/channels");
    pending.release();
    await act(async () => {
      await later;
    });
    expect(screen.queryByText(editReason)).toBeNull();
    expect(screen.queryByText(emergencyReason)).toBeNull();
    expect(queries(editKey)).toHaveLength(0);
    expect(queries(emergencyKey)).toHaveLength(0);
  } finally {
    pending.release();
  }
});

it("#505 レビュー2回目・1: 書き込みできない部屋で一覧が失敗しても開いた依頼の詳細を保つ", async () => {
  server.use(
    http.get(channelUrl, () =>
      HttpResponse.json({ ...announcement, canPost: false, readOnly: true }),
    ),
  );
  const { editReason, pending } = respondOpenDetails(post);
  const { client, user } = renderInApp(
    <ChannelDetailView channelId={ROOM_ID} />,
  );
  try {
    await user.click(
      await screen.findByRole("button", { name: "編集が依頼されています" }),
    );
    const detail = await screen.findByText(editReason);
    expect(screen.queryByRole("button", { name: "編集" })).toBeNull();
    server.use(http.get(roomUrl, () => apiErrorResponse(500, "TEST_ERROR")));
    await act(() => client.refetchQueries({ queryKey: roomKey, exact: true }));
    expect(await screen.findByText(editReason)).toBe(detail);
    expect(screen.queryByText(post.body)).toBeNull();
    expect(screen.queryByRole("link", { name: attached })).toBeNull();
  } finally {
    pending.release();
  }
});

it("#505 レビュー2: S-07 の親と返信の開いた詳細は 500 と回復をまたいで残り、404 と後着で閉じたままになる", async () => {
  const child = { ...reply(post, 2), body: "[UNIT_TEST_505]詳細を開く返信" };
  const { editReason, emergencyReason, pending, detailRequests } =
    respondOpenDetails(post, child);
  respondReplies({ parent: post, replies: [child] });
  respondThreadReadOnly();
  const { client, user } = renderInApp(
    <ChannelDetailView channelId={ROOM_ID} />,
    { path: `/channels/${ROOM_ID}?thread=${post.id}` },
  );
  const pane = within(await screen.findByRole("region", { name: "スレッド" }));
  const editKey = ["change-request-detail", ROOM_ID, post.id];
  const emergencyKey = ["emergency-deletion-detail", ROOM_ID, child.id];
  const threadKey = ["messages", "thread", post.id];
  const cache = client.getQueryCache();
  const detail = (queryKey: string[]) => cache.findAll({ queryKey });
  const refetch = () =>
    client.refetchQueries({ queryKey: threadKey, exact: true });
  let readStatus: number | undefined;
  server.use(
    http.get(`/api/messages/${post.id}/replies`, () =>
      readStatus === undefined
        ? undefined
        : apiErrorResponse(readStatus, "TEST_ERROR"),
    ),
  );
  try {
    await user.click(
      await pane.findByRole("button", { name: "編集が依頼されています" }),
    );
    await user.click(
      pane.getByRole("button", { name: "緊急削除が申請中です" }),
    );
    const edit = await pane.findByText(editReason);
    const emergency = await pane.findByText(emergencyReason);
    const [editQuery] = detail(editKey);
    const [emergencyQuery] = detail(emergencyKey);
    expect(editQuery).toBeDefined();
    expect(emergencyQuery).toBeDefined();

    readStatus = 500;
    await act(refetch);
    await pane.findByText(/スレッドを読み込めませんでした/);
    expect(pane.queryByText(post.body)).toBeNull();
    expect(pane.queryByText(child.body)).toBeNull();
    expect(pane.queryByRole("link", { name: attached })).toBeNull();
    expect(pane.getByText(editReason)).toBe(edit);
    expect(pane.getByText(emergencyReason)).toBe(emergency);
    expect(detail(editKey)).toEqual([editQuery]);
    expect(detail(emergencyKey)).toEqual([emergencyQuery]);

    readStatus = undefined;
    await act(refetch);
    await pane.findByText(post.body);
    expect(pane.getByText(editReason)).toBe(edit);
    expect(pane.getByText(emergencyReason)).toBe(emergency);

    let later: Promise<void> | undefined;
    act(() => {
      later = client.refetchQueries({ queryKey: emergencyKey });
    });
    await waitFor(() => expect(detailRequests()).toBe(2));
    readStatus = 404;
    await act(refetch);
    await pane.findByText("スレッドが見つかりません");
    pending.release();
    await act(async () => later);
    expect(pane.queryByText(editReason)).toBeNull();
    expect(pane.queryByText(emergencyReason)).toBeNull();
    expect(detail(editKey)).toHaveLength(0);
    expect(detail(emergencyKey)).toHaveLength(0);
  } finally {
    pending.release();
  }
});

it.each(["S-05", "S-07"] as const)(
  "#505 レビュー3回目・1: %s の 500 後の 403 で詳細を同期で破棄し、後着でも戻さない",
  async (surface) => {
    const child = { ...reply(post, 2), body: "[UNIT_TEST_505]拒否前の返信" };
    const thread = surface === "S-07";
    const emergencyTarget = thread ? child : post;
    const { editReason, emergencyReason, pending, detailRequests } =
      respondOpenDetails(post, emergencyTarget);
    if (thread) {
      respondReplies({ parent: post, replies: [child] });
      respondThreadReadOnly();
    }
    function SeparateButton() {
      const [updated, setUpdated] = useState(false);
      return (
        <button type="button" onClick={() => setUpdated(true)}>
          {updated ? "別の表示を更新した" : "別の表示を更新する"}
        </button>
      );
    }
    const watch = createRenderWatch([editReason, emergencyReason]);
    const { client, user } = renderInApp(
      <watch.Watch>
        <ChannelDetailView channelId={ROOM_ID} />
        <SeparateButton />
      </watch.Watch>,
      { path: `/channels/${ROOM_ID}${thread ? `?thread=${post.id}` : ""}` },
    );
    const area = thread
      ? within(await screen.findByRole("region", { name: "スレッド" }))
      : screen;
    const editKey = ["change-request-detail", ROOM_ID, post.id];
    const emergencyKey = [
      "emergency-deletion-detail",
      ROOM_ID,
      emergencyTarget.id,
    ];
    const filter = {
      queryKey: thread ? ["messages", "thread", post.id] : roomKey,
      exact: true,
    };
    const cache = client.getQueryCache();
    const detailCount = () =>
      [editKey, emergencyKey].map(
        (queryKey) => cache.findAll({ queryKey }).length,
      );
    await user.click(
      await area.findByRole("button", { name: "編集が依頼されています" }),
    );
    await user.click(
      area.getByRole("button", { name: "緊急削除が申請中です" }),
    );
    const edit = await area.findByText(editReason);
    const emergency = await area.findByText(emergencyReason);
    const separate = screen.getByRole("button", { name: "別の表示を更新する" });
    let status = 500;
    server.use(
      http.get(thread ? `/api/messages/${post.id}/replies` : roomUrl, () =>
        apiErrorResponse(status, "TEST_ERROR"),
      ),
    );
    const read = cache.find(filter);
    const countsAtDenial: number[][] = [];
    const stop = cache.subscribe((event) => {
      if (
        status !== 403 ||
        event.type !== "updated" ||
        event.query !== read ||
        event.action.type !== "error"
      )
        return;
      countsAtDenial.push(detailCount());
      watch.arm();
      flushSync(() => fireEvent.click(separate));
    });
    let later: Promise<void> | undefined;
    try {
      await act(() => client.refetchQueries(filter));
      await area.findByText(/を読み込めませんでした/);
      expect(area.getByText(editReason)).toBe(edit);
      expect(area.getByText(emergencyReason)).toBe(emergency);
      expect(detailCount()).toEqual([1, 1]);

      act(() => {
        later = client.refetchQueries({ queryKey: emergencyKey });
      });
      await waitFor(() => expect(detailRequests()).toBe(2));
      status = 403;
      await act(() => client.refetchQueries(filter));
      expect(countsAtDenial).toEqual([[0, 0]]);
      expect(watch.commits()).toBeGreaterThan(0);
      expect(area.queryByText(editReason)).toBeNull();
      expect(area.queryByText(emergencyReason)).toBeNull();
      expect(detailCount()).toEqual([0, 0]);

      await act(async () => {
        pending.release();
        await later;
      });
      expect(area.queryByText(editReason)).toBeNull();
      expect(area.queryByText(emergencyReason)).toBeNull();
      expect(detailCount()).toEqual([0, 0]);
      expect(watch.hits).toEqual([]);
    } finally {
      stop();
      pending.release();
      await later;
    }
  },
);

it("#505 レビュー3回目・1: 403 後は取得済みの親と返信から詳細を開けない", async () => {
  const child = { ...reply(post, 2), body: "[UNIT_TEST_505]詳細のある返信" };
  const { pending } = respondOpenDetails(post, child);
  respondReplies({ parent: post, replies: [child] });
  respondThreadReadOnly();
  const { client } = renderInApp(<ChannelDetailView channelId={ROOM_ID} />, {
    path: `/channels/${ROOM_ID}?thread=${post.id}`,
  });
  const area = within(await screen.findByRole("region", { name: "スレッド" }));
  const filter = { queryKey: ["messages", "thread", post.id], exact: true };
  const edit = "編集が依頼されています";
  const emergency = "緊急削除が申請中です";
  try {
    await area.findByRole("button", { name: edit });
    expect(area.getByRole("button", { name: emergency })).toBeDefined();
    server.use(
      http.get(`/api/messages/${post.id}/replies`, () =>
        apiErrorResponse(403, "TEST_ERROR"),
      ),
    );
    await act(() => client.refetchQueries(filter));
    // #505 C-240-5: 拒否では、取得済みの親と返信もキャッシュから捨てる
    expect(client.getQueryData(filter.queryKey)).toBeUndefined();
    expect(area.queryByRole("button", { name: edit })).toBeNull();
    expect(area.queryByRole("button", { name: emergency })).toBeNull();
  } finally {
    pending.release();
  }
});

it.each(["取得", "削除", "書き込み不可"] as const)(
  "#505 レビュー2回目・1: 回復の最新ページに無い古い返信の詳細と編集を保ち、読み足しで状態を確かめる（%s）",
  async (outcome) => {
    const olderAttachment = "test_505_older_reply.pdf";
    const older = {
      ...reply(post, 1, {
        attachments: [
          {
            id: uploadedId(2),
            name: olderAttachment,
            kind: "document",
            contentType: "application/pdf",
            size: 10,
          },
        ],
      }),
      body: "[UNIT_TEST_505]古い返信",
    };
    const latest = { ...reply(post, 2), body: "[UNIT_TEST_505]最新の返信" };
    const draft = "[UNIT_TEST_505]古い返信への書きかけ";
    const { editReason, emergencyReason, detailRequests, pending } =
      respondOpenDetails(older);
    respondThreadReadOnly();
    let fail = false;
    let recovery = false;
    const cursors: (string | null)[] = [];
    server.use(
      http.get(`/api/messages/${post.id}/replies`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        const cursor = params.get("cursor");
        cursors.push(cursor);
        if (fail) return apiErrorResponse(500, "TEST_ERROR");
        const oldRow =
          recovery && outcome === "削除"
            ? { ...older, body: null, deleted: true, attachments: [] }
            : older;
        return HttpResponse.json({
          items:
            cursor === null ? (params.has("after") ? [] : [latest]) : [oldRow],
          nextCursor: cursor === null ? "older-505" : null,
          hasMore: false,
          parent: post,
          replyBlockedReason: null,
          joined: true,
          roomWritable: !(recovery && outcome === "書き込み不可"),
          caseRoom: false,
          caseId: null,
        });
      }),
    );
    const { client, user } = renderInApp(
      <ChannelDetailView channelId={ROOM_ID} />,
      {
        path: `/channels/${ROOM_ID}?thread=${post.id}`,
      },
    );
    const pane = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    const more = () => pane.findByRole("button", { name: "以前の返信を表示" });
    const threadKey = ["messages", "thread", post.id];
    const detailQuery = ["change-request-detail", ROOM_ID, older.id];
    const refetch = () =>
      client.refetchQueries({ queryKey: threadKey, exact: true });
    try {
      await user.click(await more());
      const row = (await pane.findByText(older.body)).closest("li");
      if (row === null) throw new Error("以前の返信の行がありません");
      await user.click(
        within(row).getByRole("button", { name: "編集が依頼されています" }),
      );
      await user.click(
        within(row).getByRole("button", { name: "緊急削除が申請中です" }),
      );
      const detail = await pane.findByText(editReason);
      const emergency = await pane.findByText(emergencyReason);
      const [query] = client.getQueryCache().findAll({ queryKey: detailQuery });
      expect(query).toBeDefined();
      await user.click(within(row).getByRole("button", { name: "編集" }));
      const editor = pane.getByRole("textbox", { name: "メッセージの編集" });
      fireEvent.change(editor, { target: { value: draft } });
      fail = true;
      await act(refetch);
      await pane.findByText(/スレッドを読み込めませんでした/);
      expect(pane.getByText(editReason)).toBe(detail);
      expect(pane.getByDisplayValue(draft)).toBe(editor);

      fail = false;
      recovery = true;
      await act(refetch);
      await pane.findByText(latest.body);
      expect(pane.queryByText(older.body)).toBeNull();
      expect(pane.queryByRole("link", { name: olderAttachment })).toBeNull();
      expect(pane.getByText(editReason)).toBe(detail);
      expect(pane.getByText(emergencyReason)).toBe(emergency);
      expect(client.getQueryCache().findAll({ queryKey: detailQuery })).toEqual(
        [query],
      );
      if (outcome === "書き込み不可") {
        expect(pane.queryByDisplayValue(draft)).toBeNull();
        expect(pane.queryByRole("button", { name: "保存" })).toBeNull();
      } else {
        expect(pane.getByDisplayValue(draft)).toBe(editor);
        expect(
          pane.getByRole<HTMLButtonElement>("button", { name: "保存" })
            .disabled,
        ).toBe(true);
      }

      await user.click(await more());
      if (outcome === "削除") {
        await pane.findByText("このメッセージは削除されました");
        expect(pane.queryByDisplayValue(draft)).toBeNull();
        expect(pane.queryByText(editReason)).toBeNull();
        expect(pane.queryByText(emergencyReason)).toBeNull();
        fail = true;
        await act(refetch);
        await pane.findByText(/スレッドを読み込めませんでした/);
        expect(pane.queryByRole("listitem")).toBeNull();
      } else if (outcome === "書き込み不可") {
        await pane.findByText(older.body);
        expect(pane.queryByDisplayValue(draft)).toBeNull();
        expect(pane.getByText(editReason)).toBe(detail);
        expect(pane.getByText(emergencyReason)).toBe(emergency);
      } else {
        await pane.findByRole("link", { name: olderAttachment });
        expect(pane.getByText(editReason)).toBe(detail);
        expect(pane.getByText(emergencyReason)).toBe(emergency);
        expect(pane.getByDisplayValue(draft)).toBe(editor);
        expect(
          pane.getByRole<HTMLButtonElement>("button", { name: "保存" })
            .disabled,
        ).toBe(false);
      }
      expect(cursors.filter((cursor) => cursor !== null)).toEqual([
        "older-505",
        "older-505",
      ]);
      expect(detailRequests()).toBe(1);
    } finally {
      pending.release();
    }
  },
);

it.each(["部屋", "スレッド"] as const)(
  "#505 レビュー3回目・2と3: %s で復旧後に元の投稿が無い編集欄へ案内を出し、取得後に消す",
  async (surface) => {
    const thread = surface === "スレッド";
    const parentMessageId = thread ? post.id : null;
    const original = message(531, {
      parentMessageId,
      author: SELF,
      body: "[UNIT_TEST_505]編集の元の本文",
    });
    const latest = message(532, {
      parentMessageId,
      author: OTHER_AUTHOR,
      body: "[UNIT_TEST_505]復旧で届いた最新の本文",
    });
    let phase: "loaded" | "failed" | "outside" = "loaded";
    if (thread) respondThreadReadOnly();
    server.use(
      http.get(
        thread ? `/api/messages/${post.id}/replies` : roomUrl,
        ({ request }) => {
          if (phase === "failed") return apiErrorResponse(500, "TEST_ERROR");
          const params = new URL(request.url).searchParams;
          const older = params.has("cursor");
          const items = params.has("after")
            ? []
            : phase === "loaded" || older
              ? [original]
              : [latest];
          const page = { items, nextCursor: null, hasMore: false };
          return HttpResponse.json(
            thread
              ? {
                  ...page,
                  nextCursor:
                    phase === "outside" && !older ? "older-505" : null,
                  parent: post,
                  replyBlockedReason: null,
                  joined: true,
                  roomWritable: true,
                  caseRoom: false,
                  caseId: null,
                }
              : page,
          );
        },
      ),
    );
    const { client, user } = renderInApp(
      <ChannelDetailView channelId={ROOM_ID} />,
      { path: `/channels/${ROOM_ID}${thread ? `?thread=${post.id}` : ""}` },
    );
    const area = thread
      ? within(await screen.findByRole("region", { name: "スレッド" }))
      : screen;
    await area.findByText(original.body);
    await user.click(area.getByRole("button", { name: "編集" }));
    const editor = area.getByRole("textbox", { name: "メッセージの編集" });
    const form = editor.closest("form");
    if (form === null) throw new Error("編集フォームがありません");
    const editing = within(form);
    const save = editing.getByRole<HTMLButtonElement>("button", {
      name: "保存",
    });
    const draft = "[UNIT_TEST_505]編集中の入力";
    fireEvent.change(editor, { target: { value: draft } });
    const refetch = () =>
      client.refetchQueries({
        queryKey: thread ? ["messages", "thread", post.id] : roomKey,
        exact: true,
      });
    expect(editing.queryByRole("status")).toBeNull();
    phase = "failed";
    await act(refetch);
    expect(editing.queryByRole("status")).toBeNull();

    phase = "outside";
    await act(refetch);
    await area.findByText(latest.body);
    const notice = await editing.findByRole("status");
    expect(notice.textContent).toContain(
      "読み込まれていないため、保存できません",
    );
    expect(notice.textContent).toContain("「キャンセル」を押し");
    expect(notice.textContent).toContain(
      `${thread ? "返信" : "投稿"}を開いて編集し直`,
    );
    expect(notice.textContent).not.toContain(original.body);
    expect(notice.textContent).not.toContain(original.author.displayName);
    expect(editing.getByDisplayValue(draft)).toBe(editor);
    expect(save.disabled).toBe(true);

    if (thread) {
      expect(notice.textContent).toContain("「以前の返信を表示」");
      expect(notice.textContent).toContain("読み込むと保存できます");
      await user.click(area.getByRole("button", { name: "以前の返信を表示" }));
    } else {
      expect(notice.textContent).not.toContain("以前の返信を表示");
      phase = "failed";
      await act(refetch);
      phase = "loaded";
      await act(refetch);
    }
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(editing.getByDisplayValue(draft)).toBe(editor);
    expect(editing.queryByRole("status")).toBeNull();
  },
);
