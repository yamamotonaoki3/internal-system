import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { StrictMode } from "react";
import { Link, Route, Routes, useMatch, useNavigate } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../services/api-client";
import {
  message,
  OTHER_AUTHOR,
  reply,
  respondMessages,
  respondReplies,
  ROOM_ID,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import {
  newClient,
  renderInApp,
  respondSelf,
  SELF,
} from "../../test/thread-harness";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { ChannelDetailView } from "./index";

const parent = message(481, { author: OTHER_AUTHOR });
const mark = "編集が依頼されています";
const reason = "[UNIT_TEST_481]掲載日の修正を依頼";
const requester = "testuser_481_requester";
const detail = {
  id: "01JTEST0000000000000000481",
  kind: "edit",
  reason,
  requestedBy: { id: "01JTESTUSER000000000000481", displayName: requester },
  createdAt: "2026-12-09T00:00:00.000Z",
};
const visibleDetail = () => HttpResponse.json({ items: [detail] });
const errorResponse = (status: number) =>
  HttpResponse.json(
    {
      code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
      message: "依頼の詳細を取得できません",
    },
    { status },
  );

function gate() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
}

function SwitchableChannel({ nextRoom }: { nextRoom: string }) {
  const navigate = useNavigate();
  const channelId =
    useMatch("/channels/:channelId")?.params.channelId ?? ROOM_ID;
  return (
    <>
      <button
        type="button"
        onClick={() => void navigate(`/channels/${nextRoom}`)}
      >
        別の部屋を開く
      </button>
      <ChannelDetailView channelId={channelId} />
    </>
  );
}

function showChannel({
  moderation = null,
  own = false,
  deleted = false,
  isAnnouncement,
  withThread = true,
  client = newClient(),
  nextRoom,
  showListOnDenial = false,
}: {
  moderation?: "admin" | "owner" | null;
  own?: boolean;
  deleted?: boolean;
  isAnnouncement?: boolean;
  withThread?: boolean;
  client?: ReturnType<typeof newClient>;
  nextRoom?: string;
  showListOnDenial?: boolean;
} = {}) {
  const authorPost = own
    ? { ...parent, author: { ...SELF, isActive: true } }
    : parent;
  const post = deleted
    ? { ...authorPost, deleted: true, body: null }
    : authorPost;
  respondMessages([post]);
  respondReplies({ parent: post, replies: [] });
  server.use(
    http.get(`/api/channels/${ROOM_ID}`, () =>
      HttpResponse.json({
        id: ROOM_ID,
        roomId: ROOM_ID,
        name: "[UNIT_TEST_481]お知らせ",
        description: "",
        visibility: "public",
        departmentId: "dept481",
        isCaseChannel: false,
        caseId: null,
        moderation,
        isAnnouncement,
        joined: own,
        canPost: own,
        readOnly: false,
        archived: false,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        ...(own ? { memberCount: 1, members: [SELF] } : {}),
      }),
    ),
  );
  respondThreadReadOnly();
  return renderInApp(
    <StrictMode>
      {showListOnDenial ? (
        <Routes>
          <Route
            path="/channels/:channelId"
            element={<ChannelDetailView channelId={ROOM_ID} />}
          />
          <Route
            path="/channels"
            element={
              <Link to={`/channels/${ROOM_ID}?thread=${parent.id}`}>
                お知らせを開き直す
              </Link>
            }
          />
        </Routes>
      ) : nextRoom === undefined ? (
        <ChannelDetailView channelId={ROOM_ID} />
      ) : (
        <SwitchableChannel nextRoom={nextRoom} />
      )}
    </StrictMode>,
    {
      path: `/channels/${ROOM_ID}${withThread ? `?thread=${parent.id}` : ""}`,
      client,
    },
  );
}

const openKeys = (client: ReturnType<typeof newClient>) =>
  client.getQueryCache().findAll({
    queryKey: ["change-request-detail", ROOM_ID, parent.id],
  });
const marksKey = ["change-requests", ROOM_ID, "marks"];
const threadKey = ["messages", "thread", parent.id];

const emergencyKind = "emergency_deletion";
const emergencyMark = "緊急削除が申請中です";
const emergencyReason = "[UNIT_TEST_482] 掲示内容を確認するため";
const emergencyId = "01JTEST0000000000000000482";

const emergencyAction = /投稿の緊急削除を申請$/;

it.each([
  {
    label: "全体管理者（オーナー兼務を含む）",
    roles: { moderation: "admin" as const },
  },
  { label: "一般社員または他部署のオーナー", roles: { moderation: null } },
  { label: "本人の投稿", roles: { moderation: "owner" as const, own: true } },
  {
    label: "削除済みの投稿",
    roles: { moderation: "owner" as const, deleted: true },
  },
])("#482 7-2 AC-7: $label には緊急削除の申請を出さない", async ({ roles }) => {
  showChannel({ ...roles, isAnnouncement: true, withThread: false });
  const room = within(
    await screen.findByRole("log", { name: "メッセージ一覧" }),
  );
  expect(room.queryByRole("button", { name: emergencyAction })).toBeNull();
});

it("#482 7-2 AC-7: 利用者IDの取得前は緊急削除の申請を出さない", async () => {
  const session = gate();
  server.use(
    http.get("/api/auth/session", async () => {
      await session.done;
      return HttpResponse.json({
        user: SELF,
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
    }),
  );
  showChannel({
    client: newClient(false),
    moderation: "owner",
    isAnnouncement: true,
    withThread: false,
  });
  try {
    const room = within(
      await screen.findByRole("log", { name: "メッセージ一覧" }),
    );
    expect(room.queryByRole("button", { name: emergencyAction })).toBeNull();
  } finally {
    session.release();
  }
  expect(
    await screen.findByRole("button", { name: emergencyAction }),
  ).toBeDefined();
});

function emergencyDetailResponse() {
  return emergencyDetailOf(SELF);
}

function emergencyDetailOf(requestedBy: { id: string; displayName: string }) {
  return HttpResponse.json({
    items: [
      {
        id: emergencyId,
        status: "pending",
        reason: emergencyReason,
        rejectReason: null,
        requestedBy,
        message: {
          id: parent.id,
          channelId: ROOM_ID,
          channelName: "[UNIT_TEST_482] お知らせ",
          parentMessageId: null,
          author: OTHER_AUTHOR,
          body: parent.body,
          deleted: false,
          createdAt: parent.createdAt,
        },
        decidedBy: null,
        decidedAt: null,
        closedAt: null,
        createdAt: parent.createdAt,
      },
    ],
    nextCursor: null,
  });
}

const emergencyMarksResponse = () =>
  HttpResponse.json({
    items: [{ kind: emergencyKind, messageId: parent.id }],
    nextCursor: null,
  });

it.each(["本人", "他人", "空", "失敗"] as const)(
  "#482 U-10 B: %s の詳細でも読み込み中は本人用一覧の入口を隠し、取得後は本人の申請にだけ出す",
  async (result) => {
    const held = gate();
    server.use(
      http.get(
        `/api/rooms/${ROOM_ID}/change-request-marks`,
        emergencyMarksResponse,
      ),
      http.get("/api/emergency-deletion-requests", async () => {
        await held.done;
        if (result === "失敗") return errorResponse(500);
        if (result === "空")
          return HttpResponse.json({ items: [], nextCursor: null });
        return emergencyDetailOf(result === "本人" ? SELF : OTHER_AUTHOR);
      }),
    );
    const { user } = showChannel({
      moderation: result === "他人" ? "admin" : "owner",
      isAnnouncement: true,
      withThread: false,
    });
    try {
      await user.click(
        await screen.findByRole("button", { name: emergencyMark }),
      );
      await screen.findByText("読み込み中です");
      expect(
        screen.queryByRole("link", { name: "自分の申請の一覧" }),
      ).toBeNull();
    } finally {
      held.release();
    }
    if (result === "空") await screen.findByText(/申請中の緊急削除はないか/);
    else if (result === "失敗")
      await screen.findByText("依頼の詳細を取得できません");
    else await screen.findByText(emergencyReason);
    const link = screen.queryByRole("link", { name: "自分の申請の一覧" });
    if (result === "本人")
      expect(link?.getAttribute("href")).toBe(
        "/emergency-deletion-requests?view=mine",
      );
    else expect(link).toBeNull();
  },
);

it.each(["競合", "応答なし"])(
  "#482 7-2 AC-7: 取消が%sなら詳細を直ちに閉じて状態を確かめる",
  async (failure) => {
    const refresh = gate();
    const refreshStarted = gate();
    let attempted = false;
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, async () => {
        if (!attempted) return emergencyMarksResponse();
        refreshStarted.release();
        await refresh.done;
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
      http.get("/api/emergency-deletion-requests", emergencyDetailResponse),
      http.post(
        `/api/emergency-deletion-requests/${emergencyId}/cancel`,
        () => {
          attempted = true;
          return failure === "競合"
            ? HttpResponse.json(
                { code: "CONFLICT", message: "申請は処理済みです" },
                { status: 409 },
              )
            : HttpResponse.error();
        },
      ),
    );
    const { user, client } = showChannel({
      isAnnouncement: true,
      withThread: false,
    });
    try {
      await user.click(
        await screen.findByRole("button", { name: emergencyMark }),
      );
      expect(await screen.findByText(emergencyReason)).toBeDefined();
      await user.click(screen.getByRole("button", { name: "申請を取り消す" }));
      await user.click(screen.getByRole("button", { name: "取り消す" }));
      await refreshStarted.done;
      expect(await screen.findByText("今の状態を確かめています")).toBeDefined();
      expect(screen.queryByText(emergencyReason)).toBeNull();
      expect(screen.queryByText("この申請を取り消しますか？")).toBeNull();
      expect(
        client.getQueryCache().findAll({
          queryKey: ["emergency-deletion-detail", ROOM_ID, parent.id],
        }),
      ).toHaveLength(0);
    } finally {
      refresh.release();
    }
    expect(
      await screen.findByText("申請中の緊急削除はありません"),
    ).toBeDefined();
    expect(screen.queryByText("緊急削除の申請を取り消しました")).toBeNull();
  },
);

it.each(["印を閉じる", "部屋を替える", "スレッドを閉じる", "削除を確定する"])(
  "#482 AC-1: %s と取得中の申請詳細が後着しても表示しない",
  async (action) => {
    const started = gate();
    const held = gate();
    const returned = gate();
    const nextRoom = "01JTESTROOM000000000000482";
    const withThread = action === "スレッドを閉じる";
    server.use(
      http.get(
        `/api/rooms/${ROOM_ID}/change-request-marks`,
        emergencyMarksResponse,
      ),
      http.get("/api/emergency-deletion-requests", async () => {
        started.release();
        await held.done;
        returned.release();
        return emergencyDetailResponse();
      }),
      http.get(`/api/channels/${nextRoom}`, () =>
        HttpResponse.json(
          { code: "NOT_FOUND", message: "部屋がありません" },
          { status: 404 },
        ),
      ),
    );
    const { user, client } = showChannel({
      isAnnouncement: true,
      withThread,
      ...(action === "部屋を替える" ? { nextRoom } : {}),
    });
    const region = withThread
      ? await screen.findByRole("region", { name: "スレッド" })
      : await screen.findByRole("log", { name: "メッセージ一覧" });
    const badge = await within(region).findByRole("button", {
      name: emergencyMark,
    });
    try {
      await user.click(badge);
      await started.done;
      expect(screen.queryByText(emergencyReason)).toBeNull();
      if (action === "印を閉じる") await user.click(badge);
      if (action === "部屋を替える") {
        await user.click(
          screen.getByRole("button", { name: "別の部屋を開く" }),
        );
        await screen.findByText("チャンネルが見つかりません");
      }
      if (action === "スレッドを閉じる")
        await user.click(
          screen.getByRole("button", { name: "スレッドを閉じる" }),
        );
      if (action === "削除を確定する") {
        await act(async () => {
          client.setQueryData(
            ["messages", "room", ROOM_ID],
            [{ ...parent, deleted: true, body: null }],
          );
        });
      }
      await waitFor(() =>
        expect(
          client.getQueryCache().findAll({
            queryKey: ["emergency-deletion-detail", ROOM_ID, parent.id],
          }),
        ).toHaveLength(0),
      );
      await act(async () => {
        held.release();
        await returned.done;
      });
      expect(screen.queryByText(emergencyReason)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "申請を取り消す" }),
      ).toBeNull();
    } finally {
      held.release();
    }
  },
);

it("#482 7-2 AC-7: 理由欄に検証エラーを出し、競合で印を確かめ直して二重の申請を止める", async () => {
  let submissions = 0;
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items:
          submissions < 2
            ? []
            : [{ messageId: parent.id, kind: emergencyKind }],
        nextCursor: null,
      }),
    ),
    http.post(`/api/messages/${parent.id}/emergency-deletion-requests`, () => {
      submissions += 1;
      if (submissions === 1)
        return HttpResponse.json(
          {
            code: "VALIDATION_ERROR",
            message: "理由を確認してください",
            fields: ["reason"],
          },
          { status: 422 },
        );
      return HttpResponse.json(
        { code: "CONFLICT", message: "すでに申請中です" },
        { status: 409 },
      );
    }),
  );
  const { user } = showChannel({
    moderation: "owner",
    isAnnouncement: true,
    withThread: false,
  });
  const action = await screen.findByRole("button", {
    name: /投稿の緊急削除を申請$/,
  });
  await user.click(action);
  const dialog = within(
    screen.getByRole("dialog", { name: "お知らせの投稿の緊急削除を申請" }),
  );
  const field = dialog.getByRole("textbox", { name: "理由" });
  expect(dialog.getByText(/個人名や機密は書かないでください/)).toBeDefined();
  await user.type(field, emergencyReason);
  await user.click(dialog.getByRole("button", { name: "申請する" }));
  expect(await dialog.findByText("理由を確認してください")).toBeDefined();
  expect(field.getAttribute("aria-invalid")).toBe("true");
  await user.click(dialog.getByRole("button", { name: "申請する" }));
  expect(
    await screen.findByText("この投稿には申請中の緊急削除があります"),
  ).toBeDefined();
  await user.click(action);
  const duplicate = within(
    screen.getByRole("dialog", { name: "お知らせの投稿の緊急削除を申請" }),
  );
  expect(duplicate.getByText("すでに申請中です")).toBeDefined();
  expect(duplicate.queryByRole("button", { name: "申請する" })).toBeNull();
  expect(submissions).toBe(2);
});

it("#482 7-2 AC-7: 緊急削除の詳細の拒否で回を廃棄し、印を取り直す", async () => {
  let marksReads = 0;
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () => {
      marksReads += 1;
      return HttpResponse.json({
        items:
          marksReads === 1
            ? [{ messageId: parent.id, kind: emergencyKind }]
            : [],
        nextCursor: null,
      });
    }),
    http.get("/api/emergency-deletion-requests", () => errorResponse(403)),
  );
  const { user, client } = showChannel({
    isAnnouncement: true,
    withThread: false,
  });
  await user.click(await screen.findByRole("button", { name: emergencyMark }));
  await waitFor(() => expect(marksReads).toBe(2));
  expect(
    client
      .getQueryCache()
      .findAll({ queryKey: ["emergency-deletion-detail", ROOM_ID, parent.id] }),
  ).toHaveLength(0);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: emergencyMark })).toBeNull(),
  );
});

it.each([
  { label: "開いたまま", reopen: false },
  { label: "応答待ちに開き直す", reopen: true },
])(
  "#482 7-2 AC-7: オーナーを外れた本人の取消で、要約の応答を待たず詳細と確認が消える（$label）",
  async ({ reopen }) => {
    const cancellationStarted = gate();
    const cancellation = gate();
    const refresh = gate();
    let cancelled = false;
    let detailReads = 0;
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, async () => {
        if (cancelled) {
          await refresh.done;
          return HttpResponse.json({ items: [], nextCursor: null });
        }
        return HttpResponse.json({
          items: [{ messageId: parent.id, kind: emergencyKind }],
          nextCursor: null,
        });
      }),
      http.get("/api/emergency-deletion-requests", ({ request }) => {
        expect(new URL(request.url).searchParams.get("messageId")).toBe(
          parent.id,
        );
        detailReads += 1;
        return HttpResponse.json({
          items: cancelled
            ? []
            : [
                {
                  id: emergencyId,
                  status: "pending",
                  reason: emergencyReason,
                  rejectReason: null,
                  requestedBy: SELF,
                  message: {
                    id: parent.id,
                    channelId: ROOM_ID,
                    channelName: "[UNIT_TEST_482] お知らせ",
                    parentMessageId: null,
                    author: OTHER_AUTHOR,
                    body: parent.body,
                    deleted: false,
                    createdAt: parent.createdAt,
                  },
                  decidedBy: null,
                  decidedAt: null,
                  closedAt: null,
                  createdAt: parent.createdAt,
                },
              ],
          nextCursor: null,
        });
      }),
      http.post(
        `/api/emergency-deletion-requests/${emergencyId}/cancel`,
        async () => {
          cancellationStarted.release();
          await cancellation.done;
          cancelled = true;
          return HttpResponse.json({ id: emergencyId, status: "cancelled" });
        },
      ),
    );
    const { user, client } = showChannel({
      isAnnouncement: true,
      withThread: false,
    });
    try {
      await user.click(
        await screen.findByRole("button", { name: emergencyMark }),
      );
      expect(await screen.findByText(emergencyReason)).toBeDefined();
      await user.click(screen.getByRole("button", { name: "申請を取り消す" }));
      expect(screen.getByText("この申請を取り消しますか？")).toBeDefined();
      await user.click(screen.getByRole("button", { name: "取り消す" }));
      await cancellationStarted.done;
      if (reopen) {
        await user.click(screen.getByRole("button", { name: emergencyMark }));
        expect(screen.queryByText(emergencyReason)).toBeNull();
        await user.click(screen.getByRole("button", { name: emergencyMark }));
        expect(await screen.findByText(emergencyReason)).toBeDefined();
        await user.click(
          screen.getByRole("button", { name: "申請を取り消す" }),
        );
        expect(screen.getByText("この申請を取り消しますか？")).toBeDefined();
      }
      cancellation.release();
      expect(
        await screen.findByText(
          reopen
            ? "今の状態を確かめています"
            : "緊急削除の申請を取り消しました",
        ),
      ).toBeDefined();
      expect(screen.queryByText(emergencyReason)).toBeNull();
      expect(screen.queryByText("この申請を取り消しますか？")).toBeNull();
      expect(
        client
          .getQueryCache()
          .getAll()
          .some((query) =>
            JSON.stringify(query.state.data)?.includes(emergencyId),
          ),
      ).toBe(false);
      await user.click(screen.getByRole("button", { name: emergencyMark }));
      expect(await screen.findByText(/申請中の緊急削除はないか/)).toBeDefined();
      expect(detailReads).toBe(reopen ? 3 : 2);
    } finally {
      cancellation.release();
      refresh.release();
    }
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: emergencyMark })).toBeNull(),
    );
    if (reopen) {
      expect(
        await screen.findByText("申請中の緊急削除はありません"),
      ).toBeDefined();
      expect(screen.queryByText("緊急削除の申請を取り消しました")).toBeNull();
    } else {
      expect(screen.getByText("緊急削除の申請を取り消しました")).toBeDefined();
    }
  },
);

beforeEach(() => {
  respondSelf();
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items: [{ messageId: parent.id, kind: "edit" }],
        nextCursor: null,
      }),
    ),
    http.get(`/api/messages/${parent.id}/change-requests`, visibleDetail),
  );
});

describe("#481 AC-3 依頼の詳細を開いた回の破棄", () => {
  it.each([403, 404])(
    "#481 7-2 AC-6・#505 C-240-5: 古い返信の%sで、取り直しを待たずにスレッドの詳細を破棄する",
    async (status) => {
      const refreshed = gate();
      const pendingDetail = gate();
      const child = reply(parent, 482);
      let denied = false;
      let refetchStarted = false;
      let pendingDetailRequested = false;
      let pendingSignal: { aborted: boolean } | undefined;
      const interceptor = apiClient.interceptors.request.use((config) => {
        if (config.url?.endsWith(`/${child.id}/change-requests`))
          pendingSignal = config.signal;
        return config;
      });
      const replyPage = () =>
        HttpResponse.json({
          parent,
          items: [child],
          nextCursor: "older",
          hasMore: false,
          joined: true,
          roomWritable: true,
          caseId: null,
          caseRoom: false,
          replyBlockedReason: null,
        });
      server.use(
        http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
          HttpResponse.json({
            items: [parent, child].map(({ id }) => ({
              messageId: id,
              kind: "edit",
            })),
            nextCursor: null,
          }),
        ),
        http.get(`/api/messages/${child.id}/change-requests`, async () => {
          pendingDetailRequested = true;
          await pendingDetail.done;
          return HttpResponse.json({
            items: [{ ...detail, reason: "[UNIT_TEST_481]遅い返信の依頼" }],
          });
        }),
      );
      const { client, user } = showChannel();
      server.use(
        http.get(`/api/messages/${parent.id}/replies`, async ({ request }) => {
          if (new URL(request.url).searchParams.has("cursor")) {
            denied = true;
            return errorResponse(status);
          }
          if (denied) {
            refetchStarted = true;
            await refreshed.done;
          }
          if (new URL(request.url).searchParams.has("after"))
            return HttpResponse.json({
              parent,
              items: [],
              nextCursor: null,
              hasMore: false,
              joined: true,
              roomWritable: true,
              caseId: null,
              caseRoom: false,
              replyBlockedReason: null,
            });
          return replyPage();
        }),
      );
      const detailsInRoom = () =>
        client.getQueryCache().findAll({
          queryKey: ["change-request-detail", ROOM_ID],
        });
      try {
        const pane = within(
          await screen.findByRole("region", { name: "スレッド" }),
        );
        const replies = within(
          await pane.findByRole("log", { name: "返信一覧" }),
        );
        const [parentMark] = await pane.findAllByRole("button", { name: mark });
        if (parentMark === undefined) throw new Error("親投稿の印が必要です");
        await user.click(parentMark);
        await pane.findByText(reason);
        await user.click(replies.getByRole("button", { name: mark }));
        await waitFor(() => expect(pendingDetailRequested).toBe(true));
        expect(detailsInRoom()).toHaveLength(2);

        await user.click(
          pane.getByRole("button", { name: "以前の返信を表示" }),
        );
        await pane.findByText("スレッドが見つかりません");
        expect(refetchStarted).toBe(false);
        expect(detailsInRoom()).toEqual([]);
        expect(pendingSignal?.aborted).toBe(true);
        await waitFor(() => expect(pane.queryByText(reason)).toBeNull());
        expect(pane.queryByText(requester)).toBeNull();

        await act(async () => {
          pendingDetail.release();
          refreshed.release();
        });
        expect(client.getQueryState(threadKey)).toBeUndefined();
        expect(detailsInRoom()).toEqual([]);
        expect(pane.queryByText(reason)).toBeNull();
        expect(pane.queryByText("[UNIT_TEST_481]遅い返信の依頼")).toBeNull();
        expect(pane.queryAllByRole("button", { name: mark })).toEqual([]);
      } finally {
        apiClient.interceptors.request.eject(interceptor);
        refreshed.release();
        pendingDetail.release();
      }
    },
  );

  it("#481 7-2 AC-6: 元オーナーが本人分だけを取得すると、先に開いた他人の詳細を破棄する", async () => {
    const ownDetail = { ...detail, requestedBy: SELF };
    const other = {
      ...detail,
      id: "01JTEST0000000000000000482",
      kind: "delete",
      reason: "[UNIT_TEST_481]他の依頼者の理由",
      requestedBy: { id: OTHER_AUTHOR.id, displayName: "testuser_481_other" },
    };
    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, () =>
        HttpResponse.json({ items: [ownDetail, other] }),
      ),
    );
    const { client, user } = showChannel();
    const room = within(
      await screen.findByRole("log", { name: "メッセージ一覧" }),
    );
    const pane = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    await user.click(await room.findByRole("button", { name: mark }));
    await room.findByText(other.reason);
    const [old] = openKeys(client);

    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, () =>
        HttpResponse.json({ items: [ownDetail] }),
      ),
    );
    await user.click(await pane.findByRole("button", { name: mark }));
    await pane.findByText(reason);
    expect(openKeys(client)).toHaveLength(1);
    expect(openKeys(client)).not.toContain(old);
    expect(room.queryByText(other.reason)).toBeNull();
    expect(room.queryByText(other.requestedBy.displayName)).toBeNull();
  });

  it("#481 7-2 AC-6: 同じ種類で再依頼されても、新しい要約を得た時点で古い詳細を破棄する", async () => {
    const { client, user } = showChannel();
    const pane = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    const button = await pane.findByRole("button", { name: mark });
    await user.click(button);
    await pane.findByText(reason);
    const newReason = "[UNIT_TEST_481]再依頼の理由";
    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, () =>
        HttpResponse.json({
          items: [
            { ...detail, id: "01JTEST0000000000000000483", reason: newReason },
          ],
        }),
      ),
    );
    await act(() => client.invalidateQueries({ queryKey: marksKey }));
    expect(openKeys(client)).toEqual([]);
    expect(pane.queryByText(reason)).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    await user.click(button);
    await pane.findByText(newReason);
  });

  it.each([true, false, undefined])(
    "#481 7-2 AC-6: 要約の初回取得失敗は、お知らせ専用と分かる部屋だけに知らせる（%s）",
    async (isAnnouncement) => {
      server.use(
        http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
          errorResponse(500),
        ),
      );
      const { client } = showChannel(
        isAnnouncement === undefined ? {} : { isAnnouncement },
      );
      await waitFor(() =>
        expect(client.getQueryState(marksKey)?.status).toBe("error"),
      );
      await screen.findByRole("log", { name: "メッセージ一覧" });
      await screen.findByRole("log", { name: "返信一覧" });
      const notice = "依頼の印を確かめられませんでした";
      if (isAnnouncement) expect(await screen.findByText(notice)).toBeTruthy();
      else expect(screen.queryByText(notice)).toBeNull();
      expect(screen.queryByRole("button", { name: mark })).toBeNull();
    },
  );

  it("#481 7-2 AC-6: スレッドが閉じているときは部屋に印の取得失敗を知らせ、回復すれば消す", async () => {
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
        errorResponse(500),
      ),
    );
    const { client } = showChannel({ isAnnouncement: true, withThread: false });
    const notice = "依頼の印を確かめられませんでした";
    await screen.findByText(notice);
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
    );
    await act(() => client.invalidateQueries({ queryKey: marksKey }));
    expect(screen.queryByText(notice)).toBeNull();
  });

  it.each([false, true])(
    "#481 7-2 AC-6: 新しい要約にない種類の詳細を残さない（詳細の応答が後=%s）",
    async (detailArrivesLast) => {
      const later = gate();
      let detailRequested = false;
      const laterReason = "[UNIT_TEST_481] 別の依頼者が入力した理由";
      server.use(
        http.get(`/api/messages/${parent.id}/change-requests`, async () => {
          detailRequested = true;
          if (detailArrivesLast) await later.done;
          return HttpResponse.json({
            items: [
              detail,
              {
                ...detail,
                id: "01JTEST0000000000000000482",
                kind: "delete",
                reason: laterReason,
              },
            ],
          });
        }),
      );
      const { client, user } = showChannel();
      const thread = within(
        await screen.findByRole("region", { name: "スレッド" }),
      );
      try {
        await user.click(await thread.findByRole("button", { name: mark }));
        await waitFor(() => expect(detailRequested).toBe(true));
        if (!detailArrivesLast) await thread.findByText(laterReason);
        await act(async () => {
          await client.invalidateQueries({
            queryKey: ["change-requests", ROOM_ID, "marks"],
          });
        });
        await act(async () => later.release());
        await waitFor(() => expect(openKeys(client)).toEqual([]));
        expect(thread.queryByText(laterReason)).toBeNull();
      } finally {
        later.release();
      }
    },
  );

  it("#481 7-2 AC-6: 部屋を開き直した後でも削除応答で現在の詳細を閉じる", async () => {
    const deleted = gate();
    const marks = gate();
    let deleteSent = false;
    let deleteConfirmed = false;
    let refreshingMarks = false;
    const first = showChannel({ moderation: "admin" });
    server.use(
      http.delete(`/api/messages/${parent.id}`, async () => {
        deleteSent = true;
        await deleted.done;
        deleteConfirmed = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, async () => {
        if (deleteConfirmed) {
          refreshingMarks = true;
          await marks.done;
        }
        return HttpResponse.json({
          items: [{ messageId: parent.id, kind: "edit" }],
          nextCursor: null,
        });
      }),
    );
    try {
      const room = within(
        await screen.findByRole("log", { name: "メッセージ一覧" }),
      );
      await first.user.click(await room.findByRole("button", { name: "削除" }));
      const dialog = within(
        await screen.findByRole("dialog", { name: "お知らせの投稿の削除" }),
      );
      await first.user.type(
        dialog.getByRole("textbox", { name: "理由" }),
        "[UNIT_TEST_481] 削除します",
      );
      await first.user.click(dialog.getByRole("button", { name: "削除する" }));
      await waitFor(() => expect(deleteSent).toBe(true));

      first.unmount();
      const second = showChannel({ client: first.client, moderation: "admin" });
      const thread = within(
        await screen.findByRole("region", { name: "スレッド" }),
      );
      await second.user.click(
        await thread.findByRole("button", { name: mark }),
      );
      await thread.findByText(reason);
      await act(async () => deleted.release());
      await waitFor(() => expect(openKeys(first.client)).toEqual([]));
      expect(thread.queryByText(reason)).toBeNull();
      expect(thread.queryByRole("button", { name: mark })).toBeNull();
      await waitFor(() => expect(refreshingMarks).toBe(true));
      await act(async () => marks.release());
      await waitFor(() =>
        expect(
          first.client.getQueryState(["change-requests", ROOM_ID, "marks"])
            ?.fetchStatus,
        ).toBe("idle"),
      );
    } finally {
      deleted.release();
      marks.release();
    }
  });

  it("#481 AC-3: 閉じる操作でその回のクエリを直ちに消し、開き直すと取得し直す", async () => {
    const { client, user } = showChannel();
    const button = await within(
      await screen.findByRole("region", { name: "スレッド" }),
    ).findByRole("button", { name: mark });
    await user.click(button);
    await screen.findByText(reason);
    const [first] = openKeys(client);
    expect(first).toBeDefined();
    await user.click(button);
    expect(openKeys(client)).toEqual([]);
    expect(screen.queryByText(reason)).toBeNull();
    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, () =>
        HttpResponse.json({
          items: [{ ...detail, reason: "開き直した後の理由" }],
        }),
      ),
    );
    await user.click(button);
    await screen.findByText("開き直した後の理由");
    expect(openKeys(client)[0]?.queryKey).not.toEqual(first?.queryKey);
  });

  it("#481 AC-3: 片方の403で、もう片方の遅い成功を表示せず両方のクエリを消す", async () => {
    let reads = 0;
    const later = gate();
    const signals: { aborted: boolean }[] = [];
    const interceptor = apiClient.interceptors.request.use((config) => {
      if (
        config.url?.endsWith("/change-requests") &&
        config.signal !== undefined
      )
        signals.push(config.signal);
      return config;
    });
    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, async () => {
        reads += 1;
        if (reads === 2) return errorResponse(403);
        await later.done;
        return visibleDetail();
      }),
    );
    const { client, user } = showChannel();
    try {
      await waitFor(() =>
        expect(screen.getAllByRole("button", { name: mark })).toHaveLength(2),
      );
      const [room, thread] = screen.getAllByRole("button", {
        name: mark,
      });
      if (!room || !thread) throw new Error("部屋とスレッドの印が必要です");
      await user.click(room);
      await waitFor(() => expect(reads).toBe(1));
      await user.click(thread);
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(openKeys(client)).toEqual([]));
      expect(signals[0]?.aborted).toBe(true);
      await act(async () => later.release());
      expect(screen.queryByText(reason)).toBeNull();
      expect(screen.queryByText(requester)).toBeNull();
    } finally {
      apiClient.interceptors.request.eject(interceptor);
      later.release();
    }
  });

  it("#481 7-2 AC-6: 同じ投稿の403を通知した時点で表示済みの回のクエリも取り除く", async () => {
    const { client, user } = showChannel();
    const room = within(
      await screen.findByRole("log", { name: "メッセージ一覧" }),
    );
    const thread = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    await user.click(await room.findByRole("button", { name: mark }));
    await room.findByText(reason);
    server.use(
      http.get(`/api/messages/${parent.id}/change-requests`, () =>
        errorResponse(403),
      ),
    );
    let keysAtDenial: number | undefined;
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query.queryKey[0] === "change-request-detail"
      )
        keysAtDenial = openKeys(client).length;
    });
    try {
      await user.click(await thread.findByRole("button", { name: mark }));
      await waitFor(() => expect(keysAtDenial).toBe(0));
      expect(room.queryByText(reason)).toBeNull();
      expect(room.queryByText(requester)).toBeNull();
    } finally {
      unsubscribe();
    }
  });

  it.each([403, 404])(
    "#481 7-2 AC-6・C-240(5): 部屋の一覧の%sで中身とキャッシュを捨てて一覧へ戻り、回復後は開き直せる",
    async (status) => {
      const { client, user } = showChannel({
        isAnnouncement: true,
        showListOnDenial: true,
      });
      const thread = within(
        await screen.findByRole("region", { name: "スレッド" }),
      );
      await user.click(await thread.findByRole("button", { name: mark }));
      await thread.findByText(reason);
      server.use(
        http.get(`/api/rooms/${ROOM_ID}/messages`, () => errorResponse(status)),
      );
      await act(async () => {
        await client.invalidateQueries({
          queryKey: ["messages", "room", ROOM_ID],
        });
      });
      const reopen = await screen.findByRole("link", {
        name: "お知らせを開き直す",
      });
      expect(screen.getByTestId("url").textContent).toBe("/channels");
      expect(openKeys(client)).toEqual([]);
      expect(
        client.getQueryState(["messages", "room", ROOM_ID]),
      ).toBeUndefined();
      expect(client.getQueryState(threadKey)).toBeUndefined();
      expect(screen.queryByText("[UNIT_TEST_481]お知らせ")).toBeNull();
      expect(screen.queryByText(reason)).toBeNull();
      expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
      respondMessages([parent]);
      await user.click(reopen);
      const reopenedThread = within(
        await screen.findByRole("region", { name: "スレッド" }),
      );
      const button = await reopenedThread.findByRole("button", { name: mark });
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(reopenedThread.queryByText(reason)).toBeNull();
      await user.click(button);
      await reopenedThread.findByText(reason);
    },
  );

  it("#481 AC-3・#505 C-240-5: 同じURLのスレッドが404になったら開き直すまで戻さず、開き直しても詳細は閉じたままにする", async () => {
    const { client, user } = showChannel();
    const pane = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    await user.click(await pane.findByRole("button", { name: mark }));
    await pane.findByText(reason);
    server.use(
      http.get(`/api/messages/${parent.id}/replies`, () => errorResponse(404)),
    );
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["messages", "thread", parent.id],
      });
    });
    expect(openKeys(client)).toEqual([]);
    await pane.findByText("スレッドが見つかりません");
    respondReplies({ parent, replies: [] });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["messages", "thread", parent.id],
      });
    });
    expect(pane.getByText("スレッドが見つかりません")).toBeDefined();
    expect(pane.queryByText(reason)).toBeNull();
    await user.click(pane.getByRole("button", { name: "スレッドを閉じる" }));
    const room = within(screen.getByRole("log", { name: "メッセージ一覧" }));
    await user.click(room.getByRole("button", { name: /の投稿に返信する/ }));
    const reopened = within(
      await screen.findByRole("region", { name: "スレッド" }),
    );
    expect(
      (await reopened.findByRole("button", { name: mark })).getAttribute(
        "aria-expanded",
      ),
    ).toBe("false");
    expect(reopened.queryByText(reason)).toBeNull();
  });

  it.each([true, false])(
    "#481 AC-2: 本人の削除=%s の204を受けると印の取り直しを待たず詳細を破棄する",
    async (own) => {
      const later = gate();
      let confirmed = false;
      const { user, client } = showChannel({
        own,
        moderation: own ? null : "admin",
      });
      server.use(
        http.delete(`/api/messages/${parent.id}`, () => {
          confirmed = true;
          return new HttpResponse(null, { status: 204 });
        }),
        http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, async () => {
          if (confirmed) await later.done;
          return HttpResponse.json({
            items: [{ messageId: parent.id, kind: "edit" }],
            nextCursor: null,
          });
        }),
      );
      try {
        const pane = within(
          await screen.findByRole("region", { name: "スレッド" }),
        );
        await user.click(await pane.findByRole("button", { name: mark }));
        await pane.findByText(reason);
        const room = within(
          screen.getByRole("log", { name: "メッセージ一覧" }),
        );
        await user.click(await room.findByRole("button", { name: "削除" }));
        const dialog = within(
          screen.getByRole("dialog", {
            name: own ? "メッセージの削除" : "お知らせの投稿の削除",
          }),
        );
        if (!own)
          await user.type(
            dialog.getByRole("textbox", { name: "理由" }),
            "テストの直接削除の理由",
          );
        await user.click(dialog.getByRole("button", { name: "削除する" }));
        await waitFor(() => expect(confirmed).toBe(true));
        await waitFor(() => expect(openKeys(client)).toEqual([]));
        expect(screen.queryByText(reason)).toBeNull();
        expect(screen.queryByText(requester)).toBeNull();
        expect(screen.queryByRole("button", { name: mark })).toBeNull();
        expect(screen.getAllByText(mark).length).toBeGreaterThan(0);
        await act(async () => later.release());
        await waitFor(() =>
          expect(
            client.getQueryState(["change-requests", ROOM_ID, "marks"])
              ?.fetchStatus,
          ).toBe("idle"),
        );
      } finally {
        later.release();
      }
    },
  );

  it("#481 AC-3: 確かめ始めた時刻と決着の時刻が同じでも新しい要約を使う", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    let duplicate = false;
    server.use(
      http.post(`/api/messages/${parent.id}/change-requests`, () => {
        duplicate = true;
        return HttpResponse.json(
          { code: "CONFLICT", message: "すでに依頼されています" },
          { status: 409 },
        );
      }),
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
        HttpResponse.json({
          items: duplicate ? [{ messageId: parent.id, kind: "edit" }] : [],
          nextCursor: null,
        }),
      ),
    );
    try {
      const { user } = showChannel({ moderation: "owner" });
      const room = within(
        await screen.findByRole("log", { name: "メッセージ一覧" }),
      );
      await user.click(
        await room.findByRole("button", { name: /投稿の編集を依頼$/ }),
      );
      await user.click(screen.getByRole("button", { name: "依頼する" }));
      await screen.findByText("この投稿には、未処理の編集の依頼があります");
      expect(screen.queryByText("すでに依頼されています")).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it("#481 7-2 AC-6: 入力中に同じ依頼が見つかっても書きかけを読める", async () => {
    let duplicate = false;
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
        HttpResponse.json({
          items: duplicate ? [{ messageId: parent.id, kind: "edit" }] : [],
          nextCursor: null,
        }),
      ),
    );
    const { client, user } = showChannel({ moderation: "owner" });
    const room = within(
      await screen.findByRole("log", { name: "メッセージ一覧" }),
    );
    await user.click(
      await room.findByRole("button", { name: /投稿の編集を依頼$/ }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "お知らせの投稿の編集の依頼" }),
    );
    const reasonField = dialog.getByRole("textbox", { name: "理由" });
    await user.type(reasonField, "テスト481の書きかけ");
    duplicate = true;
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["change-requests", ROOM_ID, "marks"],
      });
    });
    await dialog.findByText("すでに編集が依頼されています");
    const draftField = dialog.getByRole("textbox", { name: "理由" });
    if (!(draftField instanceof HTMLTextAreaElement))
      throw new Error("理由の入力欄が必要です");
    expect(draftField.value).toBe("テスト481の書きかけ");
    expect(draftField.readOnly).toBe(true);
    expect(dialog.queryByRole("button", { name: "依頼する" })).toBeNull();
  });

  it.each([false, true])(
    "#481 AC-3: 51ページ目の印を画面と確かめ直しに反映する（確かめ直し=%s）",
    async (check) => {
      let returnPages = !check;
      const pages: number[] = [];
      server.use(
        http.post(`/api/messages/${parent.id}/change-requests`, () => {
          returnPages = true;
          return HttpResponse.json(
            { code: "CONFLICT", message: "すでに依頼されています" },
            { status: 409 },
          );
        }),
        http.get(
          `/api/rooms/${ROOM_ID}/change-request-marks`,
          ({ request }) => {
            if (!returnPages)
              return HttpResponse.json({ items: [], nextCursor: null });
            const cursor = new URL(request.url).searchParams.get("cursor");
            const page = Number(cursor ?? "0");
            pages.push(page);
            return HttpResponse.json({
              items: Array.from({ length: 100 }, (_, index) => ({
                messageId:
                  page === 50 && index === 0
                    ? parent.id
                    : `testpost_481_${page}_${index}`,
                kind: "edit",
              })),
              nextCursor: page === 50 ? null : String(page + 1),
            });
          },
        ),
      );
      const { user } = showChannel({ moderation: "owner" });
      const room = within(
        await screen.findByRole("log", { name: "メッセージ一覧" }),
      );
      if (check) {
        await user.click(
          await room.findByRole("button", { name: /投稿の編集を依頼$/ }),
        );
        await user.click(screen.getByRole("button", { name: "依頼する" }));
        await screen.findByText("この投稿には、未処理の編集の依頼があります");
      }
      await room.findByRole("button", { name: mark });
      expect(pages).toEqual(Array.from({ length: 51 }, (_, index) => index));
    },
  );
});
