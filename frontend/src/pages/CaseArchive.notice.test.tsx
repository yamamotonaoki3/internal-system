// #551（151-b の仕上げ）：案件のアーカイブの確認の画面（S-17）に、本人の決定（2026-12-28）の案内を2つとも出す。
//   「入力中の参加者の書きかけは消えます。アーカイブした案件を見たり元に戻したりする機能は、まだありません。」
// 読み上げ：ダイアログを開いたときに読まれる説明（aria-describedby）に、既存の説明と案内の両方が入る。案内は、理由の欄・「アーカイブ」より前に置く
// （順に読み進めても、押す前に届く）。狭い画面の見た目は、この層（jsdom）では測れないので、文を省略・横にはみ出させる指定がないことだけを確かめる。
// API は MSW。データは架空（[UNIT_TEST]）。準備は CaseArchive.test.tsx と同じ形（管理の資格のある非参加者）。
import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { TEST_USER } from "../test/auth-handlers";
import { caseId, outsiderSummary } from "../test/case-handlers";
import { chooseCaseMenuItem } from "../test/case-manage-menu";
import { renderCaseRequestScreen } from "../test/case-request-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 551;
const DIALOG = /をアーカイブしますか/;
const DRAFTS_NOTICE = "入力中の参加者の書きかけは消えます。";
const NO_RESTORE_NOTICE =
  "アーカイブした案件を見たり元に戻したりする機能は、まだありません。";
const EXISTING_TEXT = "メッセージ・TODO・添付は削除されません。";

function world() {
  server.use(
    http.get("/api/cases/:caseId/detail", () =>
      HttpResponse.json(
        { code: "FORBIDDEN", message: "参加者だけが見られます（非公開）" },
        { status: 403 },
      ),
    ),
    http.get("/api/cases/:caseId", () =>
      HttpResponse.json(
        outsiderSummary(N, { canManage: true, participantCount: 3 }),
      ),
    ),
  );
}

async function openArchive() {
  world();
  const rendered = renderCaseRequestScreen(
    <ReauthProvider>
      <CaseDetailPage />
    </ReauthProvider>,
    { at: `/cases/${caseId(N)}`, path: "/cases/:caseId" },
  );
  rendered.client.setQueryData(["auth", "session"], {
    user: TEST_USER,
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
    permissions: [],
  });
  await chooseCaseMenuItem(rendered.user, "アーカイブ");
  return screen.findByRole("dialog", { name: DIALOG });
}

/** ダイアログの説明（aria-describedby が指す要素の文）をつなげて返す */
function descriptionOf(element: HTMLElement): string {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter((id) => id !== "")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

/** 文を含む一番内側の要素 */
function elementWithText(container: HTMLElement, text: string): HTMLElement {
  const found = within(container).getByText((_content, element) => {
    if (element === null || !(element.textContent ?? "").includes(text))
      return false;
    return [...element.children].every(
      (child) => !(child.textContent ?? "").includes(text),
    );
  });
  return found;
}

describe("#551 S-17 アーカイブの確認の画面の案内（本人の決定 2026-12-28）", () => {
  it("#551: 書きかけが消えることと、見る・元に戻す機能がまだ無いことを、確認の画面に出す", async () => {
    const dialog = await openArchive();
    const text = dialog.textContent ?? "";
    expect(text).toContain(`${DRAFTS_NOTICE}${NO_RESTORE_NOTICE}`);
    // 既存の説明はそのまま残す
    expect(text).toContain(EXISTING_TEXT);
  });

  it("#551: 開いたときに読まれる説明（aria-describedby）に、既存の説明と案内の両方が入る", async () => {
    const dialog = await openArchive();
    const description = descriptionOf(dialog);
    expect(description).toContain(EXISTING_TEXT);
    expect(description).toContain(DRAFTS_NOTICE);
    expect(description).toContain(NO_RESTORE_NOTICE);
  });

  it("#551: 案内は、理由の欄と「アーカイブ」のボタンより前にある（順に読み進めても、押す前に届く）", async () => {
    const dialog = await openArchive();
    const notice = elementWithText(dialog, NO_RESTORE_NOTICE);
    const reason = within(dialog).getByRole("textbox", { name: /理由/ });
    const confirm = within(dialog).getByRole("button", { name: "アーカイブ" });
    for (const later of [reason, confirm])
      expect(
        notice.compareDocumentPosition(later) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it("#551: 狭い画面でも文を省略・はみ出させない（折り返しを止める指定がない）", async () => {
    const dialog = await openArchive();
    const notice = elementWithText(dialog, DRAFTS_NOTICE);
    for (
      let element: HTMLElement | null = notice;
      element !== null && element !== dialog.parentElement;
      element = element.parentElement
    )
      expect(element.className).not.toMatch(
        /\b(truncate|whitespace-nowrap|text-nowrap|line-clamp-\d+)\b/,
      );
  });
});
