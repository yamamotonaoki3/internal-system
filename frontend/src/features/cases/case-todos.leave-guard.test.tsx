import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  holdResponse,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { server } from "../../test/server";
import { respondProfileWorld } from "../../test/profile-handlers";
import type { CaseParticipant } from "./api/case-api";
import { CaseTodoAddForm } from "./components/CaseTodoAddForm";
import { CaseTodoEditDialog } from "./components/CaseTodoEditDialog";
import { useCaseTodos } from "./hooks/useCaseTodos";

const CASE_ID = "test-case-245";
const participants: CaseParticipant[] = ["A", "B"].map((suffix) => ({
  userId: `testuser_${suffix}`,
  displayName: `testuser_${suffix}`,
  departmentName: null,
  isActive: true,
  isCreator: false,
  autoRole: null,
  removable: true,
}));
const title = () => screen.getByRole("textbox", { name: "題名" });
const assignee = () => screen.getByRole("combobox", { name: "担当者" });

function renderForm() {
  const onAdded = vi.fn();
  return {
    onAdded,
    ...renderLeaveGuard(
      <CaseTodoAddForm
        caseId={CASE_ID}
        participants={participants}
        busy={false}
        onAdded={onAdded}
        onStart={vi.fn()}
        onError={vi.fn()}
      />,
    ),
  };
}

const success = () =>
  HttpResponse.json(
    {
      id: "test-todo-245",
      title: "[E2E_TEST]送信する題名",
      completed: false,
      version: 1,
      assignee: {
        userId: "testuser_A",
        displayName: "testuser_A",
        isActive: true,
      },
      previousAssignee: null,
      completedAssignee: null,
      progress: { done: 0, total: 1 },
    },
    { status: 201 },
  );

function EditForm({ onClose }: { onClose: () => void }) {
  const todos = useCaseTodos(CASE_ID, true);
  return (
    <CaseTodoEditDialog
      caseId={CASE_ID}
      participants={participants}
      todos={todos}
      busy={false}
      onClose={onClose}
      onSaved={vi.fn()}
      todo={{
        id: "test-todo-245",
        title: "[E2E_TEST]元の題名",
        completed: false,
        version: 1,
        assignee: null,
        previousAssignee: null,
        completedAssignee: null,
      }}
    />
  );
}

it("#245 AC-1・AC-4 T-19: TODO の担当者だけを変更した場合と 409 の後に閉じる場合に確認する", async () => {
  respondProfileWorld();
  server.use(
    http.get(`/api/cases/${CASE_ID}/todos`, () =>
      HttpResponse.json({ items: [], nextCursor: null, progress: null }),
    ),
    http.patch(`/api/cases/${CASE_ID}/todos/test-todo-245`, () =>
      HttpResponse.json(
        { code: "CONFLICT", message: "保存が競合しました" },
        { status: 409 },
      ),
    ),
  );
  const close = vi.fn();
  const { user } = renderLeaveGuard(<EditForm onClose={close} />);
  const cancel = screen.getByRole("button", { name: "キャンセル" });
  await user.selectOptions(assignee(), "testuser_A");
  await user.click(cancel);
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(title());
  await user.click(screen.getByRole("button", { name: "保存する" }));
  await screen.findByRole("alert");
  expect(assignee()).toHaveProperty("value", "testuser_A");
  await user.click(cancel);
  await user.click(await continueEditing());
  expect(close).not.toHaveBeenCalled();
});

it("#245 AC-1・AC-2 T-20: 題名と担当者のどちらかだけを変えても確認する", async () => {
  const { user } = renderForm();
  await user.type(title(), " ");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.clear(title());
  await user.selectOptions(assignee(), "testuser_A");
  await user.click(leaveLink());
  await user.click(await continueEditing());
  await user.selectOptions(assignee(), "");
  await user.click(leaveLink());
  await screen.findByRole("heading", { name: "別の画面です" });
});

it.each([201, 422])(
  "#245 AC-2 T-20b/T-20c: 担当者の基準は追加成功のときだけ更新する（HTTP %i）",
  async (status) => {
    const sent = vi.fn();
    const { onAdded, user } = renderForm();
    await user.type(title(), "[[E2E_TEST]先に保存する題名");
    await user.selectOptions(assignee(), "testuser_A");
    // 先に成功した A を基準にする。
    const add = screen.getByRole("button", { name: "追加する" });
    server.use(http.post(`/api/cases/${CASE_ID}/todos`, () => success()));
    await user.click(add);
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));

    const second = holdResponse();
    server.use(
      http.post(`/api/cases/${CASE_ID}/todos`, async ({ request }) => {
        sent(await request.json());
        await second.promise;
        return status === 201
          ? success()
          : HttpResponse.json(
              {
                code: "VALIDATION_ERROR",
                message: "担当者を選び直してください",
                fields: ["assigneeUserId"],
              },
              { status },
            );
      }),
    );
    await user.type(title(), "[[E2E_TEST]送信する題名");
    await user.click(add);
    try {
      await waitFor(() =>
        expect(sent).toHaveBeenCalledWith({
          title: "[E2E_TEST]送信する題名",
          assigneeUserId: "testuser_A",
        }),
      );
      await user.selectOptions(assignee(), "testuser_B");
    } finally {
      second.resolve();
    }
    if (status === 422) {
      await screen.findByText("担当者を選び直してください");
      expect(title()).toHaveProperty("value", "[E2E_TEST]送信する題名");
      await user.clear(title());
      expect(assignee()).toHaveProperty("value", "testuser_B");
      await user.click(leaveLink());
      await user.click(await continueEditing());
      await user.selectOptions(assignee(), "testuser_A");
    } else {
      await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(2));
      expect(title()).toHaveProperty("value", "");
      expect(assignee()).toHaveProperty("value", "testuser_B");
      await user.selectOptions(assignee(), "testuser_A");
      await user.click(leaveLink());
      await user.click(await continueEditing());
      await user.selectOptions(assignee(), "testuser_B");
    }
    await user.click(leaveLink());
    await screen.findByRole("heading", { name: "別の画面です" });
    expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
  },
);
