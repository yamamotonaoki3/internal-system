// #506 AC-2：部署の管理の取得が 403 で確定したら、描画や購読の通知を待たずに守りへ伝える。
// TanStack Query の通知を止めたまま取り直して確かめる。データは架空。
import { notifyManager } from "@tanstack/react-query";
import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DepartmentsManager } from "./features/departments/DepartmentsManager";
import { DepartmentCreatePage } from "./pages/DepartmentCreatePage";
import { installDomStubs, type DomStubs } from "./test/app-shell-harness";
import {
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
