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

beforeEach(() => {
  respondSelf();
  respondMessages([post]);
  server.use(
    http.get(`/api/channels/${ROOM_ID}`, () =>
      HttpResponse.json({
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
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        memberCount: 1,
        members: [SELF],
      }),
    ),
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
    await screen.findByText("このチャンネルは表示できません");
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
