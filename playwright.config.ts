import { defineConfig } from "@playwright/test";

// E2E（C-24）。検証用の開発サーバー（npm run dev:test）を必ず起動する。接続先は切り替えない（C-40）。
// DB の初期化は、サーバーを起動する前に走る pretest:e2e が行う。失敗したら、まずトレースを確認する
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  retries: 0, // 自動で再試行しない（C-25）
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: "npm run dev:test -- --port 5173 --strictPort",
    url: "http://localhost:5173/api/health",
    reuseExistingServer: false, // すでに動いているサーバーに、検証を向けない
    // 開発サーバーの再起動・依存の最適化の記録（vite の標準出力）を、失敗の切り分けのために出力へ残す（#486）
    stdout: "pipe",
    timeout: 120_000,
  },
});
