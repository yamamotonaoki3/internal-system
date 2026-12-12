import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDomStubs, type DomStubs } from "../../test/app-shell-harness";
import { TEST_PASSWORD, TEST_USER } from "../../test/auth-handlers";
import {
  DEV,
  MEMBER_DEV,
  MEMBER_SALES,
  SALES,
  renderDepartments,
  respondDepartments,
  respondReauth,
} from "../../test/department-harness";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { holdResponse, renderLeaveGuard } from "../../test/leave-guard-harness";
import { ReauthProvider } from "../auth/ReauthProvider";
import { DepartmentCreateForm } from "./DepartmentCreateForm";
import { changeDepartmentOwner, renameDepartment } from "./department-api";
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
      <Link to="/departments">部署管理を開く</Link>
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
    read?: (call: number) => Response | Promise<Response>;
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

function managementQueries(client: QueryClient) {
  return client.getQueryCache().findAll({
    predicate: ({ queryKey }) =>
      queryKey[0] === "departments" &&
      ["list", "owner-candidates", "deactivation"].some((part) =>
        queryKey.includes(part),
      ),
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
    const view = setup({ recent: false, read: allowed });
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
    expect(view.readCount()).toBe(1);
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

  it("#154 レビュー重大1・C-240 5: 管理一覧が先に403になったら、条件と送信前の再認証を破棄する", async () => {
    const readStarted = holdResponse();
    const readAnswer = holdResponse();
    const view = setup({
      recent: false,
      read: async (call) => {
        if (call > 1) {
          readStarted.resolve();
          await readAnswer.promise;
        }
        return allowed();
      },
    });
    const dialog = await view.open();
    await waitFor(() =>
      expect(confirm(dialog).hasAttribute("disabled")).toBe(false),
    );
    await view.user.click(confirm(dialog));
    await screen.findByRole("dialog", { name: "再認証" });
    server.use(
      http.get("/api/admin/departments", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    const lateRead = view.client.refetchQueries({
      predicate: ({ queryKey }) => queryKey.includes("deactivation"),
    });
    await readStarted.promise;
    try {
      await act(async () => {
        await view.client.refetchQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === "departments" && queryKey.includes("list"),
        });
      });

      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
      expect(managementQueries(view.client)).toEqual([]);
    } finally {
      await act(async () => {
        readAnswer.resolve();
        await lateRead;
      });
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
    expect(view.writes).toEqual([]);
  });

  it("#154 レビュー重大1・C-240 5: 条件が403になったら一覧の全ページと候補を捨て、セッションの判定を待つ", async () => {
    const view = setup({
      read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
    });
    let listCalls = 0;
    server.use(
      http.get("/api/admin/departments", ({ request }) => {
        listCalls += 1;
        const cursor = new URL(request.url).searchParams.get("cursor");
        return HttpResponse.json({
          items: [SALES],
          nextCursor: cursor === null ? "page-2" : null,
        });
      }),
      http.get("/api/admin/departments/owner-candidates", () =>
        HttpResponse.json({ items: [MEMBER_DEV], nextCursor: null }),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", { name: "次のページ" }),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}のオーナーを変更`,
      }),
    );
    const owners = await screen.findByRole("dialog", {
      name: "オーナーの変更",
    });
    await within(owners).findByRole("option", {
      name: new RegExp(MEMBER_DEV.displayName),
    });
    await view.user.click(
      within(owners).getByRole("button", { name: "キャンセル" }),
    );
    const sessionStarted = holdResponse();
    const sessionAnswer = holdResponse();
    server.use(
      http.get("/api/auth/session", async () => {
        sessionStarted.resolve();
        await sessionAnswer.promise;
        return HttpResponse.json({
          user: TEST_USER,
          permissions: ["perm.workspace.create"],
          mustChangePassword: false,
          reauthenticatedAt: null,
        });
      }),
    );

    try {
      await view.user.click(
        screen.getByRole("button", { name: `${SALES.name}を無効化` }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      expect(managementQueries(view.client)).toEqual([]);
      await sessionStarted.promise;
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      expect(screen.getByRole("status").textContent).toBe(
        "部署を管理する権限を確認しています",
      );
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(
        screen.queryByRole("button", { name: `${SALES.name}を無効化` }),
      ).toBeNull();
      expect(listCalls).toBe(2);
    } finally {
      sessionAnswer.resolve();
    }
    expect(await screen.findByText(SALES.ownerDisplayName)).toBeTruthy();
    expect(listCalls).toBe(3);
  });

  it.each([500, 200])(
    "#154 レビュー重大1・C-240 5: セッションから資格を確認できないときは管理データを表示しない（%s）",
    async (status) => {
      const view = setup({
        read: () => failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      });
      await screen.findByText(SALES.ownerDisplayName);
      server.use(
        http.get("/api/auth/session", () =>
          status === 500
            ? failure(500, "INTERNAL", "セッションを確認できません")
            : HttpResponse.json({
                user: TEST_USER,
                permissions: [],
                mustChangePassword: false,
                reauthenticatedAt: null,
              }),
        ),
      );
      await view.user.click(
        screen.getByRole("button", {
          name: `${SALES.name}を無効化`,
        }),
      );
      await screen.findByRole("heading", { name: "ホーム" });
      await view.user.click(
        screen.getByRole("link", { name: "部署管理を開く" }),
      );
      const retry = await screen.findByRole("button", {
        name: "部署を管理する権限をもう一度確認する",
      });
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(managementQueries(view.client)).toEqual([]);
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            user: TEST_USER,
            permissions: ["perm.workspace.create"],
            mustChangePassword: false,
            reauthenticatedAt: null,
          }),
        ),
      );
      await view.user.click(retry);
      expect(await screen.findByText(SALES.ownerDisplayName)).toBeTruthy();
    },
  );

  it("#154 レビュー重大1・C-240 5: オーナー候補の取得が403になった場合も管理一覧を破棄する", async () => {
    const view = setup();
    server.use(
      http.get("/api/admin/departments/owner-candidates", () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}のオーナーを変更`,
      }),
    );
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
  });

  it("#154 レビュー重大1: 別の利用者になったら前の利用者の管理一覧と候補を出さない", async () => {
    const view = setup();
    server.use(
      http.get("/api/admin/departments/owner-candidates", () =>
        HttpResponse.json({ items: [MEMBER_DEV], nextCursor: null }),
      ),
    );
    async function owners(name: string) {
      await view.user.click(
        await screen.findByRole("button", { name: `${name}のオーナーを変更` }),
      );
      return screen.findByRole("dialog", { name: "オーナーの変更" });
    }
    const previousOwners = await owners(SALES.name);
    const previousOption = { name: new RegExp(MEMBER_DEV.displayName) };
    await within(previousOwners).findByRole("option", previousOption);
    await view.user.click(
      within(previousOwners).getByRole("button", { name: "キャンセル" }),
    );
    const next = {
      user: {
        id: "01JTESTUSER000000000000154",
        displayName: "テスト管理者154",
        loginId: "testuser_154_next_admin",
      },
      permissions: ["perm.workspace.create"],
      mustChangePassword: false,
      reauthenticatedAt: null,
    };
    const list = holdResponse();
    const candidates = holdResponse();
    server.use(
      http.get("/api/auth/session", () => HttpResponse.json(next)),
      http.get("/api/admin/departments", async () => {
        await list.promise;
        return HttpResponse.json({ items: [DEV], nextCursor: null });
      }),
      http.get("/api/admin/departments/owner-candidates", async () => {
        await candidates.promise;
        return HttpResponse.json({ items: [MEMBER_SALES], nextCursor: null });
      }),
    );

    try {
      act(() => {
        view.client.setQueryData(authKeys.session, next);
      });
      expect(screen.queryByText(SALES.ownerDisplayName)).toBeNull();
      expect(
        screen.queryByRole("button", { name: `${SALES.name}を無効化` }),
      ).toBeNull();
    } finally {
      list.resolve();
    }
    expect(await screen.findByText(DEV.ownerDisplayName)).toBeTruthy();
    const currentOwners = await owners(DEV.name);
    try {
      expect(
        within(currentOwners).queryByRole("option", previousOption),
      ).toBeNull();
    } finally {
      candidates.resolve();
    }
    expect(
      await within(currentOwners).findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      }),
    ).toBeTruthy();
  });

  it("#154 レビュー重大1・C-240 5: 部署名の送信が403になった場合も入力と管理一覧を破棄する", async () => {
    const view = setup({ recent: false });
    respondReauth();
    server.use(
      http.patch(base, () =>
        failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
      ),
    );
    await view.user.click(
      await screen.findByRole("button", {
        name: `${SALES.name}の名前を変更`,
      }),
    );
    const name = screen.getByRole("textbox", { name: "部署名" });
    await view.user.clear(name);
    await view.user.type(name, "テスト部署154の新しい名前");
    await view.user.click(screen.getByRole("button", { name: "保存" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(
      within(reauth).getByRole("heading", { name: "部署名の変更の再認証" }),
    ).toBeTruthy();
    await view.user.type(
      within(reauth).getByLabelText("パスワード"),
      TEST_PASSWORD,
    );
    await view.user.click(
      within(reauth).getByRole("button", { name: "再認証" }),
    );
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "部署名" })).toBeNull();
    expect(managementQueries(view.client)).toEqual([]);
  });

  it.each([true, false])(
    "#154 レビュー重大1: オーナーの送信で拒否された場合と再認証中に一覧で拒否された場合に選択を破棄する（%s）",
    async (recent) => {
      const view = setup({ recent });
      const writes: string[] = [];
      server.use(
        http.get("/api/admin/departments/owner-candidates", () =>
          HttpResponse.json({ items: [MEMBER_SALES], nextCursor: null }),
        ),
        http.put(`/api/departments/${SALES.id}/owner`, () => {
          writes.push(SALES.id);
          return failure(403, "FORBIDDEN", "部署を管理する権限がありません");
        }),
      );
      await view.user.click(
        await screen.findByRole("button", {
          name: `${SALES.name}のオーナーを変更`,
        }),
      );
      const owner = await screen.findByRole("dialog", {
        name: "オーナーの変更",
      });
      await within(owner).findByRole("option", {
        name: new RegExp(MEMBER_SALES.displayName),
      });
      await view.user.selectOptions(
        within(owner).getByRole("combobox", { name: "新しいオーナー" }),
        MEMBER_SALES.id,
      );
      await view.user.click(
        within(owner).getByRole("button", { name: "内容を確認" }),
      );
      await view.user.click(
        within(owner).getByRole("button", { name: "変更する" }),
      );
      if (!recent) {
        const reauth = await screen.findByRole("dialog", { name: "再認証" });
        expect(
          within(reauth).getByRole("heading", {
            name: "オーナーの変更の再認証",
          }),
        ).toBeTruthy();
        server.use(
          http.get("/api/admin/departments", () =>
            failure(403, "FORBIDDEN", "部署を管理する権限がありません"),
          ),
        );
        await act(() =>
          view.client.refetchQueries({
            predicate: ({ queryKey }) =>
              queryKey[0] === "departments" && queryKey.includes("list"),
          }),
        );
      }
      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(writes).toEqual(recent ? [SALES.id] : []);
    },
  );

  it("#154 レビュー重大1: 利用者を確かめるまで部署作成でもオーナー候補を取得しない", async () => {
    const fixture = respondDepartments();
    const { client } = renderLeaveGuard(
      <ReauthProvider>
        <DepartmentCreateForm />
      </ReauthProvider>,
    );
    expect(screen.getByRole("combobox", { name: "オーナー" })).toBeTruthy();
    expect(
      client.isFetching({
        predicate: ({ queryKey }) => queryKey.includes("owner-candidates"),
      }),
    ).toBe(0);
    expect(fixture.candidateCalls()).toBe(0);
    act(() => {
      client.setQueryData(authKeys.session, { user: TEST_USER });
    });
    await screen.findByRole("option", {
      name: new RegExp(MEMBER_SALES.displayName),
    });
    expect(fixture.candidateCalls()).toBe(1);
  });

  it("#154 レビュー重大1: 中止された改名とオーナー変更を送信しない", async () => {
    const fixture = respondDepartments();
    const controller = new AbortController();
    controller.abort();
    await expect(
      renameDepartment(
        SALES.id,
        { name: "テスト154", version: 3 },
        controller.signal,
      ),
    ).rejects.toBeDefined();
    await expect(
      changeDepartmentOwner(
        SALES.id,
        { ownerUserId: MEMBER_SALES.id, version: 3 },
        controller.signal,
      ),
    ).rejects.toBeDefined();
    expect(fixture.sent).toEqual([]);
  });
});
