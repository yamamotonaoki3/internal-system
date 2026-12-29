// #551（151-b）変異検査1回目の見逃しの補い：S-17 のアーカイブの確認（CaseArchiveDialog）の、Esc・エラーの出し分け・開いた直後の表示。
// API は MSW。データはすべて架空（[UNIT_TEST]）。期待値は CaseArchiveDialog.tsx の冒頭の説明（送信中は二重に送らせない、422 は fields の項目の欄に出す）と、
// 変異検査の記録（handoff の claude-551-変異検査-20261229.md 第1.6節）の試験の案から決める：
//   - Esc（dialog の cancel）：既定の動き（閉じる）は止めたうえで、送る前は閉じる（onClose）。送信中は閉じない
//   - 422 でも fields が無い・理由以外を指すときは、理由の欄ではなく、外のアラート（role=alert）に出す
//   - 開いた直後・送る前は、アラートも、理由の欄のエラー（aria-invalid）も出さない
// jsdom は Esc で dialog を閉じないため、cancel のイベントを直接送り、defaultPrevented と、ダイアログが残るか外れるかで確かめる。
import { act, screen, waitFor, within } from "@testing-library/react";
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
const REASON = "[UNIT_TEST]551統合のため";
const LIMIT_ERROR = /理由は500文字以内/;

type Answer = { status: number; body: unknown };

/** 管理の資格のある非参加者。アーカイブの応答は answer。gate を渡すと、開けるまで応答を返さない */
function world(answer: Answer, gate: Promise<void> | null = null) {
  const posts: unknown[] = [];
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
    http.post("/api/cases/:caseId/delete", async ({ request }) => {
      posts.push(await request.json());
      if (gate !== null) await gate;
      return HttpResponse.json(answer.body as Record<string, unknown>, {
        status: answer.status,
      });
    }),
  );
  return { posts };
}

const CONFLICT: Answer = {
  status: 409,
  body: {
    code: "CONFLICT",
    message: "この案件はすでにアーカイブされています",
    reason: "archived",
  },
};

function renderPage() {
  const rendered = renderCaseRequestScreen(
    <ReauthProvider>
      <CaseDetailPage />
    </ReauthProvider>,
    { at: `/cases/${caseId(N)}`, path: "/cases/:caseId" },
  );
  // 直近に再認証した状態（再認証のダイアログを挟まない）
  rendered.client.setQueryData(["auth", "session"], {
    user: TEST_USER,
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
    permissions: [],
  });
  return rendered;
}

async function openArchive(user: ReturnType<typeof renderPage>["user"]) {
  await chooseCaseMenuItem(user, "アーカイブ");
  return screen.findByRole("dialog", { name: DIALOG });
}

const reasonBox = (dialog: HTMLElement) =>
  within(dialog).getByRole("textbox", { name: /理由/ });

/** Esc を押したときに dialog に届く cancel を送る。既定の動きが止められたかを返す */
function pressEscape(dialog: HTMLElement): boolean {
  const cancel = new Event("cancel", { cancelable: true });
  act(() => {
    dialog.dispatchEvent(cancel);
  });
  return cancel.defaultPrevented;
}

describe("#551 S-17 のアーカイブの確認：Esc（cancel）", () => {
  it("#551 AC-2: 送る前に Esc を押すと、ダイアログが閉じる（既定の動きは止めて、onClose で閉じる）。何も送らない", async () => {
    const { posts } = world(CONFLICT);
    const { user } = renderPage();
    const dialog = await openArchive(user);
    expect(pressEscape(dialog)).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    expect(posts).toEqual([]);
  });

  it("#551 AC-2: 送信中に Esc を押しても閉じない（既定の動きも止める）。応答が届いて送信中でなくなったら、Esc で閉じる", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { posts } = world(CONFLICT, gate);
    const { user } = renderPage();
    const dialog = await openArchive(user);
    await user.type(reasonBox(dialog), REASON);
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    // 送信中（応答を止めている間）。キャンセルのボタンも押せない
    expect(
      within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "キャンセル",
      }).disabled,
    ).toBe(true);
    expect(pressEscape(dialog)).toBe(true);
    expect(screen.getByRole("dialog", { name: DIALOG })).toBe(dialog);

    release();
    expect(
      await within(dialog).findByText("この案件はすでにアーカイブされています"),
    ).toBeTruthy();
    expect(pressEscape(dialog)).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    expect(posts).toHaveLength(1);
  });
});

describe("#551 S-17 のアーカイブの確認：エラーの出し分け", () => {
  it.each([
    ["fields が無い", undefined],
    ["fields が理由以外を指す", ["other"]],
  ] as const)(
    "#551 AC-2: 422 で%sときは、外のアラート（role=alert）に出し、理由の欄にはエラーを出さない",
    async (_label, fields) => {
      world({
        status: 422,
        body: {
          code: "VALIDATION_ERROR",
          message: "入力内容を確認してください",
          ...(fields === undefined ? {} : { fields }),
        },
      });
      const { user } = renderPage();
      const dialog = await openArchive(user);
      await user.type(reasonBox(dialog), REASON);
      await user.click(
        within(dialog).getByRole("button", { name: "アーカイブ" }),
      );
      expect(await within(dialog).findByRole("alert")).toBeTruthy();
      expect(reasonBox(dialog).getAttribute("aria-invalid")).toBeNull();
      expect(within(dialog).queryByText(LIMIT_ERROR)).toBeNull();
      expect(screen.getByRole("dialog", { name: DIALOG })).toBe(dialog);
    },
  );

  it("#551 AC-2: 開いた直後と、理由を書いて送る前は、アラートも理由の欄のエラーも出さない", async () => {
    const { posts } = world(CONFLICT);
    const { user } = renderPage();
    const dialog = await openArchive(user);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(reasonBox(dialog).getAttribute("aria-invalid")).toBeNull();
    expect(within(dialog).queryByText(LIMIT_ERROR)).toBeNull();

    await user.type(reasonBox(dialog), REASON);
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(reasonBox(dialog).getAttribute("aria-invalid")).toBeNull();
    expect(within(dialog).queryByText(LIMIT_ERROR)).toBeNull();
    expect(posts).toEqual([]);
  });
});
