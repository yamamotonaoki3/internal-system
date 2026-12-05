import { screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  caseRequestItem,
  CANDIDATE,
  CLIENT_A,
  DEPT_DEV,
  DEPT_SALES,
  failPost,
  respondChoices,
  respondMyCaseRequests,
  respondSimilar,
  TEXTS,
} from "../../test/case-request-handlers";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { caseRequestDraftScope, useDraft } from "../drafts";
import { CaseRequestForm } from "./components/CaseRequestForm";
import { RejectReasonDialog } from "./components/RejectReasonDialog";

const USER_ID = "01JTESTUSER00000000000245";
const KEY = `internal-system:draft:v1:${USER_ID}:${caseRequestDraftScope()}`;
const BODY = "[E2E_TEST]復元した説明";

function Form({
  resubmit = null,
}: {
  resubmit?: ReturnType<typeof caseRequestItem> | null;
}) {
  const draft = useDraft(USER_ID, caseRequestDraftScope());
  return (
    <CaseRequestForm
      clients={[CLIENT_A]}
      departments={[DEPT_SALES, DEPT_DEV]}
      userId={USER_ID}
      draft={draft}
      resubmit={resubmit}
      canRequest
    />
  );
}

it.each([false, true])(
  "#245 AC-2・AC-4 T-10: 復元した説明の下書きは、変更して破棄した場合だけ消す（変更 %s）",
  async (dirty) => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ body: BODY, updatedAt: Date.now() }),
    );
    const { user } = renderLeaveGuard(<Form />);
    const description = screen.getByRole("textbox", { name: "説明" });
    expect(description).toHaveProperty("value", BODY);
    if (dirty) await user.type(description, "の続き");
    await user.click(leaveLink());
    if (dirty) await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
    if (dirty) expect(window.localStorage.getItem(KEY)).toBeNull();
    else expect(window.localStorage.getItem(KEY)).toContain(BODY);
  },
);

function requestToResubmit() {
  return caseRequestItem("245", {
    status: "rejected",
    candidates: [
      { userId: CANDIDATE.id, displayName: CANDIDATE.displayName },
      {
        userId: "01JTESTCASEREQCANDIDATE02",
        displayName: "testuser_245_candidate",
      },
    ],
  });
}

const removeCandidate = () =>
  screen.getByRole("button", { name: `${CANDIDATE.displayName}を外す` });

it("#245 AC-2: 再申請で担当部署を選び直して元に戻すと、確認なしで離れ、説明の下書きが残る", async () => {
  respondSimilar(false);
  const saved = JSON.stringify({ body: BODY, updatedAt: Date.now() });
  window.localStorage.setItem(KEY, saved);
  const source = caseRequestItem("245", {
    status: "rejected",
    description: BODY,
    departments: [
      { ...DEPT_SALES, isActive: true },
      { ...DEPT_DEV, isActive: true },
    ],
  });
  const { user } = renderLeaveGuard(<Form resubmit={source} />);
  const sales = screen.getByRole("checkbox", { name: DEPT_SALES.name });
  const development = screen.getByRole("checkbox", { name: DEPT_DEV.name });
  expect(sales).toHaveProperty("checked", true);
  expect(development).toHaveProperty("checked", true);

  await user.click(sales);
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.click(sales);
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(window.localStorage.getItem(KEY)).toBe(saved);
});

it("#245 AC-2 T-10b: 候補を外して足し直したとき、順番の違いだけでは確認しない", async () => {
  respondChoices();
  respondSimilar(false);
  const { user } = renderLeaveGuard(<Form resubmit={requestToResubmit()} />);
  await user.click(removeCandidate());
  await user.type(
    screen.getByRole("textbox", { name: "候補の検索" }),
    CANDIDATE.displayName,
  );
  await user.click(
    await screen.findByRole("button", {
      name: `${CANDIDATE.displayName}を追加`,
    }),
  );
  expect(removeCandidate()).toBeTruthy();
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it("#245 AC-2 T-10b: 再申請で候補だけ変えて失敗すると確認が残り、成功で空を基準にする", async () => {
  respondChoices();
  respondSimilar(false);
  const { user } = renderLeaveGuard(<Form resubmit={requestToResubmit()} />);
  const submit = screen.getByRole("button", { name: "申請する" });
  await user.click(removeCandidate());
  failPost("/api/case-requests", 422, {
    code: "VALIDATION_ERROR",
    message: "候補を確かめてください",
    fields: ["candidateIds"],
  });
  await user.click(submit);
  await screen.findByText("候補を確かめてください");
  await user.click(leaveLink());
  await user.click(await continueEditing());

  respondMyCaseRequests();
  await user.click(submit);
  await screen.findByText(TEXTS.submitted);
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it("#245 AC-1・AC-4 T-21: 案件申請の却下理由を入力すると Esc で確認する", async () => {
  const close = vi.fn();
  const { user } = renderLeaveGuard(
    <RejectReasonDialog pending={false} onSubmit={vi.fn()} onClose={close} />,
  );
  const dialog = screen.getByRole("dialog", { name: "却下の理由" });
  const reason = within(dialog).getByRole("textbox", { name: "理由" });
  await user.type(reason, "テスト却下理由");
  cancelDialog(dialog);
  await user.click(await continueEditing());
  expect(close).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(reason);
});
