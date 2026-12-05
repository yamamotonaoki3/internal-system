import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { respondUnreadRooms, roomSummary } from "../../test/unread-handlers";
import { unreadKeys } from "./api/query-keys";
import { useMarkAllRoomsRead } from "./hooks/useMarkAllRoomsRead";

describe("#240 AC-2-e 部屋の既読の更新", () => {
  it.each([null, 500])(
    "#240 AC-2-e: 成功したときだけ未読の関連する取得を無効化する（失敗コード %s）",
    async (status) => {
      const room = roomSummary(1);
      const world = respondUnreadRooms([room]);
      world.readStatus = status;
      const client = new QueryClient();
      const invalidate = vi.spyOn(client, "invalidateQueries");
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      );
      const { result } = renderHook(useMarkAllRoomsRead, { wrapper });
      const rooms = [
        { roomId: room.roomId, lastReadMessageId: room.latestMessageId },
      ];

      act(() => result.current.mutate(rooms));
      await waitFor(() =>
        expect(result.current.status).toBe(
          status === null ? "success" : "error",
        ),
      );
      expect(world.readBodies).toEqual([{ rooms }]);
      if (status === null)
        expect(invalidate).toHaveBeenCalledWith({ queryKey: unreadKeys.all });
      else expect(invalidate).not.toHaveBeenCalled();
    },
  );
});
