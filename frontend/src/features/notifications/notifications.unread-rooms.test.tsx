import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { channelItem, respondChannels } from "../../test/channel-handlers";
import { dmItem, respondDms } from "../../test/dm-handlers";
import {
  notification,
  respondNotifications,
} from "../../test/notification-handlers";
import { server } from "../../test/server";
import {
  deferUnreadResponse,
  respondUnread,
  respondUnreadRooms,
  roomSummary,
} from "../../test/unread-handlers";
import { JoinedChannelsSection } from "../channels";
import { DmItems } from "../dms/components/DmItems";
import { unreadKeys } from "../unread";
import { NotificationBell, NotificationList } from "./index";

const TITLE = "未読のチャンネル・DM";
const notifyList = () => screen.getByRole("list", { name: "通知の一覧" });
const readAll = () => screen.getByRole("button", { name: "すべて既読にする" });
const channelRoomId = roomSummary(1).roomId;
const channels = channelItem("240", {
  id: channelRoomId,
  roomId: channelRoomId,
  name: "[UNIT_TEST]240参加中",
});
const dm = dmItem(240, { roomId: roomSummary(2).roomId });
const channel = roomSummary(1, {
  roomId: channels.roomId,
  name: channels.name,
  count: 2,
});
const direct = {
  ...roomSummary(2, {
    roomId: dm.roomId,
    name: dm.partner.displayName,
    count: 3,
  }),
  kind: "direct",
} as const;

function show(sidebar = false) {
  const client = new QueryClient();
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NotificationBell />
        {sidebar && (
          <nav aria-label="テスト用のサイドバー">
            <JoinedChannelsSection linkClassName={() => ""} />
            <DmItems linkClassName={() => ""} />
          </nav>
        )}
        <main>
          <NotificationList />
        </main>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe("#240 AC-1 通知と部屋の一覧", () => {
  it("#240 AC-1-c T-28: 部屋の一覧が取得失敗の間だけ以前の名前・件数を隠し、通知は表示し続ける", async () => {
    respondNotifications({ items: [notification(1)] });
    const room = roomSummary(1, { count: 21 });
    const world = respondUnreadRooms([room]);
    const { client } = show();
    const list = await screen.findByRole("list", { name: TITLE });
    expect(within(list).getByRole("link", { name: /未読 21件/ })).toBeTruthy();
    await screen.findByRole("list", { name: "通知の一覧" });
    expect(
      list.compareDocumentPosition(notifyList()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    world.listStatus = 500;
    await act(async () =>
      client.refetchQueries({ queryKey: unreadKeys.rooms }),
    );
    await waitFor(() => expect(screen.queryByText(room.name)).toBeNull());
    expect(screen.queryByText("未読 21件")).toBeNull();
    expect(screen.getByRole("main").textContent).toMatch(
      /エラー|読み込めません|取得できません/,
    );
    expect(within(notifyList()).getAllByRole("listitem")).toHaveLength(1);

    world.listStatus = null;
    await act(async () =>
      client.refetchQueries({ queryKey: unreadKeys.rooms }),
    );
    expect(await screen.findByText(room.name)).toBeTruthy();
  });

  it("#240 AC-1-c T-30: 両方に行がないときは今までの通知の空表示だけになる", async () => {
    respondNotifications();
    respondUnreadRooms();
    const { client } = show();
    await screen.findByText("新しい通知はありません");
    await waitFor(() =>
      expect(client.getQueryState(unreadKeys.rooms)?.status).toBe("success"),
    );
    expect(screen.queryByRole("list", { name: TITLE })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "すべて既読にする" }),
    ).toBeNull();
  });

  it("#240 AC-1-d T-36: 2 秒の取り直しで新着を出し、個別の既読が共有する無効化で行を消す", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let view: ReturnType<typeof show> | undefined;
    try {
      respondNotifications();
      const room = roomSummary(1);
      const world = respondUnreadRooms();
      view = show();
      const client = view.client;
      await waitFor(() =>
        expect(client.getQueryState(unreadKeys.rooms)?.status).toBe("success"),
      );
      expect(world.listRequests).toHaveLength(1);
      world.items = [room];
      await act(async () => vi.advanceTimersByTimeAsync(2_001));
      await screen.findByText(room.name);
      expect(world.listRequests).toHaveLength(2);
      world.items = [];
      await act(async () =>
        client.invalidateQueries({ queryKey: unreadKeys.all }),
      );
      await waitFor(() => expect(screen.queryByText(room.name)).toBeNull());
    } finally {
      view?.unmount();
      vi.useRealTimers();
    }
  });
});

describe("#240 AC-2-e 通知と部屋をまとめて既読", () => {
  it("#240 AC-2-e: 通知の取得が失敗している間は部屋の分だけを既読にする", async () => {
    const notifications = respondNotifications({ items: [notification(1)] });
    server.use(
      http.get(
        "/api/me/notifications",
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const world = respondUnreadRooms([channel]);
    show();
    await screen.findByRole("alert");
    await screen.findByText(channel.name);

    fireEvent.click(readAll());
    await waitFor(() => expect(world.readBodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(channel.name)).toBeNull());
    expect(notifications.readAllPosts).toBe(0);
  });

  it("#240 AC-2-e T-31: 通知が 0 件でも部屋の行があれば操作できる", async () => {
    respondNotifications();
    respondUnreadRooms([channel]);
    show();
    await screen.findByText("新しい通知はありません");
    await screen.findByText(channel.name);
    expect(readAll().hasAttribute("disabled")).toBe(false);
  });

  it("#240 AC-2-a/e T-32: 表示した上限を送信し、一覧・サイドバー・ヘッダーの件数が消える", async () => {
    respondChannels([{ ...channels, joined: true }]);
    respondDms({ items: [dm] });
    const notifications = respondNotifications({ items: [notification(1)] });
    const { counts } = respondUnread({
      counts: { [channel.roomId]: 2, [direct.roomId]: 3 },
    });
    const world = respondUnreadRooms([channel, direct], counts);
    show(true);
    const nav = within(
      screen.getByRole("navigation", { name: "テスト用のサイドバー" }),
    );
    await nav.findByRole("link", { name: /未読 2件/ });
    await nav.findByRole("link", { name: /未読 3件/ });
    await screen.findByRole("link", { name: /通知.*未読.*1/ });
    await screen.findByRole("list", { name: TITLE });
    fireEvent.click(readAll());

    await waitFor(() => {
      expect(screen.queryByRole("list", { name: TITLE })).toBeNull();
      expect(nav.getByRole("link", { name: channel.name })).toBeTruthy();
      expect(nav.getByRole("link", { name: direct.name })).toBeTruthy();
      expect(screen.getByRole("link", { name: "通知" })).toBeTruthy();
    });
    expect(notifications.readAllPosts).toBe(1);
    expect(world.readBodies).toEqual([
      {
        rooms: [
          { roomId: direct.roomId, lastReadMessageId: direct.latestMessageId },
          {
            roomId: channel.roomId,
            lastReadMessageId: channel.latestMessageId,
          },
        ],
      },
    ]);
  });

  it.each(["取得前", "取得失敗", "0 件"])(
    "#240 AC-2-e T-33: 部屋の行が %s なら通知にだけ送る",
    async (state) => {
      const notifications = respondNotifications({ items: [notification(1)] });
      const world = respondUnreadRooms();
      const gate = deferUnreadResponse();
      if (state === "取得前") world.holdList = gate.promise;
      if (state === "取得失敗") world.listStatus = 500;
      const { client } = show();
      try {
        await screen.findByRole("list", { name: "通知の一覧" });
        const expected =
          state === "取得前"
            ? "pending"
            : state === "取得失敗"
              ? "error"
              : "success";
        await waitFor(() =>
          expect(client.getQueryState(unreadKeys.rooms)?.status).toBe(expected),
        );
        fireEvent.click(readAll());
        await waitFor(() =>
          expect(notifications.items[0]?.readAt).not.toBeNull(),
        );
        expect(notifications.readAllPosts).toBe(1);
        expect(world.readBodies).toEqual([]);
      } finally {
        gate.resolve();
      }
    },
  );

  it.each(["部屋", "通知"])(
    "#240 AC-2-e T-34: %s の応答だけが保留でも二度送らない",
    async (pending) => {
      const notifications = respondNotifications({ items: [notification(1)] });
      const world = respondUnreadRooms([channel]);
      const gate = deferUnreadResponse();
      if (pending === "部屋") world.holdRead = gate.promise;
      else notifications.holdReadAll = gate.promise;
      show();
      try {
        await screen.findByText(channel.name);
        const button = readAll();
        fireEvent.click(button);
        await waitFor(() => {
          expect(world.readBodies).toHaveLength(1);
          expect(notifications.readAllPosts).toBe(1);
        });
        expect(button.hasAttribute("disabled")).toBe(true);
        fireEvent.click(button);
        expect(world.readBodies).toHaveLength(1);
        expect(notifications.readAllPosts).toBe(1);
      } finally {
        gate.resolve();
      }
    },
  );

  it.each(["部屋", "通知"])(
    "#240 AC-2-e T-35: %s の既読だけに失敗したときはその側だけ残り、エラーを知らせる",
    async (failed) => {
      const notifications = respondNotifications({ items: [notification(1)] });
      const world = respondUnreadRooms([channel]);
      if (failed === "部屋") world.readStatus = 500;
      else
        server.use(
          http.post("/api/me/notifications/read-all", () =>
            HttpResponse.json(
              { message: "テスト用の通知既読エラーです" },
              { status: 500 },
            ),
          ),
        );
      show();
      await screen.findByText(channel.name);
      await screen.findByRole("list", { name: "通知の一覧" });
      fireEvent.click(readAll());
      expect((await screen.findByRole("alert")).textContent).toContain(
        "エラー",
      );
      if (failed === "部屋") {
        expect(screen.getByText(channel.name)).toBeTruthy();
        await waitFor(() =>
          expect(notifications.items[0]?.readAt).not.toBeNull(),
        );
        await waitFor(() =>
          expect(within(notifyList()).queryByText("未読")).toBeNull(),
        );
      } else {
        await waitFor(() =>
          expect(screen.queryByText(channel.name)).toBeNull(),
        );
        expect(within(notifyList()).getByText("未読")).toBeTruthy();
      }
    },
  );
});
