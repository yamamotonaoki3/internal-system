import type { Page } from "@playwright/test";

// 後始末の SQL を流す前に、その試験が開いた画面をすべて閉じる（#486）。
// 開いたままだと、画面の定期の取得を開発サーバーが同じ D1 のファイルで読み、別のプロセスから流す後始末の書き込みが
// SQLITE_BUSY で失敗することがある。本文の間のコンソールのエラーは e2e/console-guard.ts が溜めており、閉じても消えない。
export async function closeTestPages(page: Page): Promise<void> {
  for (const opened of page.context().pages()) await opened.close();
}
