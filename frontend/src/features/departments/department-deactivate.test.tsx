import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStubs, type DomStubs } from "../../test/app-shell-harness";
import { TEST_PASSWORD } from "../../test/auth-handlers";
import {
  DEV,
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

const base = `/api/admin/departments/${SALES.id}`;
const eligible = {
  id: SALES.id,
  name: SALES.name,
  isActive: true,
  version: 7,
  memberCount: 0,
  ownerHandedOver: true,
  caseCount: 0,
  requestCount: 0,
  canDeactivate: true,
};
const allowed = () => HttpResponse.json(eligible);
function Home() {
  return (
    <>
      <h1>ホーム</h1>
      <DepartmentAccessDeniedNotice />
    </>
  );
}
const failure = (status: number, code: string, message: string) =>
  HttpResponse.json({ code, message }, { status });

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

function setup(
  options: {
    recent?: boolean;
    read?: (call: number) => Response;
    write?: (body: unknown) => Response;
  } = {},
) {
  let state = SALES;
  respondDepartments([SALES, { ...DEV, isActive: false }], [], {
    list: (items) =>
      HttpResponse.json({
        items: [state, ...items.slice(1)],
        nextCursor: null,
      }),
  });
  let reads = 0;
  const writes: unknown[] = [];
  server.use(
    http.get(
      `${base}/deactivation`,
      () => options.read?.(++reads) ?? allowed(),
    ),
    http.post(`${base}/deactivate`, async ({ request }) => {
      const body = await request.json();
      writes.push(body);
      if (options.write) return options.write(body);
      state = { ...state, isActive: false, version: 8 };
      return HttpResponse.json({
        id: SALES.id,
        isActive: false,
        version: 8,
        updatedAt: new Date().toISOString(),
      });
    }),
  );
  const view = renderDepartments(
    [
      { path: "/departments", element: <DepartmentsManager /> },
      { path: "/", element: <Home /> },
    ],
    {
      at: "/departments",
      reauthenticatedAt:
        options.recent === false ? null : new Date().toISOString(),
    },
  );
  async function open() {
    await view.user.click(
      await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
    );
    return screen.findByRole("dialog", { name: "部署の無効化" });
  }
  return { ...view, open, writes, readCount: () => reads };
}

const confirm = (dialog: HTMLElement) =>
  within(dialog).getByRole("button", { name: "無効にする" });
const rows = () => screen.getAllByRole("row");

function conditionsQueries(client: QueryClient) {
  return client.getQueryCache().findAll({
    predicate: (query) => query.queryKey.includes("deactivation"),
  });
}

describe("#154 S-24・部署の無効化", () => {
  it("有効な部署だけに無効化の操作があり、開くたびに未達の条件を確認する", async () => {
    const view = setup({
      read: () =>
        HttpResponse.json({
          ...eligible,
          memberCount: 2,
          ownerHandedOver: false,
          caseCount: 1,
          requestCount: 2,
          canDeactivate: false,
        }),
    });
    const dialog = await view.open();
    expect(
      await within(dialog).findByText("所属している社員：2人"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("オーナー：引き継ぎが必要です"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText("付け替えが必要な案件・申請：3件"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    expect(
      screen.queryByRole("button", { name: `${DEV.name}を無効化` }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /削除/ })).toBeNull();
    await view.user.click(
      within(dialog).getByRole("button", { name: "キャンセル" }),
    );
    await view.open();
    await waitFor(() => expect(view.readCount()).toBe(2));
  });

  it("再認証して取得時の版を1回送り、再読み込みなしで有効から無効になる", async () => {
    const reauth = respondReauth();
    const view = setup({ recent: false });
    const invalidation = vi.spyOn(view.client, "invalidateQueries");
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    const identity = await screen.findByRole("dialog", { name: "再認証" });
    expect(view.writes).toEqual([]);
    await view.user.type(
      within(identity).getByLabelText("パスワード"),
      TEST_PASSWORD,
    );
    await view.user.click(
      within(identity).getByRole("button", { name: "再認証" }),
    );
    expect(await screen.findByText("部署を無効にしました")).toBeTruthy();
    expect(within(rows()[1]!).getByText("無効", { exact: false })).toBeTruthy();
    expect(view.writes).toEqual([{ version: 7 }]);
    expect(reauth.calls()).toBe(1);
    for (const queryKey of [
      ["departments"],
      ["channels"],
      ["channel-folders"],
      ["cases"],
      ["case-requests"],
      ["case-request-choices", "departments"],
    ]) {
      expect(invalidation).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey }),
      );
    }
    expect(screen.queryByRole("dialog", { name: "部署の無効化" })).toBeNull();
  });

  it("C-240 4 の競合時は無効にせず、条件を取り直してサーバーの説明を表示する", async () => {
    const message = "他の人が先に更新しました。読み込み直してください";
    const view = setup({
      read: (call) =>
        call === 1
          ? allowed()
          : HttpResponse.json({
              ...eligible,
              version: 8,
              memberCount: 1,
              canDeactivate: false,
            }),
      write: () => failure(409, "CONFLICT", message),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      message,
    );
    expect(
      await within(dialog).findByText("所属している社員：1人"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    expect(view.writes).toEqual([{ version: 7 }]);
  });

  it("C-240 2・7 の読み込みに失敗したときは手動で再試行し、404 で一覧へ戻る", async () => {
    const view = setup({
      read: (call) =>
        call === 1
          ? failure(500, "INTERNAL", "取得できません")
          : failure(404, "NOT_FOUND", "部署が見つかりません"),
    });
    const dialog = await view.open();
    expect(
      await within(dialog).findByText("無効化の条件を読み込めませんでした"),
    ).toBeTruthy();
    expect(confirm(dialog).hasAttribute("disabled")).toBe(true);
    await view.user.click(
      within(dialog).getByRole("button", { name: "もう一度読み込む" }),
    );
    expect(
      await screen.findByText(
        "対象の部署が見つからないか、無効になりました。一覧を確かめてください",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "部署の無効化" })).toBeNull();
  });

  it("C-240 3 の送信失敗を知らせ、自動で再送しない", async () => {
    const view = setup({ write: () => HttpResponse.error() });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect(
      await within(dialog).findByText(
        "送れませんでした。もう一度お試しください",
      ),
    ).toBeTruthy();
    expect(view.writes).toEqual([{ version: 7 }]);
  });

  it("C-240 6 の再認証を取り消したら、ダイアログを保って送らない", async () => {
    const view = setup({ recent: false });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    const identity = await screen.findByRole("dialog", { name: "再認証" });
    await view.user.click(
      within(identity).getByRole("button", { name: "キャンセル" }),
    );
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    expect(view.writes).toEqual([]);
  });

  it("C-240 5 の取得で資格を失ったら、取得済みの条件と送信前の再認証を破棄する", async () => {
    const view = setup({
      recent: false,
      read: (call) =>
        call === 1
          ? allowed()
          : failure(403, "FORBIDDEN", "この操作を行う権限がありません"),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    await screen.findByRole("dialog", { name: "再認証" });
    await act(async () => {
      await view.client.refetchQueries({
        predicate: (query) => query.queryKey.includes("deactivation"),
      });
    });
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(
      screen.getByText(
        "部署を管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("所属している社員：0人")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(conditionsQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([]);
  });

  it("C-240 5 の送信で資格を失ったら、条件を消してホームに移る", async () => {
    const view = setup({
      write: () => failure(403, "FORBIDDEN", "この操作を行う権限がありません"),
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(
      screen.getByText(
        "部署を管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("所属している社員：0人")).toBeNull();
    expect(conditionsQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([{ version: 7 }]);
  });
});
