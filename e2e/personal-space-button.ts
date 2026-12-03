import type { Locator, Page } from "@playwright/test";

export function registerButton(scope: Locator | Page, name: string): Locator {
  return scope.getByRole("button", { name, exact: true });
}

export function notRegisterButton(page: Page, name: string): Locator {
  return page.locator(`button:not([aria-label=${JSON.stringify(name)}])`);
}
