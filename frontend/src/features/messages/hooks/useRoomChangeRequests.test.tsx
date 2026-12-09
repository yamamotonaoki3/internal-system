import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { message, ROOM_ID } from "../../../test/message-handlers";
import { newClient } from "../../../test/thread-harness";
import { fetchRoomChangeRequestMarks } from "../api/change-request-api";
import { changeRequestKeys } from "../api/query-keys";
import { useRoomChangeRequests } from "./useRoomChangeRequests";

vi.mock("../api/change-request-api", () => ({
  fetchRoomChangeRequestMarks: vi.fn(),
}));

const marksKey = changeRequestKeys.marks(ROOM_ID);

function mount() {
  const client = newClient();
  const { unmount } = renderHook(() => useRoomChangeRequests(ROOM_ID, true), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const initial = client
    .getQueryCache()
    .find({ queryKey: marksKey, exact: true })?.promise;
  if (initial === undefined) throw new Error("要約の最初の取得が必要です");
  return { client, initial, unmount };
}

it.each([
  [403, false],
  [404, false],
  [500, true],
])("#481 7-2 AC-6: 要約の%sの後の定期取得（%s）", async (status, retries) => {
  const fetchMarks = vi.mocked(fetchRoomChangeRequestMarks).mockReset();
  const result = {
    items: [{ messageId: message(481).id, kind: "edit" as const }],
    nextCursor: null,
  };
  fetchMarks
    .mockResolvedValue(result)
    .mockResolvedValueOnce(result)
    .mockRejectedValueOnce({ code: "FORBIDDEN", message: "取得失敗", status });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { client, initial, unmount } = mount();
  try {
    await act(() => initial);
    expect(client.getQueryState(marksKey)?.status).toBe("success");
    await act(() => client.refetchQueries({ queryKey: marksKey }));
    expect(client.getQueryState(marksKey)?.status).toBe("error");
    expect(fetchMarks).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fetchMarks).toHaveBeenCalledTimes(retries ? 3 : 2);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("#481 7-2 AC-6: 空の要約しか取得していない部屋では定期取得を始めない", async () => {
  const fetchMarks = vi.mocked(fetchRoomChangeRequestMarks).mockReset();
  fetchMarks.mockResolvedValue({ items: [], nextCursor: null });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { initial, unmount } = mount();
  try {
    await act(() => initial);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchMarks).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it("#481 7-2 AC-6: ページをまたいで同じ投稿にある2種類の印を、それぞれ1回だけ載せる", async () => {
  const messageId = message(481).id;
  const fetchMarks = vi.mocked(fetchRoomChangeRequestMarks).mockReset();
  fetchMarks
    .mockResolvedValue({ items: [], nextCursor: null })
    .mockResolvedValueOnce({
      items: [{ messageId, kind: "edit" }],
      nextCursor: "older",
    })
    .mockResolvedValueOnce({
      items: [
        { messageId, kind: "edit" },
        { messageId, kind: "delete" },
      ],
      nextCursor: null,
    });
  const { client, initial } = mount();
  await act(() => initial);
  expect([
    ...(client.getQueryData<Map<string, string[]>>(marksKey) ?? []),
  ]).toEqual([[messageId, ["edit", "delete"]]]);
  expect(fetchMarks.mock.calls.map((call) => call[1])).toEqual([null, "older"]);
});

it("#481 7-2 AC-6: 同じカーソルが続く場合は失敗として部分の印を返さない", async () => {
  const messageId = message(481).id;
  const fetchMarks = vi.mocked(fetchRoomChangeRequestMarks).mockReset();
  fetchMarks
    .mockResolvedValue({ items: [], nextCursor: null })
    .mockResolvedValueOnce({
      items: [{ messageId, kind: "edit" }],
      nextCursor: "repeat",
    })
    .mockResolvedValueOnce({
      items: [{ messageId, kind: "delete" }],
      nextCursor: "repeat",
    });
  const { client, initial } = mount();
  await act(async () => {
    await expect(initial).rejects.toThrow("依頼の印の続きが進みません");
  });
  expect(client.getQueryState(marksKey)?.status).toBe("error");
  expect(client.getQueryData(marksKey)).toBeUndefined();
  expect(fetchMarks).toHaveBeenCalledTimes(2);
});
