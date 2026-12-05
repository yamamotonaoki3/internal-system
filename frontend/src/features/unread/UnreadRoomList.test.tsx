import {
  QueryClient,
  QueryClientProvider,
  type QueryClient as Client,
} from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import {
  respondUnreadRooms,
  roomSummary,
  type TestUnreadRoom,
} from "../../test/unread-handlers";
import { unreadKeys } from "./api/query-keys";
import { UnreadRoomList } from "./components/UnreadRoomList";

const LABEL = "未読のチャンネル・DM";
const AT = "2026-12-01T00:05:00.000Z";

function show(client: Client = new QueryClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <UnreadRoomList />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

describe("#240 AC-1 未読の部屋の欄", () => {
  it("#240 AC-1-a/e T-26/27: 種類・名前・件数・時刻を表示し、最新の未読の時刻順に並べて各部屋へリンクする", async () => {
    const channel = roomSummary(1, { count: 100, latestMessageAt: AT });
    const direct = { ...roomSummary(2, { count: 8 }), kind: "direct" } as const;
    const caseRoom = {
      ...roomSummary(3),
      kind: "case",
      caseId: roomSummary(4).roomId,
    } as const;
    respondUnreadRooms([direct, caseRoom, channel]);
    show();
    const list = await screen.findByRole("list", { name: LABEL });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    const expected = [
      [channel, "#", `/channels/${channel.roomId}`, "未読 99件以上"],
      [caseRoom, "案件", `/cases/${caseRoom.caseId}`, "未読 1件"],
      [direct, "@", `/dms/${direct.roomId}`, "未読 8件"],
    ] as const satisfies readonly (readonly [
      TestUnreadRoom,
      string,
      string,
      string,
    ])[];
    for (const [index, [row, kind, path, spoken]] of expected.entries()) {
      const item = rows[index];
      if (item === undefined) throw new Error("未読の部屋の行がありません");
      const link = within(item).getByRole("link", { name: new RegExp(spoken) });
      expect(link.getAttribute("href")).toBe(path);
      expect(item.textContent).toContain(row.name);
      expect(item.textContent).toContain(kind);
      const time = item.querySelector("time");
      expect(time?.getAttribute("datetime")).toBe(row.latestMessageAt);
      expect(time?.textContent).toContain(
        new Date(row.latestMessageAt).toLocaleString("ja-JP", {
          dateStyle: "short",
          timeStyle: "short",
        }),
      );
    }
    expect(rows[0]?.textContent).toContain("99+");
  });

  it("#240 AC-1-c T-30: 0 件のとき欄もリストも出さない", async () => {
    const world = respondUnreadRooms();
    const { client } = show();
    await waitFor(() =>
      expect(client.getQueryState(unreadKeys.rooms)?.status).toBe("success"),
    );
    expect(world.listRequests).toHaveLength(1);
    expect(screen.queryByText(LABEL)).toBeNull();
    expect(screen.queryByRole("list", { name: LABEL })).toBeNull();
  });

  it("#240 AC-1-a: リンクの読み上げにチャンネル・DM・案件の種類を含める", async () => {
    const channel = roomSummary(1, { name: "週次連絡" });
    const direct = {
      ...roomSummary(2, { name: "テスト利用者" }),
      kind: "direct",
    } as const;
    const caseRoom = {
      ...roomSummary(3, { name: "動作確認" }),
      kind: "case",
      caseId: roomSummary(4).roomId,
    } as const;
    respondUnreadRooms([channel, direct, caseRoom]);
    show();

    const list = within(await screen.findByRole("list", { name: LABEL }));
    expect(
      list.getByRole("link", { name: /チャンネル.*週次連絡/ }),
    ).toBeTruthy();
    expect(list.getByRole("link", { name: /DM.*テスト利用者/ })).toBeTruthy();
    const caseLink = list.getByRole("link", { name: /案件.*動作確認/ });
    expect(caseLink.querySelector('[aria-hidden="true"]')?.textContent).toBe(
      "案件",
    );
  });

  it.each([401, 403])(
    "#240 AC-1-c T-28: %s が続いてもポーリングで取り直さない",
    async (status) => {
      vi.useFakeTimers();
      let view: ReturnType<typeof show> | undefined;
      try {
        const world = respondUnreadRooms();
        world.listStatus = status;
        view = show();
        await vi.waitFor(() =>
          expect(view?.client.getQueryState(unreadKeys.rooms)?.status).toBe(
            "error",
          ),
        );
        await act(async () => vi.advanceTimersByTimeAsync(7_000));
        expect(world.listRequests).toHaveLength(1);
      } finally {
        view?.unmount();
        vi.useRealTimers();
      }
    },
  );
});
