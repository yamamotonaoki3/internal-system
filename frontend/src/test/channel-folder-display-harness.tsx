// #419：社員の画面用の架空データと描画の準備。管理用の応答とは分ける。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, useRef, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import {
  channelFolder,
  deferredFolderResponse,
  folderChannel,
  folderPage,
} from "./channel-folder-handlers";

export const DISPLAY_JOINED = folderChannel(4191, {
  name: "[UNIT_TEST]参加中",
});
export const DISPLAY_PUBLIC = folderChannel(4192, {
  name: "[UNIT_TEST]未参加の公開",
  joined: false,
});
export const DISPLAY_PRIVATE = folderChannel(4193, {
  name: "[UNIT_TEST]参加中の非公開",
  visibility: "private",
});
export const DISPLAY_SECRET = folderChannel(4194, {
  name: "[UNIT_TEST]秘密",
  visibility: "private",
  joined: false,
});
export const DISPLAY_ANNOUNCEMENT = folderChannel(4195, {
  name: "[UNIT_TEST]お知らせ",
  purpose: "announcement",
});
export const DISPLAY_UNFILED = folderChannel(4196, {
  name: "[UNIT_TEST]専用",
  purpose: "department",
});
export const displayPage = (canManage = false) =>
  folderPage(
    [
      channelFolder(4191, {
        name: "[UNIT_TEST]共通連絡",
        sortOrder: 1,
        channels: [DISPLAY_JOINED, DISPLAY_PUBLIC, DISPLAY_PRIVATE],
      }),
      channelFolder(4192, { name: "[UNIT_TEST]空", sortOrder: 2 }),
    ],
    [DISPLAY_UNFILED, DISPLAY_ANNOUNCEMENT],
    { canManage },
  );

export const displayLinkClassName = ({ isActive }: { isActive: boolean }) =>
  isActive ? "active" : "idle";
export function displayClient(refetchOnWindowFocus = false) {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus },
      mutations: { retry: false },
    },
  });
}
function DisplayLocation() {
  const location = useLocation();
  return (
    <output data-testid="display-location">
      {location.pathname}
      {location.search}
    </output>
  );
}
export function renderFolderDisplay(
  children: ReactNode,
  client = displayClient(),
  path = "/",
) {
  const user = userEvent.setup();
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        {children}
        <DisplayLocation />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...result, client, user };
}
export function sectionOf(
  label: string,
  root: HTMLElement = document.body,
): HTMLElement {
  const section = within(root).getByText(label, { exact: true }).parentElement;
  if (section === null) throw new Error(`欄「${label}」がありません`);
  return section;
}
export function rowOf(name: string): HTMLElement {
  const row = screen.getByRole("link", { name }).closest("li");
  if (row === null) throw new Error(`行「${name}」がありません`);
  return row;
}
export function linkNames(root: HTMLElement) {
  return within(root)
    .queryAllByRole("link")
    .map((link) => link.textContent?.trim());
}

export function watchSidebarLinks(
  readyName: string,
  names: readonly string[],
  navigationName?: string,
) {
  const violations: { commit: number; name: string; count: number }[] = [];
  let ready = false;
  let commits = 0;

  function Watch({ children }: { children: ReactNode }) {
    const menu = useRef<HTMLDivElement>(null);
    return (
      <Profiler
        id="sidebar-link-watch"
        onRender={() => {
          if (menu.current === null) return;
          const navigation =
            navigationName === undefined
              ? menu.current
              : within(menu.current).queryByRole("navigation", {
                  name: navigationName,
                });
          if (navigation === null) return;
          const sidebar = within(navigation);
          // 対象リンクと別の目印を使い、参加中の一覧が描かれた最初の確定も数える。
          ready ||= sidebar.queryByRole("link", { name: readyName }) !== null;
          if (!ready) return;
          commits += 1;
          for (const name of names) {
            const count = sidebar.queryAllByRole("link", { name }).length;
            if (count !== 1) violations.push({ commit: commits, name, count });
          }
        }}
      >
        <div ref={menu}>{children}</div>
      </Profiler>
    );
  }
  return { Watch, violations, commits: () => commits };
}

export function holdDisplayResponse<Result>(result: () => Result) {
  const gate = deferredFolderResponse();
  let requests = 0;
  return {
    requests: () => requests,
    release: gate.release,
    respond: async () => {
      requests += 1;
      await gate.promise;
      return result();
    },
  };
}
export async function chooseScope(
  user: ReturnType<typeof userEvent.setup>,
  value: string,
) {
  const field = screen.getByRole("combobox", { name: "部署" });
  const select = field;
  if (!(select instanceof HTMLSelectElement))
    throw new Error("部署の欄が select ではありません");
  await user.selectOptions(field, value);
}
