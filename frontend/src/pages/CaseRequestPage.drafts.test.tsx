// #146（146-A）screens S-18「下書き」・C-120・1-1 AC-4：案件の作成の申請の「説明」欄だけを、利用者ごとに端末へ一時保存する。
// 件名・取引先・担当部署・候補・納期は保存しない（C-82・C-117）。保存の規則そのもの（期限・空白だけは保存しない）は #239 のテストにあるので重ねない。
// 契約（実装前の仮置き。計画 A-7）：features/drafts の公開の入口から useDraft(userId, caseRequestDraftScope()) を使う。
//   キーは「internal-system:draft:v1:<利用者ID>:」で始まる（scope の値はこのテストでは決めない。同じ利用者の下書きが1件だけできることを確かめる）。
//   マウントで復元し、入力のたびに保存する。送信が成功したら消し、失敗したら残す。保存先が使えないときも入力と送信はできる。
//   再申請でフォームに値を入れたときは、元の申請の説明を入れ、それも下書きとして保存する。
// データは架空。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../features/auth";
import { caseRequestDraftScope } from "../features/drafts";
import {
  LeaveGuardProvider,
  useLeaveConfirmation,
} from "../features/leave-guard";
import {
  CLIENT_A,
  DEPT_SALES,
  TEXTS,
  caseRequestItem,
  failPost,
  renderCaseRequestScreen,
  respondChoices,
  respondMyCaseRequests,
  respondProfileDepartment,
  respondSimilar,
} from "../test/case-request-handlers";
import {
  discardAndLeave,
  holdResponse,
  leaveDialogName,
  leaveLink,
} from "../test/leave-guard-harness";
import { server } from "../test/server";
import { CaseRequestPage } from "./CaseRequestPage";

const USER_A = {
  id: "01JTESTUSER00000000000CA01",
  displayName: "testuser_casedraft_a",
  loginId: "testuser_casedraft_a",
};
const USER_B = {
  id: "01JTESTUSER00000000000CB01",
  displayName: "testuser_casedraft_b",
  loginId: "testuser_casedraft_b",
};
const PREFIX = "internal-system:draft:v1:";

/** 利用者の下書きのキーと値（JSON）の一覧 */
function draftsOf(userId: string): { key: string; value: unknown }[] {
  const found: { key: string; value: unknown }[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key === null || !key.startsWith(`${PREFIX}${userId}:`)) continue;
    const raw = window.localStorage.getItem(key);
    found.push({ key, value: raw === null ? null : JSON.parse(raw) });
  }
  return found;
}

function allStoredText(): string {
  let text = "";
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (key !== null) text += `${key}=${window.localStorage.getItem(key)}\n`;
  }
  return text;
}

const titleInput = () => screen.getByRole("textbox", { name: "件名" });
const descriptionInput = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "説明" });
const submitButton = () => screen.getByRole("button", { name: "申請する" });

function prepare(items = [] as ReturnType<typeof caseRequestItem>[]) {
  respondProfileDepartment(DEPT_SALES);
  respondChoices();
  respondSimilar(false);
  return respondMyCaseRequests(items);
}

function renderAs(user: typeof USER_A) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  return renderCaseRequestScreen(<CaseRequestPage />, { user, client });
}

async function fillRequired(user: ReturnType<typeof renderAs>["user"]) {
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "取引先" }),
    CLIENT_A.id,
  );
  await user.type(titleInput(), "[[UNIT_TEST]下書きの件名");
  await user.click(
    await within(screen.getByRole("group", { name: "担当部署" })).findByRole(
      "checkbox",
      { name: DEPT_SALES.name },
    ),
  );
  fireEvent.change(screen.getByLabelText("納期"), {
    target: { value: "2026-12-01" },
  });
}

const original = Object.getOwnPropertyDescriptor(window, "localStorage");
beforeEach(() => {
  // 納期の「今日」を固定する（日本時間 2026-11-17）
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-17T03:00:00.000Z"));
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  if (original !== undefined)
    Object.defineProperty(window, "localStorage", original);
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("#146 S-18 説明欄の下書き（C-120・1-1 AC-4）", () => {
  it("#146 C-120: 説明を入れると、その利用者の下書きが1件だけでき、本文は説明。件名・取引先・部署・納期は保存しない", async () => {
    prepare();
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "下書きの説明");
    await waitFor(() => expect(draftsOf(USER_A.id)).toHaveLength(1));
    const [draft] = draftsOf(USER_A.id);
    expect(draft?.value).toMatchObject({ body: "下書きの説明" });
    const stored = allStoredText();
    expect(stored).not.toContain("下書きの件名");
    expect(stored).not.toContain(CLIENT_A.id);
    expect(stored).not.toContain(DEPT_SALES.id);
    expect(stored).not.toContain("2026-12-01");
  });

  it("#146 1-1 AC-4: 同じ利用者で開き直すと説明を復元する。件名は復元しない", async () => {
    prepare();
    const first = renderAs(USER_A);
    await fillRequired(first.user);
    await first.user.type(descriptionInput(), "復元する説明");
    await waitFor(() => expect(draftsOf(USER_A.id)).toHaveLength(1));
    first.unmount();
    prepare();
    renderAs(USER_A);
    await waitFor(() => expect(descriptionInput().value).toBe("復元する説明"));
    expect((titleInput() as HTMLInputElement).value).toBe("");
  });

  it("#146 1-1 AC-4・C-82: 別の利用者では復元しない", async () => {
    prepare();
    const first = renderAs(USER_A);
    await first.user.type(descriptionInput(), "Aさんの説明");
    await waitFor(() => expect(draftsOf(USER_A.id)).toHaveLength(1));
    first.unmount();
    prepare();
    renderAs(USER_B);
    await screen.findByRole("combobox", { name: "取引先" });
    expect(descriptionInput().value).toBe("");
    expect(draftsOf(USER_B.id)).toEqual([]);
  });

  it("#146 C-120: 送信が成功したら下書きを消す", async () => {
    const { sent } = prepare();
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "送る説明");
    await waitFor(() => expect(draftsOf(USER_A.id)).toHaveLength(1));
    await user.click(submitButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(draftsOf(USER_A.id)).toEqual([]));
  });

  it("#146 C-120: 送信が失敗したら下書きを残す", async () => {
    prepare();
    const failed = failPost("/api/case-requests", 409, {
      code: "CONFLICT",
      message: "審査する人が変わりました。もう一度申請してください",
    });
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "残す説明");
    await user.click(submitButton());
    await waitFor(() => expect(failed).toHaveLength(1));
    await screen.findByRole("alert");
    expect(draftsOf(USER_A.id)[0]?.value).toMatchObject({ body: "残す説明" });
  });

  it("#146 1-1 AC-4: 保存先が使えない（localStorage の参照が SecurityError）ときも、入力と送信はできる", async () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("使えません", "SecurityError");
      },
    });
    const { sent } = prepare();
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "保存できない説明");
    expect(descriptionInput().value).toBe("保存できない説明");
    await user.click(submitButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ description: "保存できない説明" });
  });

  it("#146 計画 A-7: 「修正して再申請」で入れた元の説明も、下書きとして保存する", async () => {
    prepare([
      caseRequestItem("R1", {
        title: "[UNIT_TEST]元の件名",
        description: "元の説明",
        status: "rejected",
        rejectReason: "理由",
        decidedAt: "2026-11-17T04:00:00.000Z",
      }),
    ]);
    const { user } = renderAs(USER_A);
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "自分の申請",
    });
    const scope = (heading.closest("section") ?? document.body) as HTMLElement;
    await user.click(
      await within(scope).findByRole("button", { name: "修正して再申請" }),
    );
    await waitFor(() => expect(descriptionInput().value).toBe("元の説明"));
    await waitFor(() =>
      expect(draftsOf(USER_A.id)[0]?.value).toMatchObject({ body: "元の説明" }),
    );
  });
});

// #556（計画 第3版 第1節の D1・D3・D4・説明なし・重大7、第3節の X2・X3・X7）：申請の説明の欄。
// 別のタブの保存は、端末の値を直接書き換えて見立てる（キーは公開の caseRequestDraftScope で組む。期待値は独立に書く）。
// 期待は本人の決定（項目257・12月28日15時ごろ）・計画・設計書から決め、今の動き（無条件に消す）には合わせない。
// X2 は、再申請で書きかけが置き換わる今の動きが次の PR まで残ることの対照（今と同じく端末から消える）。データは架空。
const OTHER_TAB = "[UNIT_TEST]556別のタブの説明";
const draftKeyOf = (userId: string) =>
  `${PREFIX}${userId}:${caseRequestDraftScope()}`;
const putOtherTab = (body: string) =>
  window.localStorage.setItem(
    draftKeyOf(USER_A.id),
    JSON.stringify({ body, updatedAt: Date.now() + 1 }),
  );
const storedBody = (userId: string): unknown => {
  const raw = window.localStorage.getItem(draftKeyOf(userId));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && "body" in parsed
    ? parsed.body
    : undefined;
};
/**
 * 送信の記録が count 件、成功で終わるのを待ち、成功の後の処理（mutateAsync の後ろ）まで済ませる。
 * 成功を確かめてから、約束の続きを流すために次の番を1回だけ待つ（時間を決めて待つのではない）
 */
async function waitSendsSucceeded(client: QueryClient, count: number) {
  await waitFor(() =>
    expect(
      client
        .getMutationCache()
        .getAll()
        .filter((mutation) => mutation.state.status === "success"),
    ).toHaveLength(count),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** 申請の POST を止める。only を渡すと、その回の要求だけを止める（1回目なら 1） */
function holdCaseRequestPosts(only?: number) {
  const gate = holdResponse();
  let started = 0;
  server.use(
    http.post("/api/case-requests", async () => {
      started += 1;
      if (only === undefined || started === only) await gate.promise;
      return undefined;
    }),
  );
  return { release: gate.resolve, started: () => started };
}

/** 自分の申請の一覧の取り直しを止める（最初の一覧を読み終えた後に呼ぶ。以後の GET をすべて止める） */
function holdListRefetch() {
  const gate = holdResponse();
  let held = 0;
  server.use(
    http.get("/api/case-requests/mine", async () => {
      held += 1;
      await gate.promise;
      return undefined;
    }),
  );
  return { release: gate.resolve, held: () => held };
}

function renderWith(client: QueryClient, user: typeof USER_A = USER_A) {
  return renderCaseRequestScreen(<CaseRequestPage />, { user, client });
}

const resubmitButton = async () => {
  const heading = await screen.findByRole("heading", {
    level: 2,
    name: "自分の申請",
  });
  const scope = (heading.closest("section") ?? document.body) as HTMLElement;
  return within(scope).findByRole("button", { name: "修正して再申請" });
};

const rejected = (description: string) =>
  caseRequestItem("R556", {
    title: "[UNIT_TEST]556元の件名",
    description,
    status: "rejected",
    rejectReason: "理由",
    decidedAt: "2026-11-17T04:00:00.000Z",
  });

describe("#556 申請の説明：送信・空にする・破棄で、別のタブの書きかけを消さない", () => {
  it("#556 D1（申請）: 送信に成功しても、後から別のタブが保存した説明は端末に残る", async () => {
    const { sent } = prepare();
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    putOtherTab(OTHER_TAB);
    await user.click(submitButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    await screen.findByText(TEXTS.submitted);
    expect(descriptionInput().value).toBe("");
    expect(storedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 D3（申請）: 説明を1回で空にしても、後から別のタブが保存した説明は端末に残る", async () => {
    prepare();
    const { user } = renderAs(USER_A);
    await user.type(descriptionInput(), "[[UNIT_TEST]556空にする説明");
    putOtherTab(OTHER_TAB);
    await user.clear(descriptionInput());
    expect(descriptionInput().value).toBe("");
    expect(storedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 説明なし: 説明を空のまま送って成功しても、開いた後に別のタブが保存した説明は端末に残る", async () => {
    const { sent } = prepare();
    const { user } = renderAs(USER_A);
    await fillRequired(user);
    putOtherTab(OTHER_TAB);
    await user.click(submitButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({ description: "" });
    await screen.findByText(TEXTS.submitted);
    expect(storedBody(USER_A.id)).toBe(OTHER_TAB);
  });
});

// 離脱の確認の提供元（LeaveGuardProvider）の中で申請の画面を描く。test/leave-guard-harness の renderLeaveGuard と同じ組み方に、
// 利用者のセッションを足したもの（申請の画面は、セッションの利用者 ID で下書きを開くため）。
function LogoutProbe() {
  const confirmation = useLeaveConfirmation();
  const [result, setResult] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (confirmation === null) throw new Error("提供元がありません");
          void confirmation
            .confirmLeave()
            .then((leave) => setResult(String(leave)));
        }}
      >
        ログアウトを確かめる
      </button>
      <output data-testid="logout-result">{result}</output>
    </>
  );
}

function renderGuardedForm() {
  const prepared = prepare();
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const session = {
    user: USER_A,
    mustChangePassword: false,
    reauthenticatedAt: null,
    permissions: [],
  };
  client.setQueryData(authKeys.session, session);
  server.use(http.get("/api/auth/session", () => HttpResponse.json(session)));
  const router = createMemoryRouter(
    [
      {
        element: (
          <LeaveGuardProvider>
            <Link to="/other">別の画面</Link>
            <Outlet />
          </LeaveGuardProvider>
        ),
        children: [
          {
            path: "/case-requests",
            element: (
              <>
                <CaseRequestPage />
                <LogoutProbe />
              </>
            ),
          },
          { path: "/other", element: <h1>別の画面です</h1> },
        ],
      },
    ],
    { initialEntries: ["/case-requests"] },
  );
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { user, client, ...prepared };
}
const logoutResult = () => screen.getByTestId("logout-result").textContent;

describe("#556 D4・重大7 申請の説明（離脱の確認あり）", () => {
  it("#556 D4（申請）: 「破棄して離れる」でも、開いた後に別のタブが保存した説明は端末に残る", async () => {
    const { user } = renderGuardedForm();
    await user.type(descriptionInput(), "[[UNIT_TEST]556破棄する説明");
    putOtherTab(OTHER_TAB);
    await user.click(leaveLink());
    await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
    expect(storedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 重大7（申請）: 応答を待つ間に説明へ書き足して成功したら、説明も端末も残り、ほかの欄は空に戻り、説明が変更ありのまま離れる時に確認が出る", async () => {
    const { user, sent } = renderGuardedForm();
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    const held = holdCaseRequestPosts();
    await user.click(submitButton());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(descriptionInput(), "の書き足し");
    held.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toMatchObject({
      description: "[UNIT_TEST]556送る説明",
    });
    await screen.findByText(TEXTS.submitted);
    expect(descriptionInput().value).toBe("[UNIT_TEST]556送る説明の書き足し");
    expect((titleInput() as HTMLInputElement).value).toBe("");
    expect(storedBody(USER_A.id)).toBe("[UNIT_TEST]556送る説明の書き足し");
    await user.click(leaveLink());
    expect(
      await screen.findByRole("dialog", { name: leaveDialogName }),
    ).toBeTruthy();
  });

  it("#556 X4: 書き足しが残った後に離れて「破棄」すると、端末の説明も消える（この欄が最後に書いた値のため）", async () => {
    const { user, sent } = renderGuardedForm();
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    const held = holdCaseRequestPosts();
    await user.click(submitButton());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(descriptionInput(), "の書き足し");
    held.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    await screen.findByText(TEXTS.submitted);
    await user.click(leaveLink());
    await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
    expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull();
  });

  it("#556 重大7（申請）: 書き足しても送った時の説明に戻してから成功したら、今どおり空にして消し、確認なしで離れられる（対照）", async () => {
    const { user, sent } = renderGuardedForm();
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    const held = holdCaseRequestPosts();
    await user.click(submitButton());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(descriptionInput(), "あ{Backspace}");
    held.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    await screen.findByText(TEXTS.submitted);
    expect(descriptionInput().value).toBe("");
    expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull();
    await user.click(leaveLink());
    await screen.findByRole("heading", { name: "別の画面です" });
  });

  it("#556 決まり2（対）: 書き足さずに成功したら、待っていたログアウトの確認はそのまま進む（今と同じ。対照）", async () => {
    const { user, sent } = renderGuardedForm();
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    const held = holdCaseRequestPosts();
    await user.click(submitButton());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.click(
      screen.getByRole("button", { name: "ログアウトを確かめる" }),
    );
    await screen.findByRole("dialog", { name: leaveDialogName });
    held.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() => expect(logoutResult()).toBe("true"));
  });

  it("#556 決まり2（対）: 説明に書き足して成功したら、待っていたログアウトの確認は勝手に進まない", async () => {
    const { user, sent, client } = renderGuardedForm();
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556送る説明");
    const held = holdCaseRequestPosts();
    await user.click(submitButton());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(descriptionInput(), "の書き足し");
    await user.click(
      screen.getByRole("button", { name: "ログアウトを確かめる" }),
    );
    await screen.findByRole("dialog", { name: leaveDialogName });
    held.release();
    await waitFor(() => expect(sent).toHaveLength(1));
    await screen.findByText(TEXTS.submitted);
    await waitSendsSucceeded(client, 1);
    expect(logoutResult()).toBe("");
    expect(screen.getByRole("dialog", { name: leaveDialogName })).toBeTruthy();
  });
});

// X2・X3：旧フォームで送り、応答の前に「修正して再申請」で新しいフォームに替わる。切り替えの時点を3つに分ける。
//   a 旧フォームの入力直後に切り替える（申請の POST を止める）
//   b 一覧の取り直しの間に切り替える（POST は返し、成功の後の一覧の GET を止める）
//   c 新しいフォームに書いた後、親ごと離れて同じ利用者で開き直してから、旧の応答が返る
// X3 は旧フォームに書き足してから切り替える（旧は「変えた」側になり、消さない）。X2 は書き足さない（今と同じく端末から消える。対照）。
type Timing = "a" | "b" | "c";
const timings: [string, Timing][] = [
  ["旧フォームの入力直後に切り替え", "a"],
  ["一覧の取り直しの間に切り替え", "b"],
  ["親ごと離れて同じ利用者で開き直す", "c"],
];
const NEW_TEXT = "[UNIT_TEST]556元の説明の新しい入力";

async function switchDuringSend(timing: Timing, appendToOld: boolean) {
  const { sent } = prepare([rejected("[UNIT_TEST]556元の説明")]);
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  const first = renderWith(client);
  // 最初の一覧（再申請のボタン）を読み終えてから、応答を止める
  await resubmitButton();
  await fillRequired(first.user);
  await first.user.type(descriptionInput(), "[[UNIT_TEST]556旧で送る説明");
  const post = timing === "b" ? null : holdCaseRequestPosts();
  const list = timing === "b" ? holdListRefetch() : null;
  await first.user.click(submitButton());
  if (post !== null) await waitFor(() => expect(post.started()).toBe(1));
  if (list !== null) await waitFor(() => expect(list.held()).toBe(1));
  if (appendToOld) await first.user.type(descriptionInput(), "の書き足し");
  await first.user.click(await resubmitButton());
  await waitFor(() =>
    expect(descriptionInput().value).toBe("[UNIT_TEST]556元の説明"),
  );
  await first.user.type(descriptionInput(), "の新しい入力");
  expect(storedBody(USER_A.id)).toBe(NEW_TEXT);
  if (timing === "c") {
    first.unmount();
    renderWith(client);
    await waitFor(() => expect(descriptionInput().value).toBe(NEW_TEXT));
  }
  post?.release();
  list?.release();
  await waitFor(() => expect(sent).toHaveLength(1));
  // 送ったのは旧フォームの送信時の説明（書き足しは含まない）
  expect(sent[0]?.body).toMatchObject({
    description: "[UNIT_TEST]556旧で送る説明",
  });
  await waitSendsSucceeded(client, 1);
}

describe("#556 X2・X3 送信の応答の前に「修正して再申請」へ替わる", () => {
  it.each(timings)(
    "#556 X3（%s）: 旧フォームに書き足してから替わり、旧の応答が成功しても、新しいフォームの説明は端末にも画面にも残る",
    async (_label, timing) => {
      await switchDuringSend(timing, true);
      expect(storedBody(USER_A.id)).toBe(NEW_TEXT);
      expect(descriptionInput().value).toBe(NEW_TEXT);
    },
  );

  it.each(timings)(
    "#556 X2（%s。今と同じ。対照）: 旧フォームに書き足さずに替わると、旧の応答の成功で新しいフォームの説明は端末から消えるが、画面には残る",
    async (_label, timing) => {
      await switchDuringSend(timing, false);
      expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull();
      expect(descriptionInput().value).toBe(NEW_TEXT);
    },
  );

  it("#556 X3: 新しいフォームで送って成功した後に、遅れて旧の応答が成功しても、端末に説明を保存し直さない（対照）", async () => {
    const { sent } = prepare([rejected("[UNIT_TEST]556元の説明")]);
    const { user, client } = renderAs(USER_A);
    await fillRequired(user);
    await user.type(descriptionInput(), "[[UNIT_TEST]556旧で送る説明");
    const post = holdCaseRequestPosts(1);
    await user.click(submitButton());
    await waitFor(() => expect(post.started()).toBe(1));
    await user.type(descriptionInput(), "の書き足し");
    await user.click(await resubmitButton());
    await waitFor(() =>
      expect(descriptionInput().value).toBe("[UNIT_TEST]556元の説明"),
    );
    await user.type(descriptionInput(), "の新しい入力");
    await user.click(submitButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    await waitFor(() =>
      expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull(),
    );
    post.release();
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitSendsSucceeded(client, 2);
    expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull();
  });
});

describe("#556 X7 元の説明が空の申請で「修正して再申請」", () => {
  it("#556 X7: 開いた後に別のタブが保存した説明は、元の説明が空の再申請で消えず、フォームの説明は空", async () => {
    prepare([rejected("")]);
    const { user } = renderAs(USER_A);
    await screen.findByRole("combobox", { name: "取引先" });
    putOtherTab(OTHER_TAB);
    await user.click(await resubmitButton());
    await waitFor(() =>
      expect((titleInput() as HTMLInputElement).value).toBe(
        "[UNIT_TEST]556元の件名",
      ),
    );
    expect(descriptionInput().value).toBe("");
    expect(storedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 X7（対照）: 別のタブの説明を開いた時に復元していたら、元の説明が空の再申請で消える（控えと同じ値のため。今と同じ）", async () => {
    putOtherTab(OTHER_TAB);
    prepare([rejected("")]);
    const { user } = renderAs(USER_A);
    await waitFor(() => expect(descriptionInput().value).toBe(OTHER_TAB));
    await user.click(await resubmitButton());
    await waitFor(() =>
      expect((titleInput() as HTMLInputElement).value).toBe(
        "[UNIT_TEST]556元の件名",
      ),
    );
    expect(descriptionInput().value).toBe("");
    expect(window.localStorage.getItem(draftKeyOf(USER_A.id))).toBeNull();
  });
});
