import { expect, it } from "vitest";
import {
  isTemporaryRefreshError,
  statusRefreshInterval,
} from "./status-refresh";

it.each([401, 403, 404])(
  "#440 AC-1・AC-3 T-1 HTTP %s では定期取得を止める",
  (status) => {
    const error = { status, code: "TEST_ERROR", message: "テスト用の失敗" };
    expect(statusRefreshInterval(error)).toBe(false);
    expect(isTemporaryRefreshError(error)).toBe(false);
  },
);

it("#440 AC-1・AC-3 T-1 成功時は 30 秒間隔で、失敗の知らせは出さない", () => {
  expect(statusRefreshInterval(null)).toBe(30_000);
  expect(isTemporaryRefreshError(null)).toBe(false);
});

it.each([
  { status: 500, code: "INTERNAL", message: "テスト用の失敗" },
  new Error("テスト用の通信失敗"),
])("#440 AC-1・AC-3 T-1 一時的な失敗は 30 秒間隔で取り直す", (error) => {
  expect(statusRefreshInterval(error)).toBe(30_000);
  expect(isTemporaryRefreshError(error)).toBe(true);
});
