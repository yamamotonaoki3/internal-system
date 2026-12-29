// #151（151-b）B-19：案件のアーカイブの通知（case.archived）と、アーカイブ中の案件の終了・再開の古い通知を、通知の一覧（S-14）で確かめる。
//   case.archived：「参加している案件がアーカイブされました（理由：…）」。押すと既読にし、移動せずに「この案件はアーカイブされました」を出す。
//   case.closed／case.reopened：roomArchived が真なら、押しても案件へ移らず、同じ文を出す。偽なら今までどおり案件へ移る。
// API は MSW。データは架空。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { describe, expect, it } from "vitest";
import {
  notification,
  respondNotifications,
  type TestNotification,
} from "../../test/notification-handlers";
import { NotificationList } from "./index";

const ROOM_ID = "01JTESTCASEARCHLISTROOM01";
const CASE_ID = "01JTESTCASEARCHLISTCASE01";
const NOTE = "この案件はアーカイブされました";

type Aware = TestNotification & {
  reason: string | null;
  roomArchived: boolean;
};

const aware = (
  n: number,
  kind: string,
  extra: { reason?: string | null; roomArchived: boolean },
): Aware => ({
  ...notification(n, { kind, roomId: ROOM_ID, targetId: CASE_ID }),
  reason: extra.reason ?? null,
  roomArchived: extra.roomArchived,
});

function CurrentPath() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/notifications"]}>
        <NotificationList />
        <CurrentPath />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { user };
}

const currentPath = () => screen.getByTestId("path").textContent;

async function itemOf(label: string) {
  const items = await screen.findAllByRole("listitem");
  const found = items.find((item) => item.textContent?.includes(label));
  if (found === undefined) throw new Error(`通知「${label}」がありません`);
  return found;
}

describe("#151 B-19 案件のアーカイブの通知", () => {
  it("#151 B-19: case.archived は理由つきの文言で、押しても移らず、既読にして「この案件はアーカイブされました」を出す", async () => {
    const items = [
      aware(1, "case.archived", { reason: "統合のため", roomArchived: true }),
    ];
    const world = respondNotifications({ items });
    const { user } = renderList();
    const row = await itemOf(
      "参加している案件がアーカイブされました（理由：統合のため）",
    );
    expect(row.textContent).toContain("（アーカイブされました）");
    await user.click(within(row).getByRole("button"));
    expect(await screen.findByText(NOTE)).toBeDefined();
    expect(currentPath()).toBe("/notifications");
    await waitFor(() => expect(world.readPosts).toEqual([items[0]?.id]));
  });

  it("#151 B-19: アーカイブ中の案件の古い終了の通知（roomArchived が真）は、押しても案件へ移らない", async () => {
    respondNotifications({
      items: [aware(2, "case.closed", { roomArchived: true })],
    });
    const { user } = renderList();
    const row = await itemOf("参加している案件が終了しました");
    await user.click(within(row).getByRole("button"));
    expect(await screen.findByText(NOTE)).toBeDefined();
    expect(currentPath()).toBe("/notifications");
  });

  it("#151 B-19: アーカイブ中でない案件の再開の通知（roomArchived が偽）は、今までどおり案件へ移る", async () => {
    respondNotifications({
      items: [aware(3, "case.reopened", { roomArchived: false })],
    });
    const { user } = renderList();
    const row = await itemOf("参加している案件が再開されました");
    expect(row.textContent).not.toContain("（アーカイブされました）");
    await user.click(within(row).getByRole("button"));
    await waitFor(() => expect(currentPath()).toBe(`/cases/${CASE_ID}`));
  });

  // #551 変異検査1回目の見逃し（NotificationList.tsx 33 行）：アーカイブの通知は、部屋の状態（roomArchived）によらず常にアーカイブの扱い。
  // いまは案件を元に戻す機能が無いが、元に戻した後（roomArchived が偽）でも、過去のアーカイブの通知から案件へは移さず、案内を出す
  it("#551 B-19: 元に戻した案件（roomArchived が偽）の case.archived も、「（アーカイブされました）」を付け、押すと移らずに「この案件はアーカイブされました」を出す", async () => {
    const items = [aware(4, "case.archived", { roomArchived: false })];
    const world = respondNotifications({ items });
    const { user } = renderList();
    const row = await itemOf("参加している案件がアーカイブされました");
    expect(row.textContent).toContain("（アーカイブされました）");
    await user.click(
      within(row).getByRole("button", { name: /アーカイブされました/ }),
    );
    expect(await screen.findByText(NOTE)).toBeDefined();
    expect(currentPath()).toBe("/notifications");
    await waitFor(() => expect(world.readPosts).toEqual([items[0]?.id]));
  });
});
