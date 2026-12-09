import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { newClient } from "../../../test/thread-harness";
import { messageKeys } from "../api/query-keys";
import { useLoadOlderReplies } from "./useLoadOlderReplies";
import { useTargetReply } from "./useTargetReply";

vi.mock("./useLoadOlderReplies");

it("#482 AC-1: 探索が例外で終わったら失敗を表示して例外を報告する", async () => {
  const error = new Error("[UNIT_TEST_482] 探索の失敗");
  vi.mocked(useLoadOlderReplies).mockReturnValue({
    load: vi.fn().mockRejectedValue(error),
    loading: false,
    errorMessage: undefined,
  });
  const reported = vi
    .spyOn(globalThis, "reportError")
    .mockImplementation(() => undefined);
  const client = newClient();
  const parentMessageId = "01JTESTMSG0000000000000482";
  client.setQueryData(messageKeys.thread(parentMessageId), {
    replies: [],
    olderCursor: "first-page",
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  try {
    const { result } = renderHook(
      () =>
        useTargetReply({
          parentMessageId,
          targetReplyId: "01JTESTMSG0000000000000483",
          userId: "01JTESTUSER000000000000001",
          ready: true,
          replies: [],
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).toBe("failed"));
    expect(reported).toHaveBeenCalledExactlyOnceWith(error);
  } finally {
    reported.mockRestore();
  }
});

it.each(["完了", "例外"])(
  "#482 AC-1: 古い探索の%sで新しい探索の結果を上書きしない",
  async (outcome) => {
    let resolve!: (written: boolean) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<boolean>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });
    const load = vi.fn().mockReturnValue(pending);
    vi.mocked(useLoadOlderReplies).mockReturnValue({
      load,
      loading: false,
      errorMessage: undefined,
    });
    const reported = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    const client = newClient();
    const parentMessageId = "01JTESTMSG0000000000000482";
    const key = messageKeys.thread(parentMessageId);
    client.setQueryData(key, { replies: [], olderCursor: "first-page" });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    try {
      const { result, rerender } = renderHook(
        ({ targetReplyId }) =>
          useTargetReply({
            parentMessageId,
            targetReplyId,
            userId: "01JTESTUSER000000000000001",
            ready: true,
            replies: [],
          }),
        {
          initialProps: { targetReplyId: "01JTESTMSG0000000000000483" },
          wrapper,
        },
      );
      await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
      client.setQueryData(key, { replies: [], olderCursor: null });
      rerender({ targetReplyId: "01JTESTMSG0000000000000484" });
      await waitFor(() => expect(result.current).toBe("missing"));
      await act(async () => {
        if (outcome === "例外")
          reject(new Error("[UNIT_TEST_482] 古い探索の例外"));
        else resolve(false);
      });
      expect(result.current).toBe("missing");
      expect(reported).toHaveBeenCalledTimes(outcome === "例外" ? 1 : 0);
    } finally {
      resolve(false);
      reported.mockRestore();
    }
  },
);
