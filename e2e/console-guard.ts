// Web E2E のコンソールの監視（C-24）。エラーレベルのコンソール出力と、処理されなかった例外があれば失敗にする。
import {
  test as base,
  expect,
  type ConsoleMessage,
  type Page,
} from "@playwright/test";

type IsExpectedConsoleError = (message: ConsoleMessage) => boolean;
export type WatchConsole = (
  page: Page,
  isExpectedConsoleError?: IsExpectedConsoleError,
) => void;

const allowedByPage = new WeakMap<Page, RegExp[]>();

// テストが意図して起こすエラーだけを、そのテストの中で許可する。理由を必ず書く
export function allowConsoleError(
  page: Page,
  message: RegExp,
  reason: string,
): void {
  if (reason.trim() === "") throw new Error("許可する理由を書いてください");
  allowedByPage.set(page, [...(allowedByPage.get(page) ?? []), message]);
}

export const test = base.extend<{
  redactConsoleErrors: boolean;
  watchConsole: WatchConsole;
}>({
  redactConsoleErrors: [false, { option: true }],
  watchConsole: async ({ redactConsoleErrors }, use) => {
    const errors: string[] = [];
    const watchedPages = new WeakMap<
      Page,
      IsExpectedConsoleError | undefined
    >();
    const isAllowed = (page: Page, text: string) =>
      (allowedByPage.get(page) ?? []).some((re) => re.test(text));

    await use((page, isExpectedConsoleError) => {
      const alreadyWatching = watchedPages.has(page);
      watchedPages.set(page, isExpectedConsoleError);
      // 既定の page に spec が条件を追加するときは、監視を二重に登録しない。
      if (alreadyWatching) return;

      page.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = message.text();
        if (isAllowed(page, text) || watchedPages.get(page)?.(message)) return;
        errors.push(redactConsoleErrors ? "想定外のコンソールエラー" : text);
      });
      page.on("pageerror", (error) => {
        const text = String(error);
        if (isAllowed(page, text)) return;
        errors.push(redactConsoleErrors ? "未処理の例外" : text);
      });
    });
    expect(errors, "コンソールのエラー・処理されなかった例外").toEqual([]);
  },
  page: async ({ page, watchConsole }, use) => {
    watchConsole(page);
    await use(page);
  },
});

export { expect };
