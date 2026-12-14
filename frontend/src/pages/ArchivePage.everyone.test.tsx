import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  archivedItem,
  deferred,
  respondArchivedItems,
  respondChannelAdminSession,
} from "../test/channel-admin-handlers";
import { newClient, renderInApp } from "../test/thread-harness";
import { ArchivePage } from "./ArchivePage";

it("#499 2-6 AC-6（AC-1）: 名前のリンク・理由・操作は行の権限に従う", async () => {
  const readable = archivedItem(1, {
    canOpen: true,
    canRestore: false,
    reason: null,
    reasonVisible: false,
  });
  const managed = archivedItem(2, { canOpen: false, reason: null });
  respondChannelAdminSession([]);
  respondArchivedItems(() => ({
    items: [readable, managed],
    nextCursor: null,
  }));
  renderInApp(<ArchivePage />, { client: newClient(false) });

  const publicRow = within(
    await screen.findByRole("row", { name: new RegExp(readable.name) }),
  );
  expect(
    publicRow.getByRole("link", { name: readable.name }).getAttribute("href"),
  ).toBe(`/channels/${readable.id}`);
  expect(publicRow.getByText("―")).toBeTruthy();
  expect(publicRow.queryByRole("button")).toBeNull();

  const managedRow = within(
    screen.getByRole("row", { name: new RegExp(managed.name) }),
  );
  expect(managedRow.getByText(managed.name)).toBeTruthy();
  expect(managedRow.queryByRole("link")).toBeNull();
  expect(managedRow.getByText("（なし）")).toBeTruthy();
  expect(managedRow.getByRole("button", { name: "復元" })).toBeTruthy();
});

it("#499 2-6 AC-6（AC-1）: 開き直した画面は取得が終わるまで名前と理由を描画しない", async () => {
  const reason = "[E2E_TEST] 参加者のみに表示する理由";
  const old = archivedItem(1, {
    name: "[E2E_TEST] 参加資格を失った部屋",
    reason,
  });
  respondChannelAdminSession([]);
  respondArchivedItems(() => ({ items: [old], nextCursor: null }));
  const first = renderInApp(<ArchivePage />, { client: newClient(false) });
  expect(await screen.findByText(old.name)).toBeTruthy();
  expect(screen.getByText(reason)).toBeTruthy();
  first.unmount();

  const pending = deferred();
  respondArchivedItems(async () => {
    await pending.promise;
    return { items: [], nextCursor: null };
  });
  renderInApp(<ArchivePage />, { client: first.client });
  try {
    expect(screen.getByText("読み込み中です")).toBeTruthy();
    expect(screen.queryByText(old.name)).toBeNull();
    expect(screen.queryByText(reason)).toBeNull();
  } finally {
    pending.release();
  }
  expect(
    await screen.findByText("アーカイブしたチャンネルはありません"),
  ).toBeTruthy();
});
