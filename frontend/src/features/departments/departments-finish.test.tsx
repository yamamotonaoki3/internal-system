import { act, screen, waitFor, within } from "@testing-library/react";
import { HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installDomStubs,
  pressEscapeOn,
  type DomStubs,
} from "../../test/app-shell-harness";
import {
  ALL_CANDIDATES,
  DEV,
  HQ,
  MEMBER_DEV,
  MEMBER_SALES,
  OWNER_SALES,
  SALES,
  failWrite,
  renderDepartmentPages,
  respondDepartments,
} from "../../test/department-harness";
import {
  holdResponse,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { ReauthProvider } from "../auth/ReauthProvider";
import { DepartmentCreateForm } from "./DepartmentCreateForm";
import { departmentKeys } from "./query-keys";

const row = (name: string) =>
  screen.findByRole("row", {
    name: new RegExp(name.replace(/[[\]]/g, "\\$&")),
  });
const optionIds = (select: HTMLElement) =>
  within(select)
    .getAllByRole("option")
    .map((option) => (option as HTMLOptionElement).value)
    .filter(Boolean);
const pageOf = (items: unknown[]) =>
  HttpResponse.json({ items, nextCursor: null });
const loadError = () =>
  HttpResponse.json(
    { code: "INTERNAL", message: "取得に失敗しました" },
    { status: 500 },
  );

let stubs: DomStubs;
beforeEach(() => {
  stubs = installDomStubs();
});
afterEach(() => {
  stubs.restore();
});

function renderAt(
  at = "/departments",
  reauthenticatedAt: string | null = new Date().toISOString(),
) {
  return renderDepartmentPages({ at, reauthenticatedAt });
}

async function openOwner(department = DEV, reauthenticatedAt?: string | null) {
  const rendered = renderAt("/departments", reauthenticatedAt);
  await rendered.user.click(
    within(await row(department.name)).getByRole("button", {
      name: `${department.name}のオーナーを変更`,
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "オーナーの変更" });
  await within(dialog).findByRole("option", {
    name: "テスト営業メンバー（testuser_dept_member_sales）",
  });
  const view = within(dialog);
  return {
    ...rendered,
    dialog,
    view,
    owner: () => view.getByRole("combobox", { name: "新しいオーナー" }),
    successor: () => view.getByRole("combobox", { name: "元部署の後任" }),
    click: async (name: string) =>
      rendered.user.click(view.getByRole("button", { name })),
  };
}

async function selectOwnerWithSuccessor(
  form: Awaited<ReturnType<typeof openOwner>>,
) {
  await form.user.selectOptions(form.owner(), OWNER_SALES.id);
  await form.user.selectOptions(form.successor(), MEMBER_SALES.id);
}

describe("#462 オーナーの検索と確認", () => {
  it("#462 AC-1: 社員IDと表示名で絞り、検索欄のEnterでは送らない", async () => {
    const { sent, candidateCalls } = respondDepartments();
    const form = await openOwner();
    const search = form.view.getByRole("searchbox", {
      name: "新しいオーナーを探す（社員ID・表示名）",
    });
    await form.user.type(search, "MEMBER_DEV{Enter}");
    expect(optionIds(form.owner())).toEqual([MEMBER_DEV.id]);
    expect(form.view.queryByRole("heading", { name: "内容の確認" })).toBeNull();
    expect(sent).toHaveLength(0);
    await form.user.clear(search);
    await form.user.type(search, "営業オーナー");
    expect(optionIds(form.owner())).toEqual([OWNER_SALES.id]);
    await form.user.clear(search);
    await form.user.type(search, "該当者なし");
    expect(optionIds(form.owner())).toEqual([]);
    expect(form.view.getByRole("status").textContent).toContain(
      "該当する社員がいません",
    );
    expect(candidateCalls()).toBe(1);
    await form.user.clear(search);
    await form.user.type(search, "MEMBER_DEV");
    await form.user.selectOptions(form.owner(), MEMBER_DEV.id);
    await form.click("内容を確認");
    await form.click("変更する");
    expect((await screen.findByText("任命しました")).getAttribute("role")).toBe(
      "status",
    );
    expect(sent).toHaveLength(1);
  });

  it("#462 AC-1: 元部署の後任を絞るときも、適格な社員だけを出す", async () => {
    respondDepartments();
    const form = await openOwner();
    await form.user.selectOptions(form.owner(), OWNER_SALES.id);
    const search = form.view.getByRole("searchbox", {
      name: "元部署の後任を探す（社員ID・表示名）",
    });
    await form.user.type(search, "member");
    expect(optionIds(form.successor())).toEqual([MEMBER_SALES.id]);
    await form.user.clear(search);
    await form.user.type(search, "開発");
    expect(optionIds(form.successor())).toEqual([]);
    expect(form.view.getByRole("status").textContent).toContain(
      "該当する社員がいません",
    );
  });

  it("#462 AC-1: 作成でも社員IDで絞れ、Enterで送らず、作成の本文に照合値を含めない", async () => {
    const { sent } = respondDepartments();
    const { user } = renderAt("/departments/new");
    await screen.findByRole("option", {
      name: "テスト開発メンバー（testuser_dept_member_dev）",
    });
    await user.type(
      screen.getByRole("textbox", { name: "部署名" }),
      "[[UNIT_TEST]作成",
    );
    await user.type(
      screen.getByRole("searchbox", {
        name: "オーナーを探す（社員ID・表示名）",
      }),
      "member_dev{Enter}",
    );
    expect(sent).toHaveLength(0);
    const select = screen.getByRole("combobox", { name: "オーナー" });
    expect(optionIds(select)).toEqual([MEMBER_DEV.id]);
    await user.selectOptions(select, MEMBER_DEV.id);
    await user.click(screen.getByRole("button", { name: "作成" }));
    expect(
      (await screen.findByText("部署を作成しました")).getAttribute("role"),
    ).toBe("status");
    expect(sent.map((entry) => entry.body)).toEqual([
      { name: "[UNIT_TEST]作成", description: "", ownerUserId: MEMBER_DEV.id },
    ]);
    await user.click(
      within(await row(SALES.name)).getByRole("button", {
        name: "[UNIT_TEST]営業の名前を変更",
      }),
    );
    expect(screen.queryByText("部署を作成しました")).toBeNull();
  });

  it("#462 AC-1: 検索語だけを入れて画面を離れても確認しない", async () => {
    const { sent } = respondDepartments();
    const { user } = renderLeaveGuard(
      <ReauthProvider>
        <DepartmentCreateForm />
      </ReauthProvider>,
    );
    await screen.findByRole("option", {
      name: "テスト開発メンバー（testuser_dept_member_dev）",
    });
    await user.type(screen.getByRole("searchbox"), "member");
    await user.click(leaveLink());
    expect(
      await screen.findByRole("heading", { name: "別の画面です" }),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("#462 AC-2: 確認だけでは送らず、見出しにフォーカスし、選択を保って戻れる", async () => {
    const { sent } = respondDepartments();
    const form = await openOwner();
    expect(form.dialog.textContent).toContain(
      "対象：[UNIT_TEST]開発（現在のオーナー：テスト管理者 さん）",
    );
    await selectOwnerWithSuccessor(form);
    await form.click("内容を確認");
    expect(document.activeElement).toBe(
      form.view.getByRole("heading", { name: "内容の確認" }),
    );
    expect(form.dialog.textContent).toContain("testuser_dept_owner_sales");
    expect(form.dialog.textContent).toContain("テスト営業メンバー");
    expect(form.dialog.textContent).toContain("この操作は監査ログに残ります");
    expect(sent).toHaveLength(0);
    await form.click("戻る");
    expect(form.owner()).toHaveProperty("value", OWNER_SALES.id);
    expect(form.successor()).toHaveProperty("value", MEMBER_SALES.id);
    await form.click("内容を確認");
    await form.click("キャンセル");
    expect(form.dialog.isConnected).not.toBe(true);
    expect(sent).toHaveLength(0);
  });

  it("#462 AC-2: 再認証待ちにも確認の操作とEscapeを無効にし、中止した場合は送らない", async () => {
    const { sent } = respondDepartments();
    const form = await openOwner(DEV, null);
    await form.user.selectOptions(form.owner(), MEMBER_DEV.id);
    await form.click("内容を確認");
    await form.click("変更する");
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    for (const name of ["変更中", "戻る", "キャンセル"]) {
      expect(
        (form.view.getByRole("button", { name }) as HTMLButtonElement).disabled,
      ).toBe(true);
    }
    pressEscapeOn(form.dialog as HTMLDialogElement);
    expect(form.dialog.isConnected).toBe(true);
    await form.user.click(
      within(reauth).getByRole("button", { name: "キャンセル" }),
    );
    expect(await form.view.findByRole("alert")).toBeTruthy();
    expect(sent).toHaveLength(0);
  });
});

describe("#462 AC-2（D-4）: 確認中の更新と再確認", () => {
  const initial = [HQ, SALES, DEV];
  const reviewed = { ...DEV, name: "[UNIT_TEST]開発更新", version: 2 };
  const reassigned = {
    ...OWNER_SALES,
    displayName: "テスト異動済み",
    ownedDepartmentId: null,
    departmentId: DEV.id,
  };
  const changed = [HQ, SALES, reviewed];
  const updatedCandidates = ALL_CANDIDATES.map((candidate) =>
    candidate.id === reassigned.id ? reassigned : candidate,
  );
  const goneMessage =
    "対象の部署が見つからないか、無効になりました。一覧を確かめてください";

  it("#462 AC-2（D-4）: 一覧と候補が確認後に更新されても、確認した表示・版・照合値・後任で送る", async () => {
    let refetch = false;
    const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
      list: (items) => pageOf(refetch ? changed : items),
      candidates: (items) => pageOf(refetch ? updatedCandidates : items),
    });
    const form = await openOwner();
    await selectOwnerWithSuccessor(form);
    await form.click("内容を確認");
    refetch = true;
    await act(() =>
      form.client.refetchQueries({ queryKey: departmentKeys.all }),
    );
    await row(reviewed.name);
    expect(form.dialog.textContent).toContain(
      "テスト営業オーナー さんがオーナーを務めていた部署",
    );
    expect(form.dialog.textContent).not.toContain("テスト異動済み");
    await form.click("変更する");
    await waitFor(() => expect(form.dialog.isConnected).not.toBe(true));
    expect(sent.map((entry) => entry.body)).toEqual([
      {
        version: 1,
        ownerUserId: OWNER_SALES.id,
        previousDepartmentSuccessorUserId: MEMBER_SALES.id,
        expectedOwnerDepartmentId: SALES.id,
        expectedOwnerIsGlobalAdmin: false,
      },
    ]);
  });

  it("#462 AC-2（D-4）: 成功に伴う一覧更新で現オーナーが替わっても、取得の完了まで確認文を保つ", async () => {
    const gate = holdResponse();
    respondDepartments(initial, ALL_CANDIDATES, {
      async candidates(items, call) {
        if (call === 2) await gate.promise;
        return pageOf(items);
      },
    });
    const form = await openOwner();
    await form.user.selectOptions(form.owner(), MEMBER_DEV.id);
    await form.click("内容を確認");
    try {
      await form.click("変更する");
      await waitFor(async () =>
        expect((await row(DEV.name)).textContent).toContain(
          "テスト開発メンバー",
        ),
      );
      expect(form.dialog.textContent).toContain(
        "前のオーナー（テスト管理者 さん）",
      );
    } finally {
      gate.resolve();
    }
    await waitFor(() => expect(form.dialog.isConnected).not.toBe(true));
  });

  it("#462 AC-2（D-4）: 409の後は両方の結果を待ち、取得した版と照合値で後任なしの本文を送る", async () => {
    const gate = holdResponse();
    let waiting = false;
    const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
      conflictAt: 1,
      list: (items, call) => pageOf(call === 2 ? changed : items),
      async candidates(items, call) {
        if (call === 2) {
          waiting = true;
          await gate.promise;
          return pageOf(updatedCandidates);
        }
        return pageOf(items);
      },
    });
    const form = await openOwner();
    await selectOwnerWithSuccessor(form);
    await form.click("内容を確認");
    try {
      await form.click("変更する");
      await row(reviewed.name);
      expect(waiting).toBe(true);
      expect(
        form.view
          .queryByRole("button", { name: "変更する" })
          ?.matches(":enabled") ?? false,
      ).toBe(false);
      expect(form.dialog.textContent).not.toContain("テスト異動済み");
      pressEscapeOn(form.dialog as HTMLDialogElement);
      expect(form.dialog.isConnected).toBe(true);
      expect(sent).toHaveLength(1);
    } finally {
      gate.resolve();
    }
    expect(await form.view.findByText(/内容が変わりました/)).toBeTruthy();
    expect(form.dialog.textContent).toContain("テスト異動済み");
    expect(form.dialog.textContent).not.toContain("後任のオーナー");
    await form.click("変更する");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({
      ownerUserId: OWNER_SALES.id,
      version: 2,
      expectedOwnerDepartmentId: DEV.id,
      expectedOwnerIsGlobalAdmin: false,
    });
  });

  it.each(["一覧", "候補"])(
    "#462 AC-2（D-4）: 409の後に%sが失敗したら再取得かキャンセルだけ",
    async (failed) => {
      const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
        conflictAt: 1,
        list: (items, call) =>
          failed === "一覧" && call === 2 ? loadError() : pageOf(items),
        candidates: (items, call) =>
          failed === "候補" && call === 2 ? loadError() : pageOf(items),
      });
      const form = await openOwner();
      await form.user.selectOptions(form.owner(), MEMBER_DEV.id);
      await form.click("内容を確認");
      await form.click("変更する");
      expect(
        await form.view.findByText("最新の内容を読み込めませんでした"),
      ).toBeTruthy();
      expect(
        form.view
          .getAllByRole("button")
          .map((button) => button.textContent)
          .sort(),
      ).toEqual(["もう一度読み込む", "キャンセル"]);
      expect(sent).toHaveLength(1);
      await form.click("もう一度読み込む");
      expect(document.activeElement).toBe(
        await form.view.findByRole("heading", { name: "内容の確認" }),
      );
      expect(sent).toHaveLength(1);
    },
  );

  it("#462 AC-2（D-4）: 409の後に対象が消えても、候補の取得まで待って閉じる", async () => {
    const gate = holdResponse();
    const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
      conflictAt: 1,
      list: (items, call) => pageOf(call === 2 ? [HQ, SALES] : items),
      async candidates(items, call) {
        if (call === 2) await gate.promise;
        return pageOf(items);
      },
    });
    const form = await openOwner();
    await form.user.selectOptions(form.owner(), MEMBER_DEV.id);
    await form.click("内容を確認");
    try {
      await form.click("変更する");
      await waitFor(() =>
        expect(
          screen.queryByRole("button", {
            name: "[UNIT_TEST]開発のオーナーを変更",
          }),
        ).toBeNull(),
      );
      expect(form.dialog.isConnected).toBe(true);
      expect(
        form.view
          .queryByRole("button", { name: "変更する" })
          ?.matches(":enabled") ?? false,
      ).toBe(false);
    } finally {
      gate.resolve();
    }
    expect((await screen.findByText(goneMessage)).getAttribute("role")).toBe(
      "status",
    );
    expect(form.dialog.isConnected).not.toBe(true);
    expect(sent).toHaveLength(1);
  });

  it("#462 AC-2（D-4）: 選ぶ段階で一覧から対象が消えた場合も、確認の操作で案内を出して閉じる", async () => {
    const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
      list: (items, call) => pageOf(call === 2 ? [HQ, SALES] : items),
    });
    const form = await openOwner();
    await act(() =>
      form.client.refetchQueries({ queryKey: departmentKeys.list() }),
    );
    await form.click("内容を確認");
    expect((await screen.findByText(goneMessage)).getAttribute("role")).toBe(
      "status",
    );
    expect(form.dialog.isConnected).not.toBe(true);
    expect(sent).toHaveLength(0);
  });

  it.each([
    [
      OWNER_SALES.id,
      "選んだ社員は選べなくなりました。選び直してください",
      "新しいオーナー",
    ],
    [MEMBER_SALES.id, "元部署の後任を選び直してください", "元部署の後任"],
  ])(
    "#462 AC-2（D-4）: 409の後で候補が外れたら選び直しを案内する",
    async (id, message, label) => {
      const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
        conflictAt: 1,
        candidates: (items, call) =>
          pageOf(
            call === 2
              ? items.filter((candidate) => candidate.id !== id)
              : items,
          ),
      });
      const form = await openOwner();
      await selectOwnerWithSuccessor(form);
      await form.click("内容を確認");
      await form.click("変更する");
      expect(await form.view.findByText(message)).toBeTruthy();
      const select = form.view.getByRole("combobox", { name: label });
      expect(document.activeElement).toBe(select);
      expect(select).toHaveProperty("value", "");
      expect(form.view.queryByRole("button", { name: "変更する" })).toBeNull();
      expect(sent).toHaveLength(1);
    },
  );

  it.each(["送る", "戻る"])(
    "#462 AC-2（D-4）: 初回の確認で後任が不要なら古い選択を外し、確認から%s",
    async (operation) => {
      const { sent } = respondDepartments(initial, ALL_CANDIDATES, {
        candidates: (items, call) =>
          pageOf(call === 2 ? updatedCandidates : items),
      });
      const form = await openOwner();
      await selectOwnerWithSuccessor(form);
      const refetch = () =>
        act(() =>
          form.client.refetchQueries({
            queryKey: departmentKeys.ownerCandidates,
          }),
        );
      await refetch();
      await form.view.findByRole("option", {
        name: "テスト異動済み（testuser_dept_owner_sales）",
      });
      expect(
        form.view.queryByRole("combobox", { name: "元部署の後任" }),
      ).toBeNull();
      await form.click("内容を確認");
      expect(form.dialog.textContent).not.toContain("後任のオーナー");
      if (operation === "送る") {
        await form.click("変更する");
        await waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]?.body).not.toHaveProperty(
          "previousDepartmentSuccessorUserId",
        );
        return;
      }
      await form.click("戻る");
      await refetch();
      const successor = await form.view.findByRole("combobox", {
        name: "元部署の後任",
      });
      expect(successor).toHaveProperty("value", "");
      await form.click("内容を確認");
      expect(form.view.getByText("元部署の後任を選んでください")).toBeTruthy();
      expect(sent).toHaveLength(0);
    },
  );
});

describe("#462 部署一覧の操作", () => {
  it("#462 AC-3・AC-4・AC-6: 見出し・部署名つきの操作・専用チャンネルへのリンクを出す", async () => {
    respondDepartments([SALES, { ...DEV, isActive: false }]);
    const { user } = renderAt();
    const salesRow = await row(SALES.name);
    expect(
      screen.getByRole("columnheader", { name: "専用チャンネル" }).isConnected,
    ).toBe(true);
    expect(
      within(salesRow).getByRole("button", {
        name: "[UNIT_TEST]営業の名前を変更",
      }),
    ).toBeTruthy();
    expect(
      within(salesRow).getByRole("button", {
        name: "[UNIT_TEST]営業のオーナーを変更",
      }),
    ).toBeTruthy();
    const devRow = await row(DEV.name);
    expect(within(devRow).getByText("なし")).toBeTruthy();
    expect(within(devRow).queryByRole("button")).toBeNull();
    const link = within(salesRow).getByRole("link", {
      name: "[UNIT_TEST]営業の専用チャンネルを開く",
    });
    expect(link.getAttribute("href")).toBe(
      "/channels/01JTESTDEPTROOMSAL00000001",
    );
    await user.click(link);
    expect(
      screen.getByRole("heading", { name: "専用チャンネルの詳細" }),
    ).toBeTruthy();
  });

  it("#462 AC-5: 一覧の取得に失敗したら、再試行で一覧を表示する", async () => {
    const { listCalls } = respondDepartments([SALES], ALL_CANDIDATES, {
      list: (items, call) => (call === 1 ? loadError() : pageOf(items)),
    });
    const { user } = renderAt();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    await user.click(screen.getByRole("button", { name: "再試行" }));
    expect(await row(SALES.name)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(listCalls()).toBe(2);
  });

  it("#462 AC-5: 改名成功の案内は次の操作で消え、失敗時は出ない", async () => {
    respondDepartments();
    const { user } = renderAt();
    await user.click(
      within(await row(SALES.name)).getByRole("button", {
        name: "[UNIT_TEST]営業の名前を変更",
      }),
    );
    const name = screen.getByRole("textbox", { name: "部署名" });
    await user.clear(name);
    await user.type(name, "[[UNIT_TEST]営業改");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(
      (await screen.findByText("部署名を変更しました")).getAttribute("role"),
    ).toBe("status");
    failWrite("patch", "/api/admin/departments/:id", 409, {
      code: "CONFLICT",
      message: "名前を保存できませんでした",
    });
    await user.click(
      within(await row("[UNIT_TEST]営業改")).getByRole("button", {
        name: "[UNIT_TEST]営業改の名前を変更",
      }),
    );
    expect(screen.queryByText("部署名を変更しました")).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "部署名" }), "改");
    await user.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("名前を保存できませんでした")).toBeTruthy();
    expect(screen.queryByText("部署名を変更しました")).toBeNull();
  });
});
