import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it } from "vitest";
import { uploadedId } from "../../test/attachment-handlers";
import {
  apiErrorResponse,
  message,
  OTHER_AUTHOR,
  respondMessages,
  ROOM_ID,
} from "../../test/message-handlers";
import { createRenderWatch } from "../../test/render-watch";
import { deferred } from "../../test/search-handlers";
import { server } from "../../test/server";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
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
      event.action.type === "error" &&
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

it("#505 C-240-2（AC-3）: S-05 の開いた依頼と緊急削除の詳細は部屋の 500 で残り、拒否後に後着しても戻らない", async () => {
  const editReason = "[UNIT_TEST_505]掲載日の修正を依頼";
  const emergencyReason = "[UNIT_TEST_505]緊急削除の理由";
  const pending = deferred();
  let detailRequests = 0;
  let roomStatus = 500;
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items: ["edit", "emergency_deletion"].map((kind) => ({
          kind,
          messageId: post.id,
        })),
        nextCursor: null,
      }),
    ),
    http.get(`/api/messages/${post.id}/change-requests`, () =>
      HttpResponse.json({
        items: [
          {
            id: "01JTEST0000000000000000501",
            kind: "edit",
            reason: editReason,
            requestedBy: SELF,
            createdAt: post.createdAt,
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
              id: post.id,
              channelId: ROOM_ID,
              channelName: "[UNIT_TEST_505]お知らせ",
              parentMessageId: null,
              author: post.author,
              body: post.body,
              deleted: false,
              createdAt: post.createdAt,
            },
            decidedBy: null,
            decidedAt: null,
            closedAt: null,
            createdAt: post.createdAt,
          },
        ],
        nextCursor: null,
      });
    }),
  );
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
    await waitFor(() => expect(detailRequests).toBe(2));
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
