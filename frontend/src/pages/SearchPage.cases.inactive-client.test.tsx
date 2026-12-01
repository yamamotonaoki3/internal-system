import type { QueryClient } from "@tanstack/react-query";
import { cleanup, screen, within } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import {
  installDomStubs,
  renderApp,
  respondShellUser,
  type DomStubs,
} from "../test/app-shell-harness";
import {
  caseSearchItem,
  respondCaseSearch,
  respondSearch,
} from "../test/search-handlers";

let stubs: DomStubs;
let consoleError: MockInstance<typeof console.error>;
let queryClient: QueryClient | undefined;

beforeEach(() => {
  stubs = installDomStubs();
  respondShellUser();
  respondSearch([]);
  consoleError = vi.spyOn(console, "error");
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  queryClient = undefined;
  const messages = consoleError.mock.calls.map((args) =>
    args.map(String).join(" "),
  );
  consoleError.mockRestore();
  stubs.restore();
  expect(messages).toEqual([]);
});

async function searchRow(): Promise<HTMLElement> {
  queryClient = renderApp("/search?q=見積").client;
  const heading = await screen.findByRole("heading", {
    level: 1,
    name: "検索結果",
  });
  const main = heading.closest("main");
  if (main === null)
    throw new Error("検索結果の見出しが main の中にありません");
  const region = within(main).getByRole("region", { name: "案件" });
  const list = await within(region).findByRole("list", {
    name: "案件の検索結果の一覧",
  });
  return within(list).getByRole("listitem");
}

describe("#409 AC-2 検索結果の取引先の無効表示", () => {
  it("#409 AC-2: 検索の案件の区画で、無効な取引先には「（無効）」が付く", async () => {
    respondCaseSearch([
      caseSearchItem(409, {
        client: {
          id: "01JTESTCLNT409000000000001",
          name: "[E2E_TEST]旧取引先409",
          isActive: false,
        },
      }),
    ]);
    const row = await searchRow();
    expect(
      await within(row).findByText("[E2E_TEST]旧取引先409（無効）"),
    ).toBeTruthy();
  });

  it("#409 AC-2: 有効な取引先には「（無効）」が付かない", async () => {
    respondCaseSearch([
      caseSearchItem(409, {
        client: {
          id: "01JTESTCLNT409000000000001",
          name: "[E2E_TEST]有効取引先409",
          isActive: true,
        },
      }),
    ]);
    const row = await searchRow();
    expect(within(row).getByText("[E2E_TEST]有効取引先409")).toBeTruthy();
    expect(row.textContent).not.toContain("（無効）");
  });

  it("#409 AC-2: 担当部署が無効でも、取引先が有効なら、取引先の後ろに「（無効）」は付かない", async () => {
    respondCaseSearch([
      caseSearchItem(409, {
        client: {
          id: "01JTESTCLNT409000000000001",
          name: "[E2E_TEST]有効取引先409",
          isActive: true,
        },
        departments: [
          {
            id: "01JTESTDEPT409000000000001",
            name: "[E2E_TEST]無効部署409",
            isActive: false,
          },
        ],
      }),
    ]);
    const row = await searchRow();
    expect(within(row).getByText("[E2E_TEST]有効取引先409")).toBeTruthy();
    expect(within(row).getByText("[E2E_TEST]無効部署409")).toBeTruthy();
    expect(row.textContent).not.toContain("（無効）");
  });
});
