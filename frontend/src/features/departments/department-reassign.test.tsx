import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installDomStubs, type DomStubs } from "../../test/app-shell-harness";
import { TEST_PASSWORD, TEST_USER } from "../../test/auth-handlers";
import {
  DEV,
  HQ,
  SALES,
  renderDepartments,
  respondDepartments,
  respondReauth,
} from "../../test/department-harness";
import { server } from "../../test/server";
import {
  DepartmentAccessDeniedNotice,
  DepartmentsManager,
} from "./DepartmentsManager";
import { departmentKeys } from "./query-keys";

const base = `/api/admin/departments/${SALES.id}`;
const inactive = {
  ...DEV,
  id: "01JTE2E00000000000154C0021",
  name: "[UNIT_TEST]無効な部署154c",
  isActive: false,
};
const targetToken = "1".repeat(64);
const newerToken = "2".repeat(64);
const first = {
  kind: "case",
  id: "01JTE2E00000000000154C0001",
  title: "[UNIT_TEST]進行中の案件154c",
  caseNumber: "QZD-261212-0001",
  status: "active",
  departments: [SALES, inactive],
};
const second = {
  kind: "case_request",
  id: "01JTE2E00000000000154C0002",
  title: "[UNIT_TEST]審査中の申請154c",
  caseNumber: null,
  status: "pending",
  departments: [SALES],
};

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

function setup(mode: "success" | "conflict" | "forbidden") {
  const writes: unknown[] = [];
  let items = [first, second];
  let destinationActive = true;
  let revoked = false;
  let reads = 0;
  respondDepartments([SALES, HQ, DEV, inactive], [], {
    list: (departments) =>
      HttpResponse.json({
        items: departments.map((item) =>
          item.id === DEV.id ? { ...item, isActive: destinationActive } : item,
        ),
        nextCursor: null,
      }),
  });
  respondReauth();
  server.use(
    http.get(`${base}/deactivation`, () =>
      HttpResponse.json({
        id: SALES.id,
        name: SALES.name,
        isActive: true,
        version: writes.length === 0 ? 7 : 8,
        memberCount: 0,
        ownerHandedOver: true,
        caseCount: items.includes(first) ? 1 : 0,
        requestCount: items.includes(second) ? 1 : 0,
        canDeactivate: items.length === 0,
      }),
    ),
    http.get(`${base}/reassignment-targets`, ({ request }) => {
      reads += 1;
      const more = new URL(request.url).searchParams.has("cursor");
      if (revoked || (mode === "forbidden" && more))
        return HttpResponse.json(
          { code: "FORBIDDEN", message: "部署を管理できなくなりました" },
          { status: 403 },
        );
      return HttpResponse.json({
        items: mode === "forbidden" ? [first] : items,
        nextCursor: mode === "forbidden" ? "cursor-for-second-page" : null,
        targetToken: writes.length === 0 ? targetToken : newerToken,
      });
    }),
    http.post(`${base}/reassign`, async ({ request }) => {
      writes.push(await request.json());
      if (mode === "conflict") {
        items = [second];
        destinationActive = false;
        return HttpResponse.json(
          {
            code: "CONFLICT",
            message:
              "付け替えの対象が変わりました。一覧を読み込み直してください",
          },
          { status: 409 },
        );
      }
      items = [];
      return HttpResponse.json({
        departmentId: SALES.id,
        version: 8,
        updatedAt: new Date().toISOString(),
        caseCount: 1,
        requestCount: 1,
        caseJoinCount: 0,
        notifiedRequestCount: 1,
      });
    }),
  );
  const view = renderDepartments(
    [
      { path: "/departments", element: <DepartmentsManager /> },
      {
        path: "/",
        element: (
          <>
            <h1>ホーム</h1>
            <DepartmentAccessDeniedNotice />
          </>
        ),
      },
    ],
    {
      at: "/departments",
      reauthenticatedAt: mode === "conflict" ? new Date().toISOString() : null,
    },
  );
  async function open() {
    await view.user.click(
      await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
    );
    const dialog = await screen.findByRole("dialog", { name: "部署の無効化" });
    await within(dialog).findByText(first.title, { exact: true });
    return within(dialog);
  }
  return {
    ...view,
    open,
    writes,
    reads: () => reads,
    revoke: async () => {
      revoked = true;
      await view.client.refetchQueries({
        queryKey: departmentKeys.reassignTargets(SALES.id, TEST_USER.id),
      });
    },
  };
}

describe("#154 AC-1 S-24 担当部署の付け替え", () => {
  it("対象・現在の部署・有効な候補を出し、一括と個別の選択を再認証して送る", async () => {
    const view = setup("success");
    const dialog = await view.open();
    const chooser = dialog.getByLabelText("一括の付け替え先");
    expect(
      within(chooser).queryByRole("option", { name: SALES.name }),
    ).toBeNull();
    expect(
      within(chooser).queryByRole("option", { name: inactive.name }),
    ).toBeNull();
    expect(
      dialog.getByText(`${SALES.name}、${inactive.name}（無効）`),
    ).toBeTruthy();
    const button = dialog.getByRole("button", { name: "2件を付け替える" });
    expect(button).toHaveProperty("disabled", true);
    const custom = dialog.getByLabelText(`${first.title}の付け替え先`);
    expect(custom).toHaveProperty("value", "");
    await view.user.selectOptions(chooser, HQ.id);
    await view.user.selectOptions(custom, DEV.id);
    await view.user.click(button);
    expect(view.writes).toEqual([]);
    const reauth = within(
      await screen.findByRole("dialog", { name: "再認証" }),
    );
    await view.user.type(
      reauth.getByLabelText("パスワード", { exact: true }),
      TEST_PASSWORD,
    );
    await view.user.click(reauth.getByRole("button", { name: "再認証" }));

    await dialog.findByText("担当部署を付け替えました（案件 1 件・申請 1 件）");
    expect(view.writes).toEqual([
      {
        toDepartmentId: HQ.id,
        targetToken,
        version: 7,
        expectedCaseCount: 1,
        expectedRequestCount: 1,
        overrides: [{ kind: "case", id: first.id, toDepartmentId: DEV.id }],
      },
    ]);
    expect(dialog.queryByText(first.title, { exact: true })).toBeNull();
    expect(dialog.getByRole("button", { name: "無効にする" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("409の後に対象と候補を読み直し、有効な一括の選択を残し、無効な個別の選択を外す", async () => {
    const view = setup("conflict");
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    await view.user.selectOptions(
      dialog.getByLabelText(`${first.title}の付け替え先`),
      DEV.id,
    );
    await view.user.selectOptions(
      dialog.getByLabelText(`${second.title}の付け替え先`),
      DEV.id,
    );
    await view.user.click(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    );
    await dialog.findByText(
      "付け替えの対象が変わりました。一覧を読み込み直してください",
    );
    await waitFor(() => {
      expect(dialog.queryByText(first.title, { exact: true })).toBeNull();
      expect(dialog.getByLabelText("一括の付け替え先")).toHaveProperty(
        "value",
        HQ.id,
      );
      expect(
        dialog.getByLabelText(`${second.title}の付け替え先`),
      ).toHaveProperty("value", "");
    });
    expect(view.reads()).toBeGreaterThan(1);
    expect(view.writes).toHaveLength(1);
  });

  it("次ページ取得で管理の資格を失うと、古い件名・選択を破棄する", async () => {
    const view = setup("forbidden");
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    await view.user.click(dialog.getByRole("button", { name: "さらに表示" }));
    await screen.findByRole("heading", { name: "ホーム" });
    expect(screen.queryByText(first.title, { exact: true })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      view.client
        .getQueryCache()
        .findAll({ queryKey: ["departments", "management", TEST_USER.id] }),
    ).toHaveLength(0);
    expect(view.writes).toEqual([]);
  });

  it("再認証の入力待ちに管理の資格を失うと、操作を取り消して送信しない", async () => {
    const view = setup("forbidden");
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    await view.user.click(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    );
    await screen.findByRole("dialog", { name: "再認証" });
    await act(view.revoke);
    await screen.findByRole("heading", { name: "ホーム" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(first.title, { exact: true })).toBeNull();
    expect(view.writes).toEqual([]);
  });
});
