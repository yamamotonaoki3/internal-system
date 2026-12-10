import { vi } from "vitest";
import * as requestsApi from "../features/emergency-deletions/api/emergency-deletion-api";

export function observeLateEmergencyDeletionPage(cursor: string) {
  const abort = vi.fn();
  const fetchPage = requestsApi.fetchEmergencyDeletionPage;
  const read = vi.spyOn(requestsApi, "fetchEmergencyDeletionPage");
  read.mockImplementation((scope, status, pageCursor, signal) => {
    if (pageCursor === cursor) {
      signal.addEventListener("abort", abort, { once: true });
      // 中止に従わない通信を再現し、取得の関数に後着した応答を届かせる。
      return fetchPage(scope, status, pageCursor, new AbortController().signal);
    }
    return fetchPage(scope, status, pageCursor, signal);
  });

  return {
    abort,
    response() {
      const lateRead = read.mock.results.find(
        (_result, index) => read.mock.calls[index]?.[2] === cursor,
      );
      if (lateRead?.type !== "return")
        throw new Error("保留した取得が見つかりません");
      return lateRead.value;
    },
    restore: () => read.mockRestore(),
  };
}
