// #151（レビュー5回目 重大3・表K12）：整理スペースの区画（PersonalFolderSection）を表示中に、登録済みの案件のアーカイブが確定したとき。
// 確定の後片付け（forgetArchivedCase。本人のアーカイブの成功 useArchiveCase と、見張り・S-17 の archived の答えが呼ぶ）の後に、
// (a) 表示済みの案件のカードの件名・案件番号・リンクを、取り直しの応答を待たずに消し、別の案件のカードは残す／
// (b) 初回の取得の途中に確定し、確定の前の内容が遅れて届いても、件名・番号・リンクを描かない。
// メッセージ・ファイルの登録は、画面では元の状態によらず中身とリンクを出さない（旧種類。PersonalItemCard）ので、画面では案件のカードで確かめる
// （キャッシュの側は useCaseWrites.archive-personal.test.ts）。データは架空（[UNIT_TEST]）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { forgetArchivedCase } from "../cases/hooks/useCaseWrites";
import {
  deferredPersonalResponse,
  itemList,
  mockPersonalLists,
  personalId,
} from "../../test/personal-space-handlers";
import { PersonalFolderSection } from "./components/PersonalFolderSection";

const USER = personalId(551);
const CASE = personalId(552);
const OTHER_CASE = personalId(553);
const ROOM = personalId(554);
const TITLE = "[UNIT_TEST]5515アーカイブする案件";
const NUMBER = "C-5515";
const OTHER_TITLE = "[UNIT_TEST]5515別の案件";
const OTHER_NUMBER = "C-5516";

function caseCard(n: number, caseId: string, title: string, number: string) {
  return {
    itemId: personalId(560 + n),
    targetId: caseId,
    folderId: null,
    registeredAt: "2026-12-17T00:00:00.000Z",
    targetType: "case",
    sourceStatus: "available",
    display: { caseNumber: number, title },
    destination: { caseId },
  };
}
const archivedCard = () => ({
  ...caseCard(1, CASE, TITLE, NUMBER),
  sourceStatus: "archived",
  display: null,
  destination: null,
});
const before = () => [
  caseCard(1, CASE, TITLE, NUMBER),
  caseCard(2, OTHER_CASE, OTHER_TITLE, OTHER_NUMBER),
];
const after = () => [
  archivedCard(),
  caseCard(2, OTHER_CASE, OTHER_TITLE, OTHER_NUMBER),
];

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PersonalFolderSection
          folder={null}
          userId={USER}
          unfiledCount={2}
          onRename={vi.fn()}
          onDelete={vi.fn()}
          onMove={vi.fn()}
          onRemove={vi.fn()}
          busy={false}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client };
}

/** 確定の後に、件名・番号が一度でも描かれたかを記録する（描画のたびに確かめる） */
function watchArchivedText() {
  const seen = { shown: false };
  const check = () => {
    const text = document.body.textContent ?? "";
    if (text.includes(TITLE) || text.includes(NUMBER)) seen.shown = true;
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  check();
  return { seen, stop: () => observer.disconnect() };
}

function expectArchivedHidden() {
  expect(screen.queryByText(TITLE)).toBeNull();
  expect(screen.queryByText(NUMBER)).toBeNull();
  expect(
    screen.queryByRole("link", { name: `${TITLE}の案件を開く` }),
  ).toBeNull();
}

describe("#151 レビュー5回目 重大3 K12 整理スペースを表示中に、登録済みの案件のアーカイブが確定した", () => {
  it("#151 重大3 K12 (a): 表示済みのカードの件名・番号・リンクは確定の時点で消え、取り直しの応答を待つ間も描かない。別の案件のカードは残る", async () => {
    const refetch = deferredPersonalResponse();
    let calls = 0;
    mockPersonalLists({
      items: () => (++calls === 1 ? itemList(before()) : refetch.promise),
    });
    const { client } = renderSection();
    await screen.findByRole("link", { name: `${TITLE}の案件を開く` });
    await act(async () => {
      await forgetArchivedCase(client, USER, CASE, ROOM);
    });
    await waitFor(() => expectArchivedHidden());
    const watch = watchArchivedText();
    expect(screen.getByText("アーカイブされました")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: `${OTHER_TITLE}の案件を開く` }),
    ).toBeTruthy();
    expect(screen.getByText(OTHER_NUMBER)).toBeTruthy();
    refetch.release(itemList(after()));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expectArchivedHidden();
    watch.stop();
    expect(watch.seen.shown).toBe(false);
    expect(
      screen.getByRole("link", { name: `${OTHER_TITLE}の案件を開く` }),
    ).toBeTruthy();
  });

  it("#151 重大3 K12 (b): 初回の取得の途中に確定し、確定の前の内容が遅れて届いても、件名・番号・リンクを描かない", async () => {
    const first = deferredPersonalResponse();
    let calls = 0;
    mockPersonalLists({
      items: () =>
        ++calls === 1
          ? first.promise
          : HttpResponse.json({ items: after(), nextCursor: null }),
    });
    const { client } = renderSection();
    await waitFor(() => expect(calls).toBe(1));
    await act(async () => {
      await forgetArchivedCase(client, USER, CASE, ROOM);
    });
    const watch = watchArchivedText();
    first.release(itemList(before()));
    await screen.findByRole("link", { name: `${OTHER_TITLE}の案件を開く` });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expectArchivedHidden();
    watch.stop();
    expect(watch.seen.shown).toBe(false);
  });
});
