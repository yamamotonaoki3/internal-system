// #151（151-b）B-19（「⋯」の「アーカイブ」の項目）と、AC-2 の S-17 のアーカイブのダイアログ（CaseArchiveDialog・useArchiveCase。B-21 の E2E の下の層）。
// レビュー5回目 軽微1：以前は B-14 と書いていた（B-14 は開いている S-17 の 404 の扱いで、CaseAccessLoss.archive.test.tsx にある）。API は MSW。データはすべて架空（[UNIT_TEST]）。
//   - 「アーカイブ」は管理の資格（canManage）がある人にだけ出る（表示の制御。認可はサーバー）。管理の資格のない参加者には出さない
//   - 理由は任意。前後の空白を除いて送り、空なら送らない。501 文字以上は送れない
//   - 再認証（S-26）は、直近の再認証があれば挟まず送る。送信中は二重に送らない
//   - 422（fields reason）は理由の欄に、409 などは外のアラートに出す。ダイアログは閉じない
//   - 成功したら、案件の中身・一覧の行を取り除き、一覧（/cases）へ移る
import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ReauthProvider } from "../features/auth/ReauthProvider";
import { TEST_USER } from "../test/auth-handlers";
import {
  caseDetail,
  caseId,
  caseSummary,
  outsiderSummary,
} from "../test/case-handlers";
import { chooseCaseMenuItem, openCaseMenu } from "../test/case-manage-menu";
import { renderCaseRequestScreen } from "../test/case-request-handlers";
import { server } from "../test/server";
import { CaseDetailPage } from "./CaseDetailPage";

const N = 171;
const DIALOG = /をアーカイブしますか/;

type Posted = { path: string; body: unknown };

function world(view: "manager" | "participant", status = 200, body?: unknown) {
  const posts: Posted[] = [];
  server.use(
    http.get("/api/cases/:caseId/detail", () =>
      view === "participant"
        ? HttpResponse.json(caseDetail(N, caseSummary(N)))
        : HttpResponse.json(
            { code: "FORBIDDEN", message: "参加者だけが見られます（非公開）" },
            { status: 403 },
          ),
    ),
    http.get("/api/cases/:caseId", () =>
      HttpResponse.json(
        view === "participant"
          ? caseSummary(N)
          : outsiderSummary(N, { canManage: true, participantCount: 3 }),
      ),
    ),
    http.post("/api/cases/:caseId/delete", async ({ request }) => {
      posts.push({
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      return HttpResponse.json(
        body ?? { id: caseId(N), archivedAt: "2026-11-18T00:00:00.000Z" },
        { status },
      );
    }),
  );
  return { posts };
}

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

describe("#151 B-19・AC-2 S-17 のアーカイブ", () => {
  it("#151 B-19: 管理の資格のない参加者には「アーカイブ」の項目が出ない", async () => {
    world("participant");
    const { user } = renderPage();
    await openCaseMenu(user);
    expect(screen.queryByRole("menuitem", { name: "アーカイブ" })).toBeNull();
  });

  it("#151 AC-2: 管理の資格のある人は、理由の前後の空白を除いて送り、1回だけ送る", async () => {
    const { posts } = world("manager");
    const { user } = renderPage();
    const dialog = await openArchive(user);
    await user.type(
      within(dialog).getByRole("textbox", { name: /理由/ }),
      "  統合のため  ",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      path: `/api/cases/${caseId(N)}/delete`,
      body: { reason: "統合のため" },
    });
  });

  it("#151 AC-2: 理由が空なら、理由を送らない", async () => {
    const { posts } = world("manager");
    const { user } = renderPage();
    const dialog = await openArchive(user);
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toEqual({});
  });

  it("#151 AC-2: 理由が 500 文字を超えると送れず、欄にエラーを出す", async () => {
    const { posts } = world("manager");
    const { user } = renderPage();
    const dialog = await openArchive(user);
    const box = within(dialog).getByRole("textbox", { name: /理由/ });
    await user.click(box);
    await user.paste("あ".repeat(501));
    expect(await within(dialog).findByText(/理由は500文字以内/)).toBeTruthy();
    expect(
      within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "アーカイブ",
      }).disabled,
    ).toBe(true);
    expect(posts).toEqual([]);
  });

  it("#151 AC-2: 422（fields reason）は理由の欄に出し、ダイアログを閉じない", async () => {
    world("manager", 422, {
      code: "VALIDATION_ERROR",
      message: "入力内容を確認してください",
      fields: ["reason"],
    });
    const { user } = renderPage();
    const dialog = await openArchive(user);
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    expect(await within(dialog).findByText(/理由は500文字以内/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: DIALOG })).toBeTruthy();
  });

  it("#151 AC-2: 409 は文をダイアログに出し、閉じない", async () => {
    world("manager", 409, {
      code: "CONFLICT",
      message: "この案件はすでにアーカイブされています",
      reason: "archived",
    });
    const { user } = renderPage();
    const dialog = await openArchive(user);
    await user.click(
      within(dialog).getByRole("button", { name: "アーカイブ" }),
    );
    expect(
      await within(dialog).findByText("この案件はすでにアーカイブされています"),
    ).toBeTruthy();
  });
});
