import { act, screen, waitFor, within } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { useNavigate } from "react-router";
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

/** ホームから「戻る」操作をするためのボタン */
function BackButton() {
  const navigate = useNavigate();
  return <button onClick={() => void navigate(-1)}>戻る</button>;
}

function setup(
  mode:
    | "success"
    | "conflict"
    | "forbidden"
    | "mismatch"
    | "too_many"
    | "paged"
    | "write_forbidden",
) {
  const writes: unknown[] = [];
  let items = [first, second];
  let destinationActive = true;
  let revoked = false;
  let tooMany = mode === "too_many";
  let reads = 0;
  let statusReads = 0;
  let listReads = 0;
  respondDepartments([SALES, HQ, DEV, inactive], [], {
    list: (departments) => {
      listReads += 1;
      return HttpResponse.json({
        items: departments.map((item) =>
          item.id === DEV.id ? { ...item, isActive: destinationActive } : item,
        ),
        nextCursor: null,
      });
    },
  });
  respondReauth();
  server.use(
    http.get(`${base}/deactivation`, () => {
      statusReads += 1;
      return HttpResponse.json({
        id: SALES.id,
        name: SALES.name,
        isActive: true,
        version: writes.length === 0 ? 7 : 8,
        memberCount: 0,
        ownerHandedOver: true,
        caseCount: items.includes(first) ? 1 : 0,
        requestCount: items.includes(second) ? 1 : 0,
        canDeactivate: items.length === 0,
      });
    }),
    http.get(`${base}/reassignment-targets`, ({ request }) => {
      reads += 1;
      const more = new URL(request.url).searchParams.has("cursor");
      if (tooMany)
        return HttpResponse.json(
          { code: "CONFLICT", message: "[UNIT_TEST]154c対象が多すぎます" },
          { status: 409 },
        );
      if (revoked || (mode === "forbidden" && more))
        return HttpResponse.json(
          { code: "FORBIDDEN", message: "部署を管理できなくなりました" },
          { status: 403 },
        );
      // 1ページ目と2ページ目で照合値が違う状態
      if (mode === "paged")
        return HttpResponse.json({
          items: more ? [second] : [first],
          nextCursor: more ? null : "cursor-for-second-page",
          targetToken: more ? newerToken : targetToken,
        });
      return HttpResponse.json({
        items: mode === "forbidden" ? [first] : items,
        nextCursor: mode === "forbidden" ? "cursor-for-second-page" : null,
        targetToken: writes.length === 0 ? targetToken : newerToken,
      });
    }),
    http.post(`${base}/reassign`, async ({ request }) => {
      writes.push(await request.json());
      if (mode === "write_forbidden")
        return HttpResponse.json(
          { code: "FORBIDDEN", message: "部署を管理できなくなりました" },
          { status: 403 },
        );
      if (mode === "mismatch")
        return HttpResponse.json(
          {
            code: "SESSION_USER_MISMATCH",
            message: "[UNIT_TEST]154c食い違い",
          },
          { status: 409 },
        );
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
            <BackButton />
            <DepartmentAccessDeniedNotice />
          </>
        ),
      },
    ],
    {
      at: "/departments",
      reauthenticatedAt:
        mode === "conflict" || mode === "mismatch" || mode === "write_forbidden"
          ? new Date().toISOString()
          : null,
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
    allReads: () => ({ status: statusReads, targets: reads, list: listReads }),
    // 別の操作で部署が無効になり、付け替え先の候補だけが取り直された状態を作る
    deactivateCandidate: async () => {
      destinationActive = false;
      await view.client.refetchQueries({
        queryKey: departmentKeys.allForUser(TEST_USER.id),
      });
    },
    // 対象が上限を超えた状態を作り、一覧だけを取り直す
    exceedLimit: async () => {
      tooMany = true;
      await view.client.refetchQueries({
        queryKey: departmentKeys.reassignTargets(SALES.id, TEST_USER.id),
      });
    },
    makeTooMany: () => {
      tooMany = true;
    },
    revoke: async () => {
      revoked = true;
      await view.client.refetchQueries({
        queryKey: departmentKeys.reassignTargets(SALES.id, TEST_USER.id),
      });
    },
  };
}

const unresolvedSection =
  "無効になった部署を指定している行があります。行ごとに選び直すか「一括と同じ」を選んでください";
const unresolvedRow = "指定した部署が無効になりました。選び直してください";

describe("#506 AC-2 付け替えの対象の取得の拒否", () => {
  it("#506 AC-2: 対象の取得の403は、通知を待たずにホームへ移す", async () => {
    const view = setup("success");
    await view.open();
    server.use(
      http.get("/api/admin/departments/:id/reassignment-targets", () =>
        HttpResponse.json(
          { code: "FORBIDDEN", message: "[UNIT_TEST_506]拒否" },
          { status: 403 },
        ),
      ),
    );
    const pending: (() => void)[] = [];
    notifyManager.setScheduler((notify) => pending.push(notify));
    try {
      await act(async () => {
        await view.client.refetchQueries({
          queryKey: departmentKeys.reassignTargets(SALES.id, TEST_USER.id),
        });
      });
      expect(
        await screen.findByRole("heading", { name: "ホーム" }),
      ).toBeTruthy();
    } finally {
      notifyManager.setScheduler((notify) => setTimeout(notify, 0));
      for (const notify of pending.splice(0)) notify();
    }
  });
});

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

  it("409の後に対象と候補を読み直し、有効な一括の選択を残し、無効になった個別の指定は未解決として示す", async () => {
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
      ).toHaveProperty("value", "unresolved");
    });
    expect(dialog.getByText(unresolvedSection)).toBeTruthy();
    expect(
      dialog.getByRole("button", { name: "1件を付け替える" }),
    ).toHaveProperty("disabled", true);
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

  it("個別の付け替え先が候補の取り直しで無効になったら、知らせて送らない。一括と同じを選んだ後だけ一括の先で送る", async () => {
    const view = setup("success");
    const dialog = await view.open();
    const chooser = dialog.getByLabelText("一括の付け替え先");
    const custom = dialog.getByLabelText(`${first.title}の付け替え先`);
    await view.user.selectOptions(chooser, HQ.id);
    await view.user.selectOptions(custom, DEV.id);
    await act(view.deactivateCandidate);

    await dialog.findByText(unresolvedSection);
    expect(dialog.getByText(unresolvedRow)).toBeTruthy();
    expect(custom).toHaveProperty("value", "unresolved");
    expect(chooser).toHaveProperty("value", HQ.id);
    const button = dialog.getByRole("button", { name: "2件を付け替える" });
    expect(button).toHaveProperty("disabled", true);
    await view.user.click(button);
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    expect(view.writes).toEqual([]);

    await view.user.selectOptions(custom, "");
    expect(dialog.queryByText(unresolvedSection)).toBeNull();
    expect(dialog.queryByText(unresolvedRow)).toBeNull();
    await view.user.click(button);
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
      expect.objectContaining({ toDepartmentId: HQ.id, overrides: [] }),
    ]);
  });

  it("画面の利用者とセッションの利用者が食い違う409では、条件・対象・候補を取り直さず、送り直さない", async () => {
    const view = setup("mismatch");
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    const button = dialog.getByRole("button", { name: "2件を付け替える" });
    const before = view.allReads();
    await view.user.click(button);
    await dialog.findByText("送れませんでした。もう一度お試しください");
    await waitFor(() => expect(button).toHaveProperty("disabled", false));
    expect(view.allReads()).toEqual(before);
    expect(view.writes).toHaveLength(1);
  });

  it("対象が上限を超える409では、サーバーの理由を示し、付け替えを送れない", async () => {
    const view = setup("too_many");
    await view.user.click(
      await screen.findByRole("button", { name: `${SALES.name}を無効化` }),
    );
    const dialog = within(
      await screen.findByRole("dialog", { name: "部署の無効化" }),
    );
    await dialog.findByText("[UNIT_TEST]154c対象が多すぎます");
    expect(
      dialog.queryByText("付け替えの対象または候補を読み込めませんでした"),
    ).toBeNull();
    expect(await dialog.findByLabelText("一括の付け替え先")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    ).toHaveProperty("disabled", true);
    expect(view.writes).toEqual([]);
  });

  it.each([
    {
      change: "個別の付け替え先が候補から消える",
      apply: "deactivateCandidate",
      notice: unresolvedSection,
    },
    {
      change: "対象の一覧が上限の409になる",
      apply: "exceedLimit",
      notice: "[UNIT_TEST]154c対象が多すぎます",
    },
  ] as const)(
    "再認証の応答を待つ間に$changeと、付け替えを送らない",
    async ({ apply, notice }) => {
      const view = setup("success");
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http.post("/api/auth/reauthenticate", async () => {
          await gate;
          return HttpResponse.json({
            reauthenticatedAt: new Date().toISOString(),
          });
        }),
      );
      const dialog = await view.open();
      await view.user.selectOptions(
        dialog.getByLabelText("一括の付け替え先"),
        HQ.id,
      );
      await view.user.selectOptions(
        dialog.getByLabelText(`${first.title}の付け替え先`),
        DEV.id,
      );
      await view.user.click(
        dialog.getByRole("button", { name: "2件を付け替える" }),
      );
      const reauth = within(
        await screen.findByRole("dialog", { name: "再認証" }),
      );
      await view.user.type(
        reauth.getByLabelText("パスワード", { exact: true }),
        TEST_PASSWORD,
      );
      await view.user.click(reauth.getByRole("button", { name: "再認証" }));
      await act(() => view[apply]());
      await dialog.findByText(notice);
      await act(async () => release());
      await dialog.findByText(
        "確認した内容が変わったため、付け替えは送っていません。内容を確かめて、もう一度操作してください",
      );
      expect(view.writes).toEqual([]);
      expect(dialog.getByText(notice)).toBeTruthy();
      expect(dialog.getByLabelText("一括の付け替え先")).toHaveProperty(
        "value",
        HQ.id,
      );
    },
  );

  it("照合値の違うページがある状態で取り直しが上限の409になると、上限の理由を示して送らせない", async () => {
    const view = setup("paged");
    const dialog = await view.open();
    await view.user.click(dialog.getByRole("button", { name: "さらに表示" }));
    await dialog.findByText("付け替えの対象が変わりました");
    view.makeTooMany();
    await view.user.click(
      dialog.getByRole("button", { name: "もう一度読み込む" }),
    );
    await dialog.findByText("[UNIT_TEST]154c対象が多すぎます");
    expect(dialog.queryByText("付け替えの対象が変わりました")).toBeNull();
    expect(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    ).toHaveProperty("disabled", true);
  });

  /** 資格を失った後に、件名・管理データ・書き込みの記録が残らないことを確かめる */
  async function expectAccessDataDiscarded(view: ReturnType<typeof setup>) {
    expect(await screen.findByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(
      screen.getByText(
        "部署を管理する権限がなくなったため、ホームに移りました。",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(first.title, { exact: true })).toBeNull();
    expect(screen.queryByText(second.title, { exact: true })).toBeNull();
    expect(screen.queryByLabelText("一括の付け替え先")).toBeNull();
    const queries = view.client.getQueryCache();
    expect(
      queries.findAll({
        queryKey: ["departments", "management", TEST_USER.id],
      }),
    ).toHaveLength(0);
    expect(
      JSON.stringify(queries.getAll().map((query) => query.state.data)),
    ).not.toContain("154c");
    await waitFor(() =>
      expect(view.client.getMutationCache().getAll()).toEqual([]),
    );
  }

  it("付け替えの送信が403になったら、理由を示してホームに移り、件名・選択・キャッシュを捨てて再送しない", async () => {
    const view = setup("write_forbidden");
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    await view.user.selectOptions(
      dialog.getByLabelText(`${first.title}の付け替え先`),
      DEV.id,
    );
    // 移る途中で一瞬だけ出る表示も見落とさないよう、追加された内容をすべて記録する
    const shown: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes)
          shown.push(node.textContent ?? "");
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await view.user.click(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    );

    await expectAccessDataDiscarded(view);
    observer.disconnect();
    expect(shown.join()).not.toContain("部署を管理する権限をもう一度確認する");
    await view.user.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByRole("heading", { name: "ホーム" })).toBeTruthy();
    expect(view.writes).toHaveLength(1);
  });

  it.each(["一覧の取得", "付け替えの送信"])(
    "%sが404なら、付け替えの画面を閉じて、部署が無いことを一覧に示す",
    async (operation) => {
      const view = setup("write_forbidden");
      let sent = 0;
      const missing = () =>
        HttpResponse.json(
          { code: "NOT_FOUND", message: "部署が見つかりません" },
          { status: 404 },
        );
      if (operation === "一覧の取得") {
        server.use(http.get(`${base}/reassignment-targets`, missing));
        await view.user.click(
          await screen.findByRole("button", {
            name: `${SALES.name}を無効化`,
          }),
        );
      } else {
        server.use(
          http.post(`${base}/reassign`, () => {
            sent += 1;
            return missing();
          }),
        );
        const dialog = await view.open();
        await view.user.selectOptions(
          dialog.getByLabelText("一括の付け替え先"),
          HQ.id,
        );
        await view.user.click(
          dialog.getByRole("button", { name: "2件を付け替える" }),
        );
      }

      expect(
        await screen.findByText(
          "対象の部署が見つからないか、無効になりました。一覧を確かめてください",
        ),
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(first.title, { exact: true })).toBeNull();
      expect(sent).toBe(operation === "一覧の取得" ? 0 : 1);
    },
  );

  it("送信中に管理の資格を失ったら、遅れた成功を画面とキャッシュに反映しない", async () => {
    const view = setup("write_forbidden");
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let sent = 0;
    server.use(
      http.post(`${base}/reassign`, async () => {
        sent += 1;
        await gate;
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
    const dialog = await view.open();
    await view.user.selectOptions(
      dialog.getByLabelText("一括の付け替え先"),
      HQ.id,
    );
    await view.user.click(
      dialog.getByRole("button", { name: "2件を付け替える" }),
    );
    await waitFor(() => expect(sent).toBe(1));
    await act(view.revoke);
    await screen.findByRole("heading", { name: "ホーム" });
    await act(async () => release());

    await expectAccessDataDiscarded(view);
    expect(screen.queryByText(/担当部署を付け替えました/)).toBeNull();
    expect(sent).toBe(1);
  });
});
