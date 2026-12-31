import { act, screen, waitFor, within } from "@testing-library/react";
import { useQuery } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { Profiler, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { Link, Route, Routes, useLocation } from "react-router";
import { expect, it, vi } from "vitest";
import { authKeys } from "../auth";
import { deferred } from "../../test/channel-admin-handlers";
import { message } from "../../test/message-handlers";
import { server } from "../../test/server";
import { newClient, renderInApp, respondSelf } from "../../test/thread-harness";
import { messageKeys, type ThreadRepliesData } from "../messages";
import { channelKeys } from "./api/query-keys";
import { ChannelAccessDeniedNotice, ChannelDetailView } from "./index";

const ROOM = "01JTESTROOM00000000000R498";
const OTHER_ROOM = "01JTESTROOM00000000000R497";
const NAME = "[UNIT_TEST]#498 閲覧中のチャンネル";
const DESCRIPTION = "[UNIT_TEST]#498 閲覧中の説明";
const MEMBER = "testuser_498_detail_member";
const ACCESS_LOST_NOTICE =
  "このチャンネルを表示できなくなったため、チャンネルの一覧に移りました";
const PARENT = message(1, {
  roomId: ROOM,
  body: "[UNIT_TEST]#498 閲覧中の投稿",
});
const REPLY = message(2, {
  roomId: ROOM,
  body: "[UNIT_TEST]#498 閲覧中の返信",
  parentMessageId: PARENT.id,
});
const DETAIL = {
  id: ROOM,
  roomId: ROOM,
  name: NAME,
  description: DESCRIPTION,
  visibility: "public",
  departmentId: null,
  isCaseChannel: false,
  moderation: null,
  caseId: null,
  version: 1,
  manage: { canRename: false, canEditDescription: false, canArchive: true },
  readOnly: false,
  archived: false,
  joined: false,
  canPost: false,
};

const relatedLists = [
  ["unread", "counts"],
  ["threads", "list"],
  ["notifications", "unread-count"],
  ["personal-space", "folders", MEMBER],
  ["search", MEMBER, "messages", { q: "投稿" }, 1],
  ["channels", "list", {}],
] as const;

it("#499 AC-7（#498 U-8 A）: アーカイブの差分の取得で削除を知ると、本文とキャッシュを消す", async () => {
  respondSelf();
  let deleted = false;
  const requested = vi.fn();
  server.use(
    http.get(`/api/channels/${ROOM}`, () =>
      HttpResponse.json({ ...DETAIL, archived: true }),
    ),
    http.get(`/api/rooms/${ROOM}/messages`, ({ request }) => {
      requested(new URL(request.url).searchParams.get("after"));
      return deleted
        ? HttpResponse.json(
            {
              code: "CHANNEL_DELETED",
              message: "このチャンネルは削除されました",
            },
            { status: 404 },
          )
        : HttpResponse.json({ items: [PARENT], nextCursor: null });
    }),
  );
  const { client } = renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
  });
  await screen.findByText(PARENT.body);
  deleted = true;
  await act(async () => {
    await client.refetchQueries({
      queryKey: messageKeys.room(ROOM),
      exact: true,
    });
  });
  expect(
    await screen.findByText("このチャンネルは削除されました"),
  ).toBeDefined();
  expect(
    screen.getByRole("link", { name: "チャンネル一覧へ戻る" }),
  ).toBeDefined();
  expect(screen.queryByText(PARENT.body)).toBeNull();
  expect(requested).toHaveBeenLastCalledWith(PARENT.id);
  await waitFor(() =>
    expect(client.getQueryData(messageKeys.room(ROOM))).toBeUndefined(),
  );
});

function cachedThread(): ThreadRepliesData {
  return {
    parent: PARENT,
    replies: [REPLY],
    olderCursor: null,
    replyBlockedReason: "not_joined",
    joined: false,
    roomWritable: false,
    caseRoom: false,
    caseId: null,
  };
}

function RelatedList({
  queryKey,
  load,
}: {
  queryKey: readonly unknown[];
  load: () => Promise<string>;
}) {
  useQuery({ queryKey, queryFn: load, staleTime: Infinity });
  return null;
}

it("#498 2-6 AC-7（AC-4）: 削除を知ったら、使用中の一覧を取り直し未使用の一覧を破棄する", async () => {
  respondSelf();
  let purged = false;
  server.use(
    http.get(`/api/channels/${ROOM}`, () => HttpResponse.json(DETAIL)),
    http.get(`/api/rooms/${ROOM}/messages`, () =>
      purged
        ? HttpResponse.json(
            {
              code: "CHANNEL_DELETED",
              message: "このチャンネルは削除されました",
            },
            { status: 404 },
          )
        : HttpResponse.json({ items: [PARENT], nextCursor: null }),
    ),
  );
  const client = newClient();
  const load = vi.fn(async () => "更新後");
  for (const key of relatedLists) {
    client.setQueryData(key, "更新前");
    client.setQueryData([...key, "未使用"], "更新前");
  }
  const otherDetail = channelKeys.detail(OTHER_ROOM);
  client.setQueryData(otherDetail, {
    ...DETAIL,
    id: OTHER_ROOM,
    roomId: OTHER_ROOM,
  });
  const { unmount } = renderInApp(
    <>
      {relatedLists.map((key) => (
        <RelatedList key={key[0]} queryKey={key} load={load} />
      ))}
      <ChannelDetailView channelId={ROOM} />
    </>,
    { path: `/channels/${ROOM}`, client },
  );
  try {
    await screen.findByText(PARENT.body);
    purged = true;
    await act(async () => {
      await client.refetchQueries({
        queryKey: messageKeys.room(ROOM),
        exact: true,
      });
    });
    await waitFor(() => {
      for (const key of relatedLists) {
        expect(client.getQueryData(key)).toBe("更新後");
        expect(client.getQueryData([...key, "未使用"])).toBeUndefined();
      }
    });
    expect(client.getQueryData(otherDetail)).toMatchObject({ id: OTHER_ROOM });
  } finally {
    unmount();
    client.clear();
  }
});

it.each([
  ["CHANNEL_DELETED", "このチャンネルは削除済みです"],
  ["NOT_FOUND", "チャンネルが見つかりません"],
] as const)(
  "#498 2-6 AC-7（AC-5）: リンクから開いた詳細の %s は、該当する案内を出す",
  async (code, message) => {
    respondSelf();
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        HttpResponse.json(
          {
            code,
            message:
              code === "CHANNEL_DELETED"
                ? "このチャンネルは削除されました"
                : message,
          },
          { status: 404 },
        ),
      ),
    );
    const client = newClient();
    // 削除済みと分かったときは、前に開いたときの中身が残っていても取り除く。
    if (code === "CHANNEL_DELETED") {
      client.setQueryData(messageKeys.room(ROOM), [PARENT]);
      client.setQueryData(messageKeys.thread(PARENT.id), cachedThread());
    }
    const { unmount } = renderInApp(<ChannelDetailView channelId={ROOM} />, {
      path: `/channels/${ROOM}?thread=${PARENT.id}`,
      client,
    });
    try {
      expect(await screen.findByText(message)).toBeTruthy();
      if (code === "CHANNEL_DELETED")
        expect(
          screen
            .getByRole("link", { name: "チャンネル一覧へ戻る" })
            .getAttribute("href"),
        ).toBe("/channels");
      expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
      expect(screen.queryByText(REPLY.body)).toBeNull();
      await waitFor(() => {
        expect(client.getQueryState(messageKeys.room(ROOM))).toBeUndefined();
        expect(
          client.getQueryState(messageKeys.thread(PARENT.id)),
        ).toBeUndefined();
      });
    } finally {
      unmount();
      client.clear();
    }
  },
);

it("#498 2-6 AC-7（AC-5）: 前に開いた詳細が残っていても、削除済みのリンクは「削除済みです」と出す", async () => {
  respondSelf();
  const deleted = () =>
    HttpResponse.json(
      { code: "CHANNEL_DELETED", message: "このチャンネルは削除されました" },
      { status: 404 },
    );
  server.use(
    http.get(`/api/channels/${ROOM}`, deleted),
    http.get(`/api/rooms/${ROOM}/messages`, deleted),
  );
  const client = newClient();
  client.setQueryData(channelKeys.detail(ROOM), DETAIL);
  const { unmount } = renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
    client,
  });
  try {
    expect(
      await screen.findByText("このチャンネルは削除済みです"),
    ).toBeTruthy();
    expect(screen.queryByText("このチャンネルは削除されました")).toBeNull();
    expect(screen.queryByText(NAME)).toBeNull();
    await waitFor(() =>
      expect(client.getQueryState(channelKeys.detail(ROOM))).toBeUndefined(),
    );
  } finally {
    unmount();
    client.clear();
  }
});

it("#498 2-6 AC-7（AC-5）: 前に開いた詳細が残っていても、この画面で応答が返るまで名前と説明を描画しない", async () => {
  respondSelf();
  const detailResponse = deferred<Response>();
  server.use(
    http.get(`/api/channels/${ROOM}`, () => detailResponse.promise),
    http.get(`/api/rooms/${ROOM}/messages`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
  );
  const client = newClient();
  client.setQueryData(channelKeys.detail(ROOM), DETAIL);
  // 後で消える描画も見逃さないように、描画のたびに確かめる。
  const rendered: string[] = [];
  const { unmount } = renderInApp(
    <Profiler
      id="detail"
      onRender={() => rendered.push(document.body.textContent ?? "")}
    >
      <ChannelDetailView channelId={ROOM} />
    </Profiler>,
    { path: `/channels/${ROOM}`, client },
  );
  try {
    expect(screen.getByText("読み込み中です")).toBeTruthy();
    detailResponse.release(
      HttpResponse.json(
        { code: "CHANNEL_DELETED", message: "このチャンネルは削除されました" },
        { status: 404 },
      ),
    );
    expect(
      await screen.findByText("このチャンネルは削除済みです"),
    ).toBeTruthy();
    expect(rendered.length).toBeGreaterThan(0);
    for (const text of rendered) {
      expect(text).not.toContain(NAME);
      expect(text).not.toContain(DESCRIPTION);
    }
  } finally {
    unmount();
    client.clear();
  }
});

it.each(["一覧の定期取得", "詳細の取り直し"] as const)(
  "#498 2-6 AC-7（AC-4）: %s で削除を知ると中身を取り除き、遅れてきたスレッドを捨てる",
  async (source) => {
    respondSelf();
    const threadStarted = deferred<AbortSignal>();
    const threadResponse = deferred<Response>();
    let purged = false;
    const deleted = () =>
      HttpResponse.json(
        {
          code: "CHANNEL_DELETED",
          message: "このチャンネルは削除されました",
        },
        { status: 404 },
      );
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        purged && source === "詳細の取り直し"
          ? deleted()
          : HttpResponse.json({
              ...DETAIL,
              joined: true,
              memberCount: 1,
              members: [{ id: MEMBER, displayName: MEMBER }],
            }),
      ),
      http.get(`/api/rooms/${ROOM}/messages`, () =>
        purged && source === "一覧の定期取得"
          ? deleted()
          : HttpResponse.json({ items: [PARENT], nextCursor: null }),
      ),
      http.put(
        `/api/rooms/${ROOM}/read-position`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.get(`/api/messages/${PARENT.id}/replies`, ({ request }) => {
        threadStarted.release(request.signal);
        return threadResponse.promise;
      }),
    );
    const client = newClient();
    const otherKey = messageKeys.room(OTHER_ROOM);
    const otherMessages = [message(3, { roomId: OTHER_ROOM })];
    client.setQueryData(otherKey, otherMessages);
    const { unmount } = renderInApp(
      <Routes>
        <Route
          path="/channels/:channelId"
          element={<ChannelDetailView channelId={ROOM} />}
        />
        <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
      </Routes>,
      { path: `/channels/${ROOM}?thread=${PARENT.id}`, client },
    );
    try {
      expect(await screen.findByText(PARENT.body)).toBeTruthy();
      expect(screen.getByText(NAME)).toBeTruthy();
      expect(screen.getByText(DESCRIPTION)).toBeTruthy();
      expect(screen.getByText(MEMBER)).toBeTruthy();
      const request = await threadStarted.promise;
      purged = true;
      if (source === "詳細の取り直し") {
        await act(async () => {
          await client.refetchQueries({
            queryKey: channelKeys.detail(ROOM),
            exact: true,
          });
        });
      }
      expect(
        await screen.findByText(
          "このチャンネルは削除されました",
          {},
          { timeout: 4000 },
        ),
      ).toBeTruthy();
      for (const text of [NAME, DESCRIPTION, MEMBER, PARENT.body])
        expect(screen.queryByText(text)).toBeNull();
      expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
      expect(request.aborted).toBe(true);
      await act(async () => {
        threadResponse.release(
          HttpResponse.json({
            parent: PARENT,
            items: [REPLY],
            nextCursor: null,
            replyBlockedReason: "not_joined",
            joined: false,
            roomWritable: false,
            caseRoom: false,
            caseId: null,
          }),
        );
      });
      for (const queryKey of [
        channelKeys.detail(ROOM),
        messageKeys.room(ROOM),
        messageKeys.thread(PARENT.id),
      ])
        expect(client.getQueryCache().findAll({ queryKey })).toHaveLength(0);
      expect(screen.queryByText(REPLY.body)).toBeNull();
      expect(client.getQueryData(otherKey)).toEqual(otherMessages);
    } finally {
      threadResponse.release(new HttpResponse(null, { status: 404 }));
      unmount();
      client.clear();
    }
  },
);

function DenialCommitProbe({
  client,
  queryKey,
  onDenial,
}: {
  client: ReturnType<typeof newClient>;
  queryKey: readonly unknown[];
  onDenial: () => void;
}) {
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const cache = client.getQueryCache();
    return cache.subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        event.query === cache.find({ queryKey, exact: true })
      ) {
        onDenial();
        flushSync(() => setDenied(true));
      }
    });
  }, [client, queryKey, onDenial]);
  return <span hidden>{denied ? "取得拒否" : "取得中"}</span>;
}

it.each([
  { source: "一覧", status: 403 },
  { source: "一覧", status: 404 },
  { source: "詳細", status: 403 },
  { source: "詳細", status: 404 },
])(
  "#498 2-6 AC-7（再レビュー2）: $source の $status と同じ通知で別の描画が起きても中身とキャッシュを残さない",
  async ({ source, status }) => {
    respondSelf();
    const detail = channelKeys.detail(ROOM);
    const messages = messageKeys.room(ROOM);
    const queryKey = source === "一覧" ? messages : detail;
    let rejectRead = false;
    const denial = () =>
      HttpResponse.json(
        {
          code: status === 403 ? "FORBIDDEN" : "NOT_FOUND",
          message: "見つかりません",
        },
        { status },
      );
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        rejectRead && source === "詳細"
          ? denial()
          : HttpResponse.json({
              ...DETAIL,
              joined: true,
              memberCount: 1,
              members: [{ id: MEMBER, displayName: MEMBER }],
            }),
      ),
      http.put(
        `/api/rooms/${ROOM}/read-position`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.get(`/api/rooms/${ROOM}/messages`, () =>
        rejectRead && source === "一覧"
          ? denial()
          : HttpResponse.json({ items: [PARENT], nextCursor: null }),
      ),
    );
    const client = newClient();
    let notified = false;
    const commits: Array<{ content: boolean; cached: boolean }> = [];
    const { unmount } = renderInApp(
      <Routes>
        <Route
          path="/channels/:channelId"
          element={
            <Profiler
              id="channel"
              onRender={() => {
                if (notified)
                  commits.push({
                    content: [NAME, DESCRIPTION, MEMBER, PARENT.body].some(
                      (content) => screen.queryByText(content) !== null,
                    ),
                    cached: [detail, messages].some(
                      (key) => client.getQueryState(key) !== undefined,
                    ),
                  });
              }}
            >
              <ChannelDetailView channelId={ROOM} />
              <DenialCommitProbe
                client={client}
                queryKey={queryKey}
                onDenial={() => {
                  notified = true;
                }}
              />
            </Profiler>
          }
        />
        <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
      </Routes>,
      { path: `/channels/${ROOM}`, client },
    );
    try {
      await screen.findByText(PARENT.body);
      expect(screen.getByText(MEMBER)).toBeTruthy();
      rejectRead = true;
      await act(async () => {
        await client.refetchQueries({ queryKey, exact: true });
      });
      expect(commits[0]).toEqual({ content: false, cached: false });
      expect(await screen.findByText(ACCESS_LOST_NOTICE)).toBeTruthy();
    } finally {
      unmount();
      client.clear();
    }
  },
);

it("#498 2-6 AC-7（再レビュー5）: アーカイブの再認証中の閲覧拒否で再認証を閉じ、一覧へ移る", async () => {
  let rejectRead = false;
  const post = vi.fn(() => new HttpResponse(null, { status: 500 }));
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json({
        user: { id: MEMBER, displayName: MEMBER, loginId: MEMBER },
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      }),
    ),
    http.get(`/api/channels/${ROOM}`, () => HttpResponse.json(DETAIL)),
    http.get(`/api/rooms/${ROOM}/messages`, () =>
      rejectRead
        ? HttpResponse.json(
            { code: "NOT_FOUND", message: "見つかりません" },
            { status: 404 },
          )
        : HttpResponse.json({ items: [PARENT], nextCursor: null }),
    ),
    http.post(`/api/channels/${ROOM}/delete`, post),
  );
  const client = newClient();
  client.setQueryData(authKeys.session, {
    user: { id: MEMBER, displayName: MEMBER, loginId: MEMBER },
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
  const { user, unmount } = renderInApp(
    <Routes>
      <Route
        path="/channels/:channelId"
        element={<ChannelDetailView channelId={ROOM} />}
      />
      <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
    </Routes>,
    { path: `/channels/${ROOM}`, client },
  );
  try {
    await screen.findByText(PARENT.body);
    await user.click(screen.getByRole("button", { name: `${NAME}の操作` }));
    await user.click(screen.getByRole("menuitem", { name: "アーカイブ" }));
    const dialog = screen.getByRole("dialog", { name: /アーカイブしますか/ });
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(within(reauth).getByRole("heading").textContent).toBe(
      "チャンネルのアーカイブの再認証",
    );
    rejectRead = true;
    await act(async () => {
      await client.refetchQueries({
        queryKey: messageKeys.room(ROOM),
        exact: true,
      });
    });
    expect(await screen.findByText(ACCESS_LOST_NOTICE)).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    expect(screen.getByTestId("url").textContent).toBe("/channels");
    expect(post).not.toHaveBeenCalled();
  } finally {
    unmount();
    client.clear();
  }
});

it.each([403, 404])(
  "#498 2-6 AC-7（AC-2）: 一覧の %s で最初の描画から名前・参加者・本文・スレッドを外す",
  async (status) => {
    respondSelf();
    const threadStarted = deferred<AbortSignal>();
    const threadResponse = deferred<Response>();
    let canRead = true;
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        HttpResponse.json({
          ...DETAIL,
          joined: true,
          memberCount: 1,
          members: [{ id: MEMBER, displayName: MEMBER }],
        }),
      ),
      http.put(
        `/api/rooms/${ROOM}/read-position`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.get(`/api/rooms/${ROOM}/messages`, () =>
        canRead
          ? HttpResponse.json({ items: [PARENT], nextCursor: null })
          : HttpResponse.json(
              {
                code: status === 404 ? "NOT_FOUND" : "FORBIDDEN",
                message: "この操作はできません",
              },
              { status },
            ),
      ),
      http.get(`/api/messages/${PARENT.id}/replies`, ({ request }) => {
        threadStarted.release(request.signal);
        return threadResponse.promise;
      }),
    );
    const client = newClient();
    const otherKey = messageKeys.room(OTHER_ROOM);
    const otherMessages = [message(2, { roomId: OTHER_ROOM })];
    client.setQueryData(otherKey, otherMessages);
    client.setQueryData<ThreadRepliesData>(messageKeys.thread(PARENT.id), {
      parent: { ...PARENT, body: "[UNIT_TEST]#498 取り直し前のスレッドの親" },
      replies: [REPLY],
      olderCursor: null,
      replyBlockedReason: "not_joined",
      joined: false,
      roomWritable: false,
      caseRoom: false,
      caseId: null,
    });
    const denialCommits: boolean[] = [];
    const pendingArchive = deferred<void>();
    const unrelatedArchive = client
      .getMutationCache()
      .build(client, {
        mutationKey: ["channels", "detail", OTHER_ROOM, "archive"],
        mutationFn: () => pendingArchive.promise,
      })
      .execute(undefined);
    const { unmount } = renderInApp(
      <Routes>
        <Route
          path="/channels/:channelId"
          element={
            <Profiler
              id="channel"
              onRender={() => {
                if (!canRead && screen.queryByText(PARENT.body) === null)
                  denialCommits.push(
                    screen.queryByText(NAME) !== null ||
                      screen.queryByText(DESCRIPTION) !== null ||
                      screen.queryByText(MEMBER) !== null ||
                      screen.queryByText(REPLY.body) !== null ||
                      screen.queryByRole("region", { name: "スレッド" }) !==
                        null,
                  );
              }}
            >
              <ChannelDetailView channelId={ROOM} />
            </Profiler>
          }
        />
        <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
      </Routes>,
      { path: `/channels/${ROOM}?thread=${PARENT.id}`, client },
    );
    try {
      expect(await screen.findByText(PARENT.body)).toBeTruthy();
      expect(screen.getByText(NAME)).toBeTruthy();
      expect(screen.getByText(DESCRIPTION)).toBeTruthy();
      expect(screen.getByText(MEMBER)).toBeTruthy();
      expect(screen.getByText(REPLY.body)).toBeTruthy();
      const pending = await threadStarted.promise;

      canRead = false;
      await act(async () => {
        await client.refetchQueries({
          queryKey: messageKeys.room(ROOM),
          exact: true,
        });
      });
      expect(
        (await screen.findByText(ACCESS_LOST_NOTICE)).closest(
          '[role="status"]',
        ),
      ).not.toBeNull();
      expect(screen.getByTestId("url").textContent).toBe("/channels");
      expect(screen.queryByText(NAME)).toBeNull();
      expect(screen.queryByText(DESCRIPTION)).toBeNull();
      expect(screen.queryByText(PARENT.body)).toBeNull();
      expect(screen.queryByText(MEMBER)).toBeNull();
      expect(screen.queryByText(REPLY.body)).toBeNull();
      expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
      expect(denialCommits[0]).toBe(false);
      expect(pending.aborted).toBe(true);

      await act(async () => {
        threadResponse.release(
          HttpResponse.json({
            parent: PARENT,
            items: [],
            nextCursor: null,
            replyBlockedReason: "not_joined",
            joined: false,
            roomWritable: false,
            caseRoom: false,
            caseId: null,
          }),
        );
      });
      await waitFor(() => {
        expect(client.getQueryState(channelKeys.detail(ROOM))).toBeUndefined();
        expect(client.getQueryState(messageKeys.room(ROOM))).toBeUndefined();
        expect(
          client.getQueryState(messageKeys.thread(PARENT.id)),
        ).toBeUndefined();
      });
      expect(screen.queryByText(PARENT.body)).toBeNull();
      expect(client.getQueryData(otherKey)).toEqual(otherMessages);
    } finally {
      pendingArchive.release();
      await unrelatedArchive;
      threadResponse.release(new HttpResponse(null, { status: 404 }));
      unmount();
      client.clear();
    }
  },
);

function ChannelListNotice() {
  const state: unknown = useLocation().state;
  return (
    <>
      <ChannelAccessDeniedNotice />
      {state !== null &&
        typeof state === "object" &&
        "channelArchived" in state &&
        state.channelArchived === true && (
          <p role="status">アーカイブしました</p>
        )}
    </>
  );
}

it.each(["一覧で完了を知らせる", "別の画面に移った利用者を戻さない"])(
  "#498 2-6 AC-7（レビュー4）: 自分のアーカイブ後の取り直し中に404が届いたら%s",
  async (outcome) => {
    respondSelf();
    let archived = false;
    server.use(
      http.get(`/api/channels/${ROOM}`, () => HttpResponse.json(DETAIL)),
      http.get(`/api/rooms/${ROOM}/messages`, () =>
        archived
          ? HttpResponse.json(
              { code: "NOT_FOUND", message: "見つかりません" },
              { status: 404 },
            )
          : HttpResponse.json({ items: [PARENT], nextCursor: null }),
      ),
      http.post(`/api/channels/${ROOM}/delete`, () => {
        archived = true;
        return HttpResponse.json({
          id: ROOM,
          version: 2,
          deletedAt: "2026-12-10T00:00:00.000Z",
        });
      }),
    );
    const client = newClient();
    const refreshStarted = deferred<void>();
    const refresh = deferred<void>();
    const invalidate = client.invalidateQueries.bind(client);
    const spy = vi
      .spyOn(client, "invalidateQueries")
      .mockImplementation(async (filters, options) => {
        if (filters?.queryKey === channelKeys.all) {
          refreshStarted.release();
          await refresh.promise;
        }
        await invalidate(filters, options);
      });
    const { user, unmount } = renderInApp(
      <>
        <Link to="/other">別の画面</Link>
        <Routes>
          <Route
            path="/channels/:channelId"
            element={<ChannelDetailView channelId={ROOM} />}
          />
          <Route path="/channels" element={<ChannelListNotice />} />
          <Route path="/other" element={<p>別の画面を表示中</p>} />
        </Routes>
      </>,
      { path: `/channels/${ROOM}`, client },
    );
    try {
      await screen.findByText(PARENT.body);
      await user.click(screen.getByRole("button", { name: `${NAME}の操作` }));
      await user.click(screen.getByRole("menuitem", { name: "アーカイブ" }));
      const dialog = screen.getByRole("dialog", { name: /アーカイブしますか/ });
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await waitFor(() =>
        expect(spy).toHaveBeenCalledWith(
          expect.objectContaining({ queryKey: channelKeys.all }),
        ),
      );
      await refreshStarted.promise;
      expect(
        client.isMutating({
          mutationKey: ["channels", "detail", ROOM, "archive"],
          exact: true,
        }),
      ).toBe(1);

      await act(async () => {
        await client.refetchQueries({
          queryKey: messageKeys.room(ROOM),
          exact: true,
        });
      });
      await waitFor(() => expect(screen.queryByText(NAME)).toBeNull());
      expect(screen.getByTestId("url").textContent).toBe(`/channels/${ROOM}`);
      if (outcome === "別の画面に移った利用者を戻さない")
        await user.click(screen.getByRole("link", { name: "別の画面" }));
      await act(async () => refresh.release());
      await waitFor(() => expect(client.isMutating()).toBe(0));
      if (outcome === "別の画面に移った利用者を戻さない") {
        expect(screen.getByTestId("url").textContent).toBe("/other");
        expect(screen.queryByText("アーカイブしました")).toBeNull();
      } else {
        expect(await screen.findAllByText("アーカイブしました")).toHaveLength(
          1,
        );
      }
      expect(screen.queryByText(ACCESS_LOST_NOTICE)).toBeNull();
      expect(screen.queryByText("チャンネルが見つかりません")).toBeNull();
    } finally {
      refresh.release();
      spy.mockRestore();
      unmount();
      client.clear();
    }
  },
);

it("#498 2-6 AC-7（レビュー10）: 詳細を初めて開いて403なら警告に案内が出る", async () => {
  respondSelf();
  server.use(
    http.get(`/api/channels/${ROOM}`, () =>
      HttpResponse.json(
        { code: "FORBIDDEN", message: "この操作はできません" },
        { status: 403 },
      ),
    ),
  );
  const { client, unmount } = renderInApp(
    <ChannelDetailView channelId={ROOM} />,
  );
  try {
    expect((await screen.findByRole("alert")).textContent).toBe(
      "この操作はできません",
    );
    expect(screen.queryByText(NAME)).toBeNull();
  } finally {
    unmount();
    client.clear();
  }
});

it.each([403, 404, 500])(
  "#498 2-6 AC-7（レビュー3）: 詳細を取り直した時の %s に応じて一覧への移動を決める",
  async (status) => {
    respondSelf();
    let canRead = true;
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        canRead
          ? HttpResponse.json(DETAIL)
          : HttpResponse.json(
              { code: "TEST_ERROR", message: "詳細を取得できません" },
              { status },
            ),
      ),
      http.get(`/api/rooms/${ROOM}/messages`, () =>
        HttpResponse.json({ items: [PARENT], nextCursor: null }),
      ),
    );
    const { client, unmount } = renderInApp(
      <Routes>
        <Route
          path="/channels/:channelId"
          element={<ChannelDetailView channelId={ROOM} />}
        />
        <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
      </Routes>,
      { path: `/channels/${ROOM}` },
    );
    try {
      await screen.findByText(PARENT.body);
      canRead = false;
      await act(async () => {
        await client.refetchQueries({
          queryKey: channelKeys.detail(ROOM),
          exact: true,
        });
      });
      if (status === 500) {
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toBe(
          "チャンネルの情報を読み込めませんでした。詳細を取得できませんもう一度読み込む",
        );
        // 詳細は本文を含まない普通の情報なので、一時的な失敗では中身を残す（#505 C-240-2）
        expect(screen.getByText(NAME)).toBeTruthy();
        expect(screen.getByText(PARENT.body)).toBeTruthy();
        expect(screen.getByTestId("url").textContent).toBe(`/channels/${ROOM}`);
        expect(client.getQueryData(channelKeys.detail(ROOM))).toMatchObject({
          name: NAME,
        });
      } else {
        expect(
          (await screen.findByText(ACCESS_LOST_NOTICE)).closest(
            '[role="status"]',
          ),
        ).not.toBeNull();
        expect(screen.getByTestId("url").textContent).toBe("/channels");
        expect(client.getQueryState(channelKeys.detail(ROOM))).toBeUndefined();
        expect(screen.queryByText(NAME)).toBeNull();
      }
    } finally {
      unmount();
      client.clear();
    }
  },
);
