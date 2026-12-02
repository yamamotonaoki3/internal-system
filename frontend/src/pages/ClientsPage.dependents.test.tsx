import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { authKeys, type SessionInfo } from "../features/auth";
import {
  caseRequestChoiceKeys,
  caseRequestKeys,
} from "../features/case-requests";
import { caseKeys } from "../features/cases";
import { searchKeys } from "../features/search";
import {
  ClientChoicesProbe,
  clientKeys,
} from "../test/client-dependents-harness";
import { server } from "../test/server";
import { ClientsPage } from "./ClientsPage";

type Client = {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: number;
};

const client: Client = {
  id: "client_409",
  code: "TST",
  name: "テスト商事 [UNIT_TEST]",
  active: true,
  version: 1,
};
const session: SessionInfo = {
  user: {
    id: "testuser_409",
    loginId: "testuser_409",
    displayName: "testuser_409",
  },
  permissions: ["perm.client.manage"],
  mustChangePassword: false,
  reauthenticatedAt: null,
};
const controlKey = ["channels", "409-control"] as const;
const queryClients: QueryClient[] = [];

function dependentKeys() {
  return [
    caseRequestChoiceKeys.clients,
    caseRequestKeys.mine("testuser_409"),
    caseRequestKeys.review("testuser_409", "pending"),
    caseKeys.list("testuser_409", "joined", "active"),
    caseKeys.summary("testuser_409", "case_409"),
    caseKeys.detail("testuser_409", "case_409"),
    searchKeys.cases("testuser_409", "見積", 1),
  ];
}

function renderPage({ signedIn = true, showClientChoices = false } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClients.push(queryClient);
  if (signedIn) queryClient.setQueryData(authKeys.session, session);
  for (const key of dependentKeys()) {
    queryClient.setQueryData(key, { marker: "[UNIT_TEST]変更前のキャッシュ" });
  }
  queryClient.setQueryData(caseRequestChoiceKeys.clients, [
    { id: client.id, name: client.name },
  ]);
  // 管理一覧は成功後に取り直しを終えるので、非表示の取引先キャッシュでも印を確かめる。
  queryClient.setQueryData(clientKeys.candidates, {
    items: [{ id: client.id, code: client.code, name: client.name }],
    nextCursor: null,
  });
  queryClient.setQueryData(controlKey, "[UNIT_TEST]変更の対象外");
  render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ClientsPage />
        {showClientChoices && <ClientChoicesProbe />}
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return { queryClient };
}

afterEach(() => {
  cleanup();
  for (const queryClient of queryClients) queryClient.clear();
  queryClients.length = 0;
});

function respondClients() {
  let current = { ...client };
  let items: Client[] = [current];
  const candidateNames: string[] = [];
  server.use(
    http.get("/api/admin/clients", () =>
      HttpResponse.json({
        items: items.map((item) => ({ ...item, codeLock: null })),
        nextCursor: null,
      }),
    ),
    http.post("/api/admin/clients", async ({ request }) => {
      expect(await request.json()).toEqual({
        code: "NEW",
        name: "新規テスト商事 [UNIT_TEST]",
      });
      const created: Client = {
        id: "client_409_new",
        code: "NEW",
        name: "新規テスト商事 [UNIT_TEST]",
        active: true,
        version: 1,
      };
      items = [created, ...items];
      return HttpResponse.json(created, { status: 201 });
    }),
    http.patch("/api/admin/clients/client_409", async ({ request }) => {
      expect(await request.json()).toEqual({
        name: "変更後テスト商事 [UNIT_TEST]",
        version: 1,
      });
      current = {
        ...current,
        name: "変更後テスト商事 [UNIT_TEST]",
        version: 2,
      };
      items = [current];
      return HttpResponse.json(current);
    }),
    http.patch("/api/admin/clients/client_409/status", async ({ request }) => {
      expect(await request.json()).toEqual({ active: false, version: 1 });
      current = { ...current, active: false, version: 2 };
      items = [current];
      return HttpResponse.json(current);
    }),
    http.get("/api/clients/candidates", () => {
      candidateNames.push(current.name);
      return HttpResponse.json({
        items: current.active
          ? [{ id: current.id, code: current.code, name: current.name }]
          : [],
        nextCursor: null,
      });
    }),
  );
  return { candidateNames };
}

function expectInvalidated(queryClient: QueryClient, invalidated: boolean) {
  for (const key of dependentKeys()) {
    expect(
      queryClient.getQueryState(key)?.isInvalidated,
      JSON.stringify(key),
    ).toBe(invalidated);
  }
  expect(queryClient.getQueryState(controlKey)?.isInvalidated).toBe(false);
}

async function changeName() {
  const row = await screen.findByRole("row", { name: /TST/ });
  fireEvent.click(
    within(row).getByRole("button", {
      name: "テスト商事 [UNIT_TEST]の名前を変更",
    }),
  );
  const editor = screen.getByRole("region", { name: "取引先名の変更" });
  fireEvent.change(within(editor).getByRole("textbox", { name: "取引先名" }), {
    target: { value: "変更後テスト商事 [UNIT_TEST]" },
  });
  fireEvent.click(within(editor).getByRole("button", { name: "保存" }));
}

async function expectDeactivated() {
  await waitFor(() => {
    const row = screen.getByRole("row", { name: /TST/ });
    expect(within(row).getByText("無効")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "取引先を登録" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });
}

describe("#409 AC-1 取引先の変更による関連キャッシュの取り直し", () => {
  it("#409 AC-1: 取引先を登録したら、申請の候補・申請・案件・検索の案件の区画のキャッシュに、取り直しの印が付く", async () => {
    respondClients();
    const { queryClient } = renderPage();
    await screen.findByRole("row", { name: /TST/ });
    expectInvalidated(queryClient, false);
    fireEvent.click(screen.getByRole("button", { name: "取引先を登録" }));
    const editor = screen.getByRole("region", { name: "取引先の登録" });
    fireEvent.change(
      within(editor).getByRole("textbox", { name: "取引先コード" }),
      {
        target: { value: "NEW" },
      },
    );
    fireEvent.change(
      within(editor).getByRole("textbox", { name: "取引先名" }),
      {
        target: { value: "新規テスト商事 [UNIT_TEST]" },
      },
    );
    fireEvent.click(within(editor).getByRole("button", { name: "登録" }));
    expect(await screen.findByText("新規テスト商事 [UNIT_TEST]")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "取引先の登録" })).toBeNull(),
    );
    expectInvalidated(queryClient, true);
    expect(
      queryClient.getQueryState(clientKeys.candidates)?.isInvalidated,
    ).toBe(true);
  });

  it("#409 AC-1: 取引先の名前を変えたら、申請の候補・申請・案件・検索の案件の区画のキャッシュに、取り直しの印が付く", async () => {
    respondClients();
    const { queryClient } = renderPage();
    expectInvalidated(queryClient, false);
    await changeName();
    const row = await screen.findByRole("row", { name: /TST/ });
    expect(
      await within(row).findByText("変更後テスト商事 [UNIT_TEST]"),
    ).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "取引先名の変更" }),
      ).toBeNull(),
    );
    expectInvalidated(queryClient, true);
    expect(
      queryClient.getQueryState(clientKeys.candidates)?.isInvalidated,
    ).toBe(true);
  });

  it("#409 AC-1: 取引先を無効にしたら、申請の候補・申請・案件・検索の案件の区画のキャッシュに、取り直しの印が付く", async () => {
    respondClients();
    const { queryClient } = renderPage();
    const row = await screen.findByRole("row", { name: /TST/ });
    expectInvalidated(queryClient, false);
    fireEvent.click(
      within(row).getByRole("button", {
        name: "テスト商事 [UNIT_TEST]を無効にする",
      }),
    );
    await expectDeactivated();
    expectInvalidated(queryClient, true);
    expect(
      queryClient.getQueryState(clientKeys.candidates)?.isInvalidated,
    ).toBe(true);
  });

  it.each([
    {
      status: 409,
      code: "CONFLICT",
      message: "[UNIT_TEST]ほかの操作で更新されました",
      fields: undefined,
      displayed: "[UNIT_TEST]ほかの操作で更新されました",
    },
    {
      status: 422,
      code: "VALIDATION_ERROR",
      message: "[UNIT_TEST]取引先名を確認してください",
      fields: ["name"],
      displayed: "取引先名を1〜50文字で入力してください",
    },
    {
      status: 500,
      code: "INTERNAL",
      message: "[UNIT_TEST]更新に失敗しました",
      fields: undefined,
      displayed: "保存できませんでした。時間をおいて、もう一度お試しください。",
    },
  ])(
    "#409 AC-1: 名前の変更が $status で失敗したら、申請・案件・検索のキャッシュに取り直しの印を付けない",
    async ({ status, code, message, fields, displayed }) => {
      respondClients();
      server.use(
        http.patch("/api/admin/clients/client_409", () =>
          HttpResponse.json({ code, message, fields }, { status }),
        ),
      );
      const { queryClient } = renderPage();
      expectInvalidated(queryClient, false);
      await changeName();
      expect(await screen.findByText(displayed)).toBeTruthy();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "保存" }).hasAttribute("disabled"),
        ).toBe(false),
      );
      const row = screen.getByRole("row", { name: /TST/ });
      expect(within(row).getByText("テスト商事 [UNIT_TEST]")).toBeTruthy();
      expect(
        within(row).queryByText("変更後テスト商事 [UNIT_TEST]"),
      ).toBeNull();
      expectInvalidated(queryClient, false);
    },
  );

  it("#409 AC-1: ログインの情報がキャッシュに無いときも、申請と案件のキャッシュは取り直し、失敗の表示を出さない", async () => {
    respondClients();
    const { queryClient } = renderPage({ signedIn: false });
    const row = await screen.findByRole("row", { name: /TST/ });
    expect(queryClient.getQueryState(authKeys.session)).toBeUndefined();
    expectInvalidated(queryClient, false);
    fireEvent.click(
      within(row).getByRole("button", {
        name: "テスト商事 [UNIT_TEST]を無効にする",
      }),
    );
    await expectDeactivated();
    expect(
      queryClient.getQueryState(caseRequestChoiceKeys.clients)?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(
        caseKeys.list("testuser_409", "joined", "active"),
      )?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(searchKeys.cases("testuser_409", "見積", 1))
        ?.isInvalidated,
    ).toBe(false);
    expect(screen.queryByText(/無効にできませんでした/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#409 AC-1: 開いている申請の候補は、再読み込みなしで新しい名前に変わる", async () => {
    const world = respondClients();
    const { queryClient } = renderPage({ showClientChoices: true });
    const choices = within(
      screen.getByRole("region", { name: "申請の取引先候補（テスト用）" }),
    );
    expect(await choices.findByText("テスト商事 [UNIT_TEST]")).toBeTruthy();
    // 最初の取得が終わった後で改名する。初回の遅い応答だけで新しい名前が出る偽の成功を防ぐ。
    await waitFor(() => {
      expect(world.candidateNames).toEqual(["テスト商事 [UNIT_TEST]"]);
      expect(
        queryClient.getQueryState(caseRequestChoiceKeys.clients)?.fetchStatus,
      ).toBe("idle");
    });
    await changeName();
    expect(
      await choices.findByText("変更後テスト商事 [UNIT_TEST]"),
    ).toBeTruthy();
    expect(choices.queryByText("テスト商事 [UNIT_TEST]")).toBeNull();
  });
});

it("#410 AC-1: F-6 コード変更に成功したら取引先候補・申請・審査・案件・検索のキーを取り直す", async () => {
  let current = { ...client, name: "[UNIT_TEST_410]関連一覧" };
  const sent: unknown[] = [];
  server.use(
    http.get("/api/admin/clients", () =>
      HttpResponse.json({
        items: [{ ...current, codeLock: null }],
        nextCursor: null,
      }),
    ),
    http.patch("/api/admin/clients/client_409/code", async ({ request }) => {
      sent.push(await request.json());
      current = { ...current, code: "QWB", version: 2 };
      return HttpResponse.json(current);
    }),
  );
  const { queryClient } = renderPage();
  expectInvalidated(queryClient, false);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "[UNIT_TEST_410]関連一覧のコードを変更",
    }),
  );
  fireEvent.change(screen.getByRole("textbox", { name: "取引先コード" }), {
    target: { value: "QWB" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("row", { name: /QWB/ })).toBeTruthy();
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "取引先コードの変更" }),
    ).toBeNull(),
  );
  expect(sent).toEqual([{ code: "QWB", version: 1 }]);
  expectInvalidated(queryClient, true);
  expect(queryClient.getQueryState(clientKeys.candidates)?.isInvalidated).toBe(
    true,
  );
});
