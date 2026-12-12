import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link, Route, Routes, useParams } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys, type SessionInfo } from "../auth";
import {
  apiErrorResponse,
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
import { channelKeys } from "./api/query-keys";
import { ChannelDetailView } from "./index";

const parent = message(480, { author: OTHER_AUTHOR, replyCount: 1 });
const child = reply(parent, 481, { author: OTHER_AUTHOR });
const placeholder = "このメッセージは削除されました";
const reason = "掲示内容を差し替えるため";
const nextRoom = "01JTESTROOM00000000000R480";
const nextName = "[UNIT_TEST_480]別のお知らせ";
const nextMessage = message(482, { roomId: nextRoom, author: OTHER_AUTHOR });

function RoutedChannel() {
  const { channelId } = useParams();
  if (channelId === undefined) throw new Error("チャンネルIDがありません");
  return <ChannelDetailView channelId={channelId} />;
}

function showChannel({
  moderation = "admin",
  joined = false,
  readOnly = false,
  own = false,
  deleted = false,
  navigate = false,
  client = newClient(),
}: {
  moderation?: "admin" | "owner" | null;
  joined?: boolean;
  readOnly?: boolean;
  own?: boolean;
  deleted?: boolean;
  navigate?: boolean;
  client?: ReturnType<typeof newClient>;
} = {}) {
  const messageState = {
    ...(own ? { author: { ...SELF, isActive: true } } : {}),
    ...(deleted ? { body: null, deleted: true } : {}),
  };
  const root = { ...parent, ...messageState };
  const response = { ...child, ...messageState };
  const detail = (roomId: string) => ({
    id: roomId,
    roomId,
    name: roomId === nextRoom ? nextName : "[UNIT_TEST_480]お知らせ",
    description: "",
    visibility: "public",
    departmentId: "dept480",
    isCaseChannel: false,
    caseId: null,
    moderation,
    joined,
    canPost: joined,
    readOnly,
    archived: false,
    version: 1,
    manage: { canRename: false, canEditDescription: false, canArchive: false },
    ...(joined ? { memberCount: 1, members: [SELF] } : {}),
  });
  server.use(
    http.get("/api/channels/:channelId", ({ params }) =>
      HttpResponse.json(detail(String(params.channelId))),
    ),
  );
  const room = respondMessages([root]);
  const thread = respondReplies({
    parent: root,
    replies: [response],
    joined,
    roomWritable: joined && !readOnly,
    replyBlockedReason: joined ? null : "not_joined",
  });
  respondThreadReadOnly();
  server.use(
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  if (navigate) {
    client.setQueryData(channelKeys.detail(nextRoom), detail(nextRoom));
    server.use(
      http.get(`/api/rooms/${nextRoom}/messages`, () =>
        HttpResponse.json({
          items: [nextMessage],
          nextCursor: null,
          hasMore: false,
        }),
      ),
    );
  }
  return {
    room,
    thread,
    ...renderInApp(
      navigate ? (
        <>
          <Link to={`/channels/${nextRoom}`}>別のお知らせを開く</Link>
          <Routes>
            <Route path="/channels/:channelId" element={<RoutedChannel />} />
          </Routes>
        </>
      ) : (
        <ChannelDetailView channelId={ROOM_ID} />
      ),
      {
        path: `/channels/${ROOM_ID}?thread=${parent.id}`,
        client,
      },
    ),
  };
}

function deferred() {
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { done, release };
}

function setupDelete(
  response: () => Response | Promise<Response> = () =>
    new HttpResponse(null, { status: 204 }),
) {
  const calls: { id: string; body: unknown }[] = [];
  server.use(
    http.delete("/api/messages/:messageId", async ({ params, request }) => {
      calls.push({ id: String(params.messageId), body: await request.json() });
      return response();
    }),
  );
  return calls;
}

const pane = () => screen.getByRole("region", { name: "スレッド" });
const findPane = () => screen.findByRole("region", { name: "スレッド" });

async function openDelete(
  user: ReturnType<typeof renderInApp>["user"],
  occurrence = 0,
) {
  const buttons = await screen.findAllByRole("button", { name: "削除" });
  const button = buttons[occurrence];
  if (!button) throw new Error("削除ボタンが見つかりませんでした");
  await user.click(button);
  return within(screen.getByRole("dialog", { name: "お知らせの投稿の削除" }));
}

beforeEach(respondSelf);

describe("#480 お知らせの投稿の直接削除", () => {
  it("#480 7-2 AC-8: 理由に NUL が入っていると入力欄にエラーを出し送信しない", async () => {
    const { user } = showChannel();
    const calls = setupDelete();
    const dialog = await openDelete(user);
    fireEvent.change(dialog.getByRole("textbox", { name: "理由" }), {
      target: { value: "理由\0続き" },
    });
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await dialog.findByText("理由に使用できない文字があります");
    expect(calls).toEqual([]);
  });

  it("#480: 入力を変えずキャンセルすると削除を送信しない", async () => {
    const { user } = showChannel();
    const calls = setupDelete();
    const dialog = await openDelete(user);
    await user.click(dialog.getByRole("button", { name: "キャンセル" }));
    expect(
      screen.queryByRole("dialog", { name: "お知らせの投稿の削除" }),
    ).toBeNull();
    expect(calls).toEqual([]);
  });

  it("#480: スレッド内の再試行で取得に成功すると返信の削除を反映する", async () => {
    const { user } = showChannel();
    setupDelete(() => apiErrorResponse(409, "CONFLICT", "先に削除されました"));
    const thread = within(await findPane());
    await thread.findByText(child.body ?? "");
    const dialog = await openDelete(user, 2);
    const read = vi.fn(() =>
      HttpResponse.json({
        parent,
        items: [{ ...child, body: null, deleted: true }],
        nextCursor: null,
        hasMore: false,
        joined: false,
        roomWritable: false,
        caseRoom: false,
        caseId: null,
        replyBlockedReason: "not_joined",
      }),
    );
    let canRecover = false;
    server.use(
      http.get("/api/messages/:messageId/replies", ({ request }) => {
        if (new URL(request.url).searchParams.has("after"))
          return HttpResponse.json({
            parent,
            items: [],
            hasMore: false,
            joined: false,
            roomWritable: false,
            caseRoom: false,
            caseId: null,
            replyBlockedReason: "not_joined",
          });
        return canRecover
          ? read()
          : apiErrorResponse(503, "UNAVAILABLE", "取得を再試行してください");
      }),
    );
    await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await thread.findByText("先に削除されました");
    const retry = await thread.findByRole("button", {
      name: "もう一度確かめる",
    });
    canRecover = true;
    await user.click(retry);
    await thread.findByText("この投稿は削除されています");
    expect(thread.getByText(placeholder)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "#480: スレッドの開閉に応じて手前に完了案内を表示する（開いている %s）",
    async (threadOpen) => {
      const { user } = showChannel();
      setupDelete();
      const thread = within(await findPane());
      await thread.findByText(child.body ?? "");
      if (!threadOpen) {
        await user.click(
          thread.getByRole("button", { name: "スレッドを閉じる" }),
        );
        await waitFor(() =>
          expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull(),
        );
      }
      const dialog = await openDelete(user, threadOpen ? 1 : 0);
      await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
      await user.click(dialog.getByRole("button", { name: "削除する" }));
      const notice = await screen.findByText("削除しました");
      if (threadOpen) expect(pane().contains(notice)).toBe(true);
      else
        expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
    },
  );

  it("#480・#505 C-240-2: 一覧の取得に失敗している間は本文を出さず、復旧後は削除済みを出す", async () => {
    const { user, client } = showChannel();
    setupDelete();
    await screen.findByRole("log", { name: "メッセージ一覧" });
    const dialog = await openDelete(user);
    let recovering = false;
    server.use(
      http.get(`/api/rooms/${ROOM_ID}/messages`, () =>
        recovering
          ? HttpResponse.json({
              items: [{ ...parent, deleted: true, body: null }],
              nextCursor: null,
              hasMore: false,
            })
          : apiErrorResponse(503, "UNAVAILABLE", "一覧の取得に失敗しました"),
      ),
    );
    const refresh = () =>
      client.refetchQueries({ queryKey: ["messages", "room", ROOM_ID] });
    await act(refresh);
    const warning = "一覧の取得に失敗しました";
    await screen.findByText(warning);
    await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await screen.findByText("削除しました");
    expect(screen.queryByRole("log", { name: "メッセージ一覧" })).toBeNull();
    expect(screen.getByText(warning)).toBeTruthy();
    recovering = true;
    await act(refresh);
    await waitFor(() => expect(screen.queryByText(warning)).toBeNull());
    const room = within(
      await screen.findByRole("log", { name: "メッセージ一覧" }),
    );
    expect(room.getByText(placeholder)).toBeTruthy();
    expect(room.queryByText(parent.body)).toBeNull();
  });

  it("#480 7-2 AC-9: 未参加の管理者に部屋、スレッドの親、返信の削除を出す", async () => {
    showChannel();
    await within(await findPane()).findByText(child.body ?? "");
    expect(screen.getAllByRole("button", { name: "削除" })).toHaveLength(3);
    expect(
      within(pane()).getAllByRole("button", { name: "削除" }),
    ).toHaveLength(2);
  });

  it.each([
    { moderation: "owner" },
    { moderation: null },
    { readOnly: true },
    { own: true },
    { deleted: true },
  ] as const)(
    "#480 7-2 AC-3: 対象外（%j）の部屋・親・返信には直接削除を出さない",
    async (options) => {
      showChannel(options);
      const thread = within(await findPane());
      if ("deleted" in options) await thread.findAllByText(placeholder);
      else await thread.findByText(child.body ?? "");
      expect(screen.queryAllByRole("button", { name: "削除" })).toHaveLength(0);
    },
  );

  it("#480 7-2 AC-3: セッションの本人が判明するまで削除を出さない", async () => {
    const response = deferred();
    server.use(
      http.get("/api/auth/session", async () => {
        await response.done;
        return HttpResponse.json({
          user: SELF,
          permissions: [],
          mustChangePassword: false,
          reauthenticatedAt: null,
        });
      }),
    );
    showChannel({ client: newClient(false) });
    await within(await findPane()).findByText(child.body ?? "");
    expect(screen.queryAllByRole("button", { name: "削除" })).toHaveLength(0);
    response.release();
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "削除" })).toHaveLength(3),
    );
  });

  it.each([
    ["部屋", "ダイアログ"],
    ["部屋", "案内"],
    ["利用者", "ダイアログ"],
    ["利用者", "案内"],
  ] as const)(
    "#480 7-2 AC-3: %s が替わると前の%sを持ち越さない",
    async (boundary, previous) => {
      const { user, client } = showChannel({ navigate: true });
      const calls = setupDelete();
      const dialog = await openDelete(user);
      if (previous === "案内") {
        await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
        await user.click(dialog.getByRole("button", { name: "削除する" }));
        await screen.findByText("削除しました");
      }

      if (boundary === "部屋") {
        await user.click(
          screen.getByRole("link", { name: "別のお知らせを開く" }),
        );
        await screen.findByRole("heading", { name: nextName });
      } else {
        const nextSession = {
          user: { ...SELF, id: "01JTESTUSER000000000000480" },
          permissions: [],
          mustChangePassword: false,
          reauthenticatedAt: new Date().toISOString(),
        };
        server.use(
          http.get("/api/auth/session", () => HttpResponse.json(nextSession)),
        );
        act(() => {
          client.setQueryData<SessionInfo>(authKeys.session, nextSession);
        });
      }

      expect(
        screen.queryByRole("dialog", { name: "お知らせの投稿の削除" }),
      ).toBeNull();
      expect(screen.queryByText("削除しました")).toBeNull();
      const fresh = await openDelete(user);
      expect(
        fresh.getByRole<HTMLTextAreaElement>("textbox", { name: "理由" }).value,
      ).toBe("");
      if (boundary === "部屋") {
        await user.type(fresh.getByRole("textbox", { name: "理由" }), reason);
        await user.click(fresh.getByRole("button", { name: "削除する" }));
        await screen.findByText("削除しました");
        expect(calls.at(-1)?.id).toBe(nextMessage.id);
      }
    },
  );

  it("#480 7-2 AC-3: 親の削除は部屋とスレッドに反映され、返信入力欄が閉じる", async () => {
    const { user } = showChannel({ joined: true });
    const calls = setupDelete();
    await within(await findPane()).findByRole("textbox", { name: "返信" });
    const dialog = await openDelete(user);
    await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await screen.findByText("削除しました");
    expect(calls).toEqual([{ id: parent.id, body: { reason } }]);
    expect(screen.getAllByText(placeholder)).toHaveLength(2);
    expect(within(pane()).queryByRole("textbox", { name: "返信" })).toBeNull();
    expect(within(pane()).getByText(child.body ?? "")).toBeDefined();
  });

  it("#480 7-2 AC-3: 返信の削除は開いているスレッドの対象行に反映される", async () => {
    const { user } = showChannel();
    const calls = setupDelete();
    await within(await findPane()).findByText(child.body ?? "");
    const dialog = await openDelete(user, 2);
    await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await within(pane()).findByText(placeholder);
    expect(calls).toEqual([{ id: child.id, body: { reason } }]);
    expect(screen.getAllByText(parent.body)).toHaveLength(2);
  });

  it("#480 7-2 AC-8: 空の理由で送らず、422 の理由のエラーは入力欄に出す", async () => {
    const { user } = showChannel();
    const calls = setupDelete(() =>
      HttpResponse.json(
        {
          code: "VALIDATION_ERROR",
          message: "理由を確かめてください",
          fields: ["reason"],
        },
        { status: 422 },
      ),
    );
    const dialog = await openDelete(user);
    const input = dialog.getByRole("textbox", { name: "理由" });
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await waitFor(() =>
      expect(input.getAttribute("aria-invalid")).toBe("true"),
    );
    expect(calls).toEqual([]);
    await user.type(input, reason);
    await user.click(dialog.getByRole("button", { name: "削除する" }));
    await dialog.findByText("理由を確かめてください");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(calls).toHaveLength(1);
    expect(dialog.getByRole("textbox", { name: "理由" })).toBeDefined();
  });

  it.each([false, true])(
    "#480 7-2 AC-8: 再認証の中止またはセッションの切り替えで送信しない（切り替え %s）",
    async (switchUser) => {
      const client = newClient();
      client.setQueryData<SessionInfo>(
        authKeys.session,
        (session) => session && { ...session, reauthenticatedAt: null },
      );
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            user: SELF,
            permissions: [],
            mustChangePassword: false,
            reauthenticatedAt: null,
          }),
        ),
      );
      const { user } = showChannel({ client });
      const calls = setupDelete();
      const request = deferred();
      const response = deferred();
      server.use(
        http.post("/api/auth/reauthenticate", async () => {
          request.release();
          await response.done;
          return HttpResponse.json({
            reauthenticatedAt: new Date().toISOString(),
          });
        }),
      );
      const dialog = await openDelete(user);
      await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
      await user.click(dialog.getByRole("button", { name: "削除する" }));
      const reauth = within(
        await screen.findByRole("dialog", { name: "再認証" }),
      );
      if (switchUser) {
        await user.type(
          reauth.getByLabelText("パスワード"),
          "FAKE_SECRET_FOR_TEST_480",
        );
        await user.click(reauth.getByRole("button", { name: "再認証" }));
        await request.done;
        await act(async () => {
          client.setQueryData<SessionInfo>(
            authKeys.session,
            (session) =>
              session && {
                ...session,
                user: { ...session.user, id: "testuser_480_other" },
              },
          );
          response.release();
        });
      } else {
        await user.click(reauth.getByRole("button", { name: "キャンセル" }));
        expect(dialog.getByRole("textbox", { name: "理由" })).toBeDefined();
      }
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
      );
      expect(calls).toEqual([]);
      expect(screen.queryByText("今の状態を確かめています")).toBeNull();
    },
  );

  it.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [500, "INTERNAL"],
    [0, "NETWORK"],
  ] as const)(
    "#480 7-2 AC-3: %s %s に応じて対象の状態を確認する",
    async (status, code) => {
      const { user } = showChannel();
      setupDelete(() =>
        status === 0
          ? HttpResponse.error()
          : apiErrorResponse(status, code, "削除の応答です"),
      );
      await within(await findPane()).findByText(child.body ?? "");
      const dialog = await openDelete(user);
      await user.type(dialog.getByRole("textbox", { name: "理由" }), reason);
      const reloaded = deferred();
      const result = vi.fn(async () => {
        await reloaded.done;
        return HttpResponse.json({
          parent: { ...parent, deleted: true, body: null },
          items: [child],
          nextCursor: null,
          hasMore: false,
          joined: false,
          roomWritable: false,
          caseRoom: false,
          caseId: null,
          replyBlockedReason: "deleted_parent",
        });
      });
      server.use(
        http.get("/api/messages/:messageId/replies", ({ request }) => {
          if (new URL(request.url).searchParams.has("after"))
            return HttpResponse.json({
              parent,
              items: [],
              hasMore: false,
              joined: false,
              roomWritable: false,
              caseRoom: false,
              caseId: null,
              replyBlockedReason: "not_joined",
            });
          return result();
        }),
      );
      try {
        await user.click(dialog.getByRole("button", { name: "削除する" }));
        if (status === 403 || status === 404) {
          await screen.findByText("削除の応答です");
          expect(result).not.toHaveBeenCalled();
          return;
        }
        expect(
          (await screen.findByText("今の状態を確かめています")).getAttribute(
            "role",
          ),
        ).toBe("status");
        expect(screen.queryByText("この投稿は削除されています")).toBeNull();
        reloaded.release();
        await screen.findByText("この投稿は削除されています");
        expect(screen.getAllByText(placeholder)).toHaveLength(2);
      } finally {
        reloaded.release();
      }
    },
  );
});
