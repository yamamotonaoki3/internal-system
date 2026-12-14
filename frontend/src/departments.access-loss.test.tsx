// #506 AC-2：部署の管理の取得が 403 で確定したら、描画や購読の通知を待たずに守りへ伝える。
// TanStack Query の通知を止めたまま取り直して確かめる。データは架空。
import { notifyManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DepartmentCreateForm } from "./features/departments/DepartmentCreateForm";
import {
  DepartmentManagement,
  DepartmentsManager,
} from "./features/departments/DepartmentsManager";
import { DepartmentCreatePage } from "./pages/DepartmentCreatePage";
import { installDomStubs, type DomStubs } from "./test/app-shell-harness";
import { TEST_PASSWORD, TEST_USER } from "./test/auth-handlers";
import { deferred } from "./test/channel-admin-handlers";
import {
  DEV,
  MEMBER_SALES,
  SALES,
  renderDepartments,
  respondDepartments,
} from "./test/department-harness";
import { server } from "./test/server";

let stubs: DomStubs;
const pending: (() => void)[] = [];
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
  notifyManager.setScheduler((notify) => setTimeout(notify, 0));
  for (const notify of pending.splice(0)) notify();
});

const forbidden = () =>
  HttpResponse.json(
    { code: "FORBIDDEN", message: "[UNIT_TEST_506]拒否" },
    { status: 403 },
  );

type View = ReturnType<typeof renderDepartments>;

const cases: {
  name: string;
  at: string;
  url: string;
  keyPart: string;
  open: (view: View) => Promise<unknown>;
}[] = [
  {
    name: "一覧",
    at: "/departments",
    url: "/api/admin/departments",
    keyPart: "list",
    open: () => screen.findByText(SALES.name),
  },
  {
    name: "作成画面の候補",
    at: "/departments/new",
    url: "/api/admin/departments/owner-candidates",
    keyPart: "owner-candidates",
    open: () => screen.findByLabelText("オーナー"),
  },
  {
    name: "オーナー変更の候補",
    at: "/departments",
    url: "/api/admin/departments/owner-candidates",
    keyPart: "owner-candidates",
    open: async (view) => {
      await screen.findByText(SALES.name);
      await view.user.click(
        screen.getByRole("button", { name: `${SALES.name}のオーナーを変更` }),
      );
      return screen.findByLabelText("新しいオーナー");
    },
  },
  {
    name: "無効化の状況",
    at: "/departments",
    url: "/api/admin/departments/:id/deactivation",
    keyPart: "deactivation",
    open: async (view) => {
      await view.user.click(
        await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
      );
      return screen.findByRole("dialog", { name: "部署の無効化" });
    },
  },
];

describe("#506 AC-2 部署の管理の取得の拒否", () => {
  it.each(cases)(
    "#506 AC-2: $nameの403は、通知を待たずにホームへ移す",
    async ({ at, url, keyPart, open }) => {
      respondDepartments();
      server.use(
        http.get("/api/admin/departments/:id/deactivation", () =>
          HttpResponse.json({
            departmentId: SALES.id,
            version: SALES.version,
            canDeactivate: true,
            blockers: [],
          }),
        ),
      );
      const view = renderDepartments(
        [
          { path: "/departments", element: <DepartmentsManager /> },
          { path: "/departments/new", element: <DepartmentCreatePage /> },
          { path: "/", element: <h1>ホーム</h1> },
        ],
        { at },
      );
      await open(view);
      server.use(http.get(url, forbidden));
      notifyManager.setScheduler((notify) => pending.push(notify));
      await act(async () => {
        await view.client.refetchQueries({
          predicate: ({ queryKey }) => queryKey[3] === keyPart,
        });
      });
      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
    },
  );
});

/** 再認証の手前まで、その操作を送る。pending は付け替えが必要な案件の数 */
const writes: {
  name: string;
  target: "list" | "create";
  pendingCases: number;
  submit: (view: View) => Promise<unknown>;
}[] = [
  {
    name: "改名",
    target: "list",
    pendingCases: 0,
    submit: async ({ user }) => {
      await user.click(
        await screen.findByRole("button", {
          name: `${SALES.name}の名前を変更`,
        }),
      );
      await user.type(screen.getByLabelText("部署名"), "改");
      await user.click(screen.getByRole("button", { name: "保存" }));
    },
  },
  {
    name: "作成",
    target: "create",
    pendingCases: 0,
    submit: async ({ user }) => {
      await user.type(
        await screen.findByLabelText("部署名"),
        "[[UNIT_TEST]]新設",
      );
      await user.click(screen.getByRole("button", { name: "作成" }));
    },
  },
  {
    name: "オーナー変更",
    target: "list",
    pendingCases: 0,
    submit: async ({ user }) => {
      await user.click(
        await screen.findByRole("button", {
          name: `${SALES.name}のオーナーを変更`,
        }),
      );
      await screen.findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      });
      await user.selectOptions(
        screen.getByRole("combobox", { name: "新しいオーナー" }),
        MEMBER_SALES.id,
      );
      await user.click(screen.getByRole("button", { name: "内容を確認" }));
      await user.click(screen.getByRole("button", { name: "変更する" }));
    },
  },
  {
    name: "無効化",
    target: "list",
    pendingCases: 0,
    submit: async ({ user }) => {
      await user.click(
        await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
      );
      const button = await screen.findByRole<HTMLButtonElement>("button", {
        name: "無効にする",
      });
      await waitFor(() => expect(button.disabled).toBe(false));
      await user.click(button);
    },
  },
  {
    name: "付け替え",
    target: "list",
    pendingCases: 1,
    submit: async ({ user }) => {
      await user.click(
        await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
      );
      const select = await screen.findByRole("combobox", {
        name: "一括の付け替え先",
      });
      await waitFor(() => expect(select.hasAttribute("disabled")).toBe(false));
      await user.selectOptions(select, DEV.id);
      await user.click(screen.getByRole("button", { name: "1件を付け替える" }));
    },
  },
];

describe("#506 AC-2 部署の管理の拒否が確定した後の書き込み", () => {
  it.each(writes)(
    "#506 AC-2: $nameの再認証を待つ間に守りの合図が止まったら、画面が残っていても送らない",
    async ({ target, pendingCases, submit }) => {
      const responses = respondDepartments();
      const gate = deferred();
      let reauthCalls = 0;
      let destructive = 0;
      const base = "/api/admin/departments/:id";
      server.use(
        http.get(`${base}/deactivation`, () =>
          HttpResponse.json({
            id: SALES.id,
            name: SALES.name,
            isActive: true,
            version: SALES.version,
            memberCount: 0,
            ownerHandedOver: true,
            caseCount: pendingCases,
            requestCount: 0,
            canDeactivate: pendingCases === 0,
          }),
        ),
        http.get(`${base}/reassignment-targets`, () =>
          HttpResponse.json({
            items: [
              {
                kind: "case",
                id: "01JTE2E0000000000000506001",
                title: "[UNIT_TEST_506]進行中の案件",
                caseNumber: "QZD-261212-0001",
                status: "active",
                departments: [SALES],
              },
            ],
            targetToken: "1".repeat(64),
            nextCursor: null,
          }),
        ),
        http.post(`${base}/deactivate`, () => {
          destructive += 1;
          return HttpResponse.json({}, { status: 500 });
        }),
        http.post(`${base}/reassign`, () => {
          destructive += 1;
          return HttpResponse.json({}, { status: 500 });
        }),
        http.post("/api/auth/reauthenticate", async () => {
          reauthCalls += 1;
          await gate.promise;
          return HttpResponse.json({
            reauthenticatedAt: new Date().toISOString(),
          });
        }),
      );
      const guard = new AbortController();
      const view = renderDepartments(
        [
          {
            path: "/departments",
            element: (
              <DepartmentManagement
                userId={TEST_USER.id}
                onForbidden={vi.fn()}
                signal={guard.signal}
              />
            ),
          },
          {
            path: "/departments/new",
            element: <DepartmentCreateForm signal={guard.signal} />,
          },
        ],
        { at: target === "create" ? "/departments/new" : "/departments" },
      );
      await submit(view);
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await view.user.type(
        within(reauth).getByLabelText("パスワード", { exact: true }),
        TEST_PASSWORD,
      );
      await view.user.click(
        within(reauth).getByRole("button", { name: "再認証" }),
      );
      await waitFor(() => expect(reauthCalls).toBe(1));
      await act(async () => {
        guard.abort();
        gate.release();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(responses.sent).toHaveLength(0);
      expect(destructive).toBe(0);
    },
  );
});
