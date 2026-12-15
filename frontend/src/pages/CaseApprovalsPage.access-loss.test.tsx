// #506 AC-1・AC-2・AC-3（506-b。F-14〜F-17。C-240 の 5、C-220、C-81）：S-29 の資格喪失を、App を通して確かめる。
// 画面全体の喪失はホームへ、対象の喪失（決裁の 404）は名前の無い文で画面に残り、資格が残る 403 は今のまま。
// S-29 は再認証が無い。テスト名の C・K は、書き込みの表・キャッシュの表の行。データは架空。
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../features/auth";
import { CaseRequestAccessGuard } from "../features/case-requests";
import {
  approvalSession,
  cachedData,
  expectHomeWithNotice,
  gate,
  leaveAndReturn,
  mutationVariables,
  setUnauthenticatedHandler,
  signInAgain,
  sleep,
  TARGET_LOST,
  waitForNoMutations,
  watchMutationData,
  type AppRender,
} from "../test/approval-access-loss";
import {
  installDomStubs,
  renderApp,
  SHELL_USER,
  type DomStubs,
} from "../test/app-shell-harness";
import {
  APPROVE_PERMISSION,
  respondReviewCaseRequests,
  reviewCaseRequest,
} from "../test/case-approval-handlers";
import { CANDIDATE, respondChoices } from "../test/case-request-handlers";
import { server } from "../test/server";

const LOST = "案件作成を承認する権限がなくなったため、ホームに移りました。";
const NAME = "[UNIT_TEST_506]対象の案件";
const OTHER = "[UNIT_TEST_506]別の案件";
const REASON = "[UNIT_TEST_506]却下の理由の本文";
const target = reviewCaseRequest("1", { title: NAME });
const other = reviewCaseRequest("2", { title: OTHER });

const approvePath = `/api/case-requests/${target.id}/approve`;
const rejectPath = `/api/case-requests/${target.id}/reject`;

let stubs: DomStubs;
const unauthenticated = vi.fn();
beforeEach(() => {
  stubs = installDomStubs();
  stubs.setDesktop(true);
  setUnauthenticatedHandler(unauthenticated);
});
afterEach(() => {
  stubs.restore();
  onlineManager.setOnline(true);
  setUnauthenticatedHandler(() => undefined);
  unauthenticated.mockReset();
});

const APPROVE_BUTTON = `${NAME}の申請を承認する`;
const REJECT_BUTTON = `${NAME}の申請を却下する`;

async function open() {
  const session = approvalSession(APPROVE_PERMISSION);
  const rendered = renderApp("/case-approvals");
  await screen.findByRole("button", { name: APPROVE_BUTTON });
  return { ...rendered, session };
}

function posts(path: string, respond: () => Response | Promise<Response>) {
  const state = { count: 0 };
  server.use(
    http.post(path, async () => {
      state.count += 1;
      return respond();
    }),
  );
  return state;
}

const approved = () =>
  HttpResponse.json({
    requestId: target.id,
    status: "approved",
    caseId: "01JTESTCASEAPPNEWCASE00001",
    caseNumber: "QZA-261117-0001",
    roomId: "01JTESTCASEAPPNEWR00M00001",
  });
const rejected = () =>
  HttpResponse.json({ requestId: target.id, status: "rejected" });
const forbidden = () =>
  HttpResponse.json(
    { code: "FORBIDDEN", message: "この申請は承認・却下できません" },
    { status: 403 },
  );
const notFound = () =>
  HttpResponse.json(
    { code: "NOT_FOUND", message: "申請が見つかりません" },
    { status: 404 },
  );
const failed = () =>
  HttpResponse.json(
    { code: "INTERNAL_ERROR", message: "失敗しました" },
    { status: 500 },
  );

const reviewQueries = (client: AppRender["client"]) =>
  client.getQueryCache().findAll({ queryKey: ["case-requests", "review"] });

async function loseBySession(
  client: AppRender["client"],
  session: ReturnType<typeof approvalSession>,
) {
  session.permissions = [];
  await act(() => client.refetchQueries({ queryKey: authKeys.session }));
}
function loseOffline(client: AppRender["client"]) {
  act(() => {
    client.setQueryData(authKeys.session, (session: object) => ({
      ...session,
      permissions: [],
    }));
  });
}

/** 承認のダイアログを開き、追加の候補を 1 人選ぶ */
async function openApprove(user: AppRender["user"]) {
  respondChoices();
  await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
  const dialog = await screen.findByRole("dialog", {
    name: "案件の作成の承認",
  });
  await user.type(
    within(dialog).getByRole("textbox", { name: "候補の検索" }),
    "testuser",
  );
  await user.click(
    await within(dialog).findByRole("button", {
      name: `${CANDIDATE.displayName}を追加`,
    }),
  );
  return dialog;
}
const submitApprove = (user: AppRender["user"], dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "承認する" }));

async function openReason(user: AppRender["user"]) {
  await user.click(screen.getByRole("button", { name: REJECT_BUTTON }));
  const dialog = await screen.findByRole("dialog", { name: "却下の理由" });
  await user.type(
    within(dialog).getByRole("textbox", { name: /理由/ }),
    // 「[」は user.type ではキーの指定になるので、重ねて文字として打つ
    REASON.replace("[", "[["),
  );
  expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
  return dialog;
}
const submitReason = (user: AppRender["user"], dialog: HTMLElement) =>
  user.click(within(dialog).getByRole("button", { name: "却下する" }));

const expectNoContent = (client: AppRender["client"]) => {
  expect(screen.queryByText(NAME)).toBeNull();
  expect(screen.queryByDisplayValue(REASON)).toBeNull();
  expect(cachedData(client)).not.toContain(NAME);
};

describe("#506 AC-1 S-29 の画面全体の喪失", () => {
  it("#506 AC-1・AC-2 F-14・K3: 一覧の取り直しが403なら、中身とダイアログを消してホームへ移り、審査一覧のキャッシュだけを捨てる", async () => {
    let calls = 0;
    server.use(
      http.get("/api/case-requests", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ items: [target], nextCursor: null })
          : forbidden();
      }),
    );
    const { user, client } = await open();
    const mine = { pages: [{ items: [], nextCursor: null }], pageParams: [] };
    client.setQueryData(["case-requests", "mine", "testuser_506"], mine);
    await openReason(user);
    await act(() =>
      client.refetchQueries({ queryKey: ["case-requests", "review"] }),
    );
    await expectHomeWithNotice(LOST);
    await waitFor(() => expect(reviewQueries(client)).toHaveLength(0));
    expectNoContent(client);
    expect(
      client.getQueryData(["case-requests", "mine", "testuser_506"]),
    ).toEqual(mine);
  });

  it("#506 AC-1・AC-2 F-15・C1: 承認の候補を選んでいる間に権限が消えたら、ダイアログと候補を消してホームへ移り、何も送らない", async () => {
    const { sent } = respondReviewCaseRequests([target]);
    const { user, client, session } = await open();
    await openApprove(user);
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    expectNoContent(client);
    expect(screen.queryByText(`${CANDIDATE.displayName}を外す`)).toBeNull();
    expect(sent).toHaveLength(0);
    await waitForNoMutations(client);
  });

  it("#506 AC-1・AC-2 C7: 却下の理由の入力中に権限が消えたら、ホームへ移り、何も送らない", async () => {
    const { sent } = respondReviewCaseRequests([target]);
    const { user, client, session } = await open();
    await openReason(user);
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    expectNoContent(client);
    expect(sent).toHaveLength(0);
  });

  it("#506 AC-2 K3: 取り消した古い一覧の取得は通信を止め、遅い200は画面にもキャッシュにも入らない", async () => {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const held = gate();
    server.use(
      http.get("/api/case-requests", async ({ request }) => {
        calls += 1;
        if (calls === 1)
          return HttpResponse.json({ items: [target], nextCursor: null });
        signal = request.signal;
        await held.promise;
        return HttpResponse.json({ items: [other], nextCursor: null });
      }),
    );
    const { client, session } = await open();
    act(() => {
      void client.refetchQueries({ queryKey: ["case-requests", "review"] });
    });
    await waitFor(() => expect(calls).toBe(2));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => {
      held.release();
      await sleep();
    });
    expect(screen.queryByText(OTHER)).toBeNull();
    expect(cachedData(client)).not.toContain(OTHER);
  });

  it("#506 AC-2 K3: 取り消した古い一覧の取得の遅い401は、ログイン画面への移動を起こさない", async () => {
    let calls = 0;
    const held = gate();
    server.use(
      http.get("/api/case-requests", async () => {
        calls += 1;
        if (calls === 1)
          return HttpResponse.json({ items: [target], nextCursor: null });
        await held.promise;
        return HttpResponse.json(
          { code: "UNAUTHORIZED", message: "ログインしてください" },
          { status: 401 },
        );
      }),
    );
    const { client, session } = await open();
    act(() => {
      void client.refetchQueries({ queryKey: ["case-requests", "review"] });
    });
    await waitFor(() => expect(calls).toBe(2));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await act(async () => {
      held.release();
      await sleep();
    });
    expect(unauthenticated).not.toHaveBeenCalled();
  });
});

describe("#506 AC-2 S-29 の画面を離れた後の中身（K3・K6）", () => {
  it("#506 AC-2 K3: 画面を離れたら、審査一覧の中身をキャッシュに残さない", async () => {
    respondReviewCaseRequests([target]);
    const { user, client } = await open();
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    await waitFor(() => expect(reviewQueries(client)).toHaveLength(0));
    expectNoContent(client);
  });

  it("#506 AC-2 K3（e）: 画面に出さない余分な項目は、キャッシュに入らない", async () => {
    server.use(
      http.get("/api/case-requests", () =>
        HttpResponse.json({
          items: [{ ...target, legalName: "[UNIT_TEST_506]余分な項目" }],
          nextCursor: null,
        }),
      ),
    );
    const { client } = await open();
    expect(cachedData(client)).not.toContain("余分な項目");
  });

  it("#506 AC-2 K6: 却下の後に画面を離れたら、理由を MutationCache に残さない", async () => {
    respondReviewCaseRequests([target]);
    const { user, client } = await open();
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    await waitForNoMutations(client);
  });
});

describe("#506 AC-2 S-29 の決裁の途中の喪失", () => {
  it("#506 AC-2 F-17・C2: 通信の復帰を待つ承認は、喪失で取り消して、復帰しても送らず、候補を残さない", async () => {
    respondReviewCaseRequests([target]);
    const sent = posts(approvePath, approved);
    const { user, client } = await open();
    const dialog = await openApprove(user);
    onlineManager.setOnline(false);
    await submitApprove(user, dialog);
    await waitFor(() => expect(client.isMutating()).toBe(1));
    loseOffline(client);
    await waitForNoMutations(client);
    expect(mutationVariables(client)).not.toContain(CANDIDATE.id);
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.count).toBe(0);
    expectNoContent(client);
  });

  it("#506 AC-2 F-17・C3: 承認の送信中の喪失の後に成功が届いても、表示せず、書き込みの変数を残さない", async () => {
    respondReviewCaseRequests([target]);
    const held = gate();
    const sent = posts(approvePath, async () => {
      await held.promise;
      return approved();
    });
    const { user, client, session } = await open();
    const dialog = await openApprove(user);
    await submitApprove(user, dialog);
    await waitFor(() => expect(sent.count).toBe(1));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await act(async () => {
      held.release();
      await sleep();
    });
    await waitForNoMutations(client);
    expectNoContent(client);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#506 AC-2 C8: 通信の復帰を待つ却下は、喪失で取り消して、理由ごと捨てる", async () => {
    respondReviewCaseRequests([target]);
    const sent = posts(rejectPath, rejected);
    const { user, client } = await open();
    const dialog = await openReason(user);
    onlineManager.setOnline(false);
    await submitReason(user, dialog);
    await waitFor(() => expect(client.isMutating()).toBe(1));
    loseOffline(client);
    await waitForNoMutations(client);
    expect(mutationVariables(client)).not.toContain(REASON);
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.count).toBe(0);
    expectNoContent(client);
  });

  it("#506 AC-2 C9: 却下の送信中の喪失の後に失敗が届いても、失敗の文を出さず、理由を残さない", async () => {
    respondReviewCaseRequests([target]);
    const held = gate();
    const sent = posts(rejectPath, async () => {
      await held.promise;
      return failed();
    });
    const { user, client, session } = await open();
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    await waitFor(() => expect(sent.count).toBe(1));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await act(async () => {
      held.release();
      await sleep();
    });
    await waitForNoMutations(client);
    expect(screen.queryByText("失敗しました")).toBeNull();
    expectNoContent(client);
  });
});

describe("#506 AC-3 S-29 の決裁の拒否（F-16）", () => {
  it("#506 AC-1・AC-2 C5: 承認の403で権限IDが無ければ、ホームへ移る（承認は1回）", async () => {
    respondReviewCaseRequests([target]);
    const { user, client, session } = await open();
    const sent = posts(approvePath, () => {
      session.permissions = [];
      return forbidden();
    });
    const dialog = await openApprove(user);
    await submitApprove(user, dialog);
    await expectHomeWithNotice(LOST);
    expect(sent.count).toBe(1);
    await waitForNoMutations(client);
    expectNoContent(client);
  });

  it("#506 AC-3 C6（C-220）: 承認の403でも権限IDが残れば（自分の申請）、今のまま文を出し、確かめは1回", async () => {
    respondReviewCaseRequests([target]);
    const { user, session } = await open();
    const sent = posts(approvePath, forbidden);
    const dialog = await openApprove(user);
    const before = session.sessions;
    await submitApprove(user, dialog);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "この申請は承認・却下できません",
    );
    await waitFor(() => expect(session.sessions).toBe(before + 1));
    expect(sent.count).toBe(1);
    expect(screen.getByTestId("path").textContent).toBe("/case-approvals");
    expect(screen.queryByText(TARGET_LOST)).toBeNull();
  });

  it("#506 AC-1・AC-2 C5: 却下の403で権限IDが無ければ、ホームへ移り、理由を残さない", async () => {
    respondReviewCaseRequests([target]);
    const { user, client, session } = await open();
    posts(rejectPath, () => {
      session.permissions = [];
      return forbidden();
    });
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    await expectHomeWithNotice(LOST);
    await waitForNoMutations(client);
    expectNoContent(client);
  });
});

function afterNotFound(
  next: () => Response = () =>
    HttpResponse.json({ items: [other], nextCursor: null }),
) {
  const held = gate();
  const state = { calls: 0, release: held.release };
  server.use(
    http.get("/api/case-requests", async () => {
      state.calls += 1;
      if (state.calls === 1)
        return HttpResponse.json({ items: [target, other], nextCursor: null });
      await held.promise;
      return next();
    }),
  );
  return state;
}

describe("#506 AC-1 S-29 の対象の喪失（決裁の404）", () => {
  it("#506 AC-1・AC-2 F-16・C4: 承認の404は、ダイアログと候補を捨て、名前の無い文を出して一覧を取り直し、画面に残る", async () => {
    const list = afterNotFound();
    const { user, client } = await open();
    posts(approvePath, notFound);
    const dialog = await openApprove(user);
    await submitApprove(user, dialog);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(list.calls).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText(NAME)).toBeNull();
    expect(cachedData(client)).not.toContain(NAME);
    expect(screen.queryByText("申請が見つかりません")).toBeNull();
    await waitFor(() =>
      expect(mutationVariables(client)).not.toContain(CANDIDATE.id),
    );
    await act(async () => {
      list.release();
      await sleep();
    });
    expect(await screen.findByText(OTHER)).toBeTruthy();
    expect(screen.getByText(TARGET_LOST)).toBeTruthy();
    expect(screen.getByTestId("path").textContent).toBe("/case-approvals");
    await waitForNoMutations(client);
  });

  it("#506 AC-1・AC-2 C10: 却下の404は、理由のダイアログを捨て、名前の無い文を出し、理由を残さない", async () => {
    const list = afterNotFound();
    const { user, client } = await open();
    posts(rejectPath, notFound);
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByDisplayValue(REASON)).toBeNull();
    await waitFor(() =>
      expect(mutationVariables(client)).not.toContain(REASON),
    );
    expect(screen.queryByText(NAME)).toBeNull();
    await act(async () => {
      list.release();
      await sleep();
    });
  });

  it("#506 AC-2 K2: 状態を切り替えている間の仮の一覧にも、失った対象の行を出さない", async () => {
    const held = gate();
    server.use(
      http.get("/api/case-requests", async ({ request }) => {
        const status = new URL(request.url).searchParams.get("status");
        if (status === "approved") await held.promise;
        return HttpResponse.json({
          items: status === "approved" ? [] : [target, other],
          nextCursor: null,
        });
      }),
    );
    const { user } = await open();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "状態" }),
      "承認済み",
    );
    posts(approvePath, notFound);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await submitApprove(
      user,
      await screen.findByRole("dialog", { name: "案件の作成の承認" }),
    );
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    await act(sleep);
    expect(screen.queryByText(NAME)).toBeNull();
    await act(async () => {
      held.release();
      await sleep();
    });
    expect(screen.queryByText(NAME)).toBeNull();
  });

  it("#506 AC-1 K4・K5: 対象の喪失でも、本人の一覧と社員の検索の結果は残す", async () => {
    afterNotFound();
    const { user, client } = await open();
    const mine = { pages: [{ items: [], nextCursor: null }], pageParams: [] };
    client.setQueryData(["case-requests", "mine", "testuser_506"], mine);
    posts(approvePath, notFound);
    const dialog = await openApprove(user);
    await submitApprove(user, dialog);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    expect(
      client.getQueryData(["case-requests", "mine", "testuser_506"]),
    ).toEqual(mine);
    expect(cachedData(client)).toContain(CANDIDATE.displayName);
  });
});

const writeKey = ["case-requests", "write", SHELL_USER.id];
const openApproveDialog = async (user: AppRender["user"], name: string) => {
  await user.click(screen.getByRole("button", { name }));
  return screen.findByRole("dialog", { name: "案件の作成の承認" });
};

describe("#506 AC-2 S-29 の守りが捨てるもの（K3・K6）", () => {
  it("#506 AC-2 K3・K6: 喪失で、表示していない状態の審査一覧と決裁の書き込みも捨て、ほかの書き込みは残す", async () => {
    respondReviewCaseRequests([target]);
    const { client, session } = await open();
    client.setQueryData(
      ["case-requests", "review", SHELL_USER.id, "approved"],
      { pages: [{ items: [target], nextCursor: null }], pageParams: [] },
    );
    const settled = (mutationKey: readonly string[]) =>
      client
        .getMutationCache()
        .build(client, {
          mutationKey,
          mutationFn: () => Promise.resolve(),
        })
        .execute(undefined);
    await act(async () => {
      await settled(writeKey);
      await settled(["unit-test-other"]);
    });
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await waitFor(() => expect(reviewQueries(client)).toHaveLength(0));
    expect(
      client.getMutationCache().findAll({ mutationKey: writeKey }),
    ).toHaveLength(0);
    expect(
      client.getMutationCache().findAll({ mutationKey: ["unit-test-other"] }),
    ).toHaveLength(1);
  });

  it("#506: セッションが確かめられるまでは、中身を出さずに確認中と出す", () => {
    server.use(http.get("/api/auth/session", () => new Promise(() => {})));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <CaseRequestAccessGuard fallback={null}>
            <p>{NAME}</p>
          </CaseRequestAccessGuard>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("確認中です");
    expect(screen.queryByText(NAME)).toBeNull();
  });
});

describe("#506 AC-3 S-29 の今までの操作（守りを足しても変えない）", () => {
  it("#506 AC-3: 続きがあれば次のページを読み、無くなればボタンを出さない", async () => {
    server.use(
      http.get("/api/case-requests", ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.has("cursor")
            ? { items: [other], nextCursor: null }
            : { items: [target], nextCursor: "c2" },
        ),
      ),
    );
    const { user } = await open();
    await user.click(screen.getByRole("button", { name: "次のページ" }));
    expect(await screen.findByText(OTHER)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "次のページ" })).toBeNull();
  });

  it("#506 AC-3: 承認のダイアログは、送信中でなければ Esc で閉じ、送信中は閉じない", async () => {
    respondReviewCaseRequests([target]);
    const { user } = await open();
    const esc = (dialog: HTMLElement) =>
      act(() => {
        dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
      });
    esc(await openApproveDialog(user, APPROVE_BUTTON));
    expect(screen.queryByRole("dialog")).toBeNull();
    const held = gate();
    posts(approvePath, async () => {
      await held.promise;
      return approved();
    });
    const dialog = await openApproveDialog(user, APPROVE_BUTTON);
    await submitApprove(user, dialog);
    esc(dialog);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => {
      held.release();
      await sleep();
    });
    // 成功で閉じる
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([
    { kind: "承認", invalidated: true },
    { kind: "却下", invalidated: false },
  ])(
    "#506 AC-3: $kindの成功で取り直す案件は今までどおりで、関係の無いキャッシュは無効にしない",
    async ({ kind, invalidated }) => {
      respondReviewCaseRequests([target]);
      const { user, client } = await open();
      client.setQueryData(["cases", "unit-test"], []);
      client.setQueryData(["unit-test-unrelated"], []);
      if (kind === "承認") await submitApprove(user, await openApprove(user));
      else await submitReason(user, await openReason(user));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: APPROVE_BUTTON }),
        ).toBeNull(),
      );
      expect(client.getQueryState(["cases", "unit-test"])?.isInvalidated).toBe(
        invalidated,
      );
      expect(client.getQueryState(["unit-test-unrelated"])?.isInvalidated).toBe(
        false,
      );
    },
  );

  it("#506 AC-3: 却下の失敗は、ダイアログを閉じて文を出し、資格は確かめない。次の操作で文を消す", async () => {
    respondReviewCaseRequests([target]);
    const { user, session } = await open();
    posts(rejectPath, failed);
    const before = session.sessions;
    await submitReason(user, await openReason(user));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "失敗しました",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(sleep);
    expect(session.sessions).toBe(before);
    await user.click(screen.getByRole("button", { name: REJECT_BUTTON }));
    expect(screen.queryByText("失敗しました")).toBeNull();
  });

  it("#506 AC-2 K6: 送信中の決裁は、利用者ごとの書き込みのキーを持つ", async () => {
    respondReviewCaseRequests([target]);
    const held = gate();
    posts(rejectPath, async () => {
      await held.promise;
      return rejected();
    });
    const { user, client } = await open();
    await submitReason(user, await openReason(user));
    await waitFor(() =>
      expect(
        client.getMutationCache().findAll({ mutationKey: writeKey }),
      ).toHaveLength(1),
    );
    held.release();
  });

  it.each([
    { label: "承認", name: `${OTHER}の申請を承認する` },
    { label: "却下", name: `${OTHER}の申請を却下する` },
  ])(
    "#506 AC-1: 対象の喪失の文は、はじめは出さず、次の$labelを始めると消える。取り直しは1回",
    async ({ name }) => {
      const list = afterNotFound();
      const { user } = await open();
      expect(screen.queryByText(TARGET_LOST)).toBeNull();
      posts(rejectPath, notFound);
      await submitReason(user, await openReason(user));
      expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
      await act(async () => {
        list.release();
        await sleep();
      });
      await screen.findByText(OTHER);
      expect(list.calls).toBe(2);
      respondChoices();
      await user.click(screen.getByRole("button", { name }));
      expect(screen.queryByText(TARGET_LOST)).toBeNull();
    },
  );

  it("#506 AC-3: 申請の行は、取引先・担当部署・納期・候補・却下の理由を今までどおり出す", async () => {
    server.use(
      http.get("/api/case-requests", () =>
        HttpResponse.json({
          items: [
            reviewCaseRequest("1", {
              title: NAME,
              status: "rejected",
              rejectReason: REASON,
              canApprove: false,
              dueDate: "2026-12-31",
              client: {
                id: "01JTESTCLIENT00000000000001",
                code: "UT506",
                name: "[UNIT_TEST_506]取引先",
                isActive: false,
              },
              departments: [
                { id: "d1", name: "部署甲", isActive: true },
                { id: "d2", name: "部署乙", isActive: true },
              ],
              candidates: [
                { userId: "u1", displayName: "testuser_a", isActive: true },
                { userId: "u2", displayName: "testuser_b", isActive: false },
              ],
            }),
            reviewCaseRequest("2", {
              title: OTHER,
              dueDate: null,
              candidates: [],
              rejectReason: null,
              canApprove: false,
            }),
          ],
          nextCursor: null,
        }),
      ),
    );
    approvalSession(APPROVE_PERMISSION);
    renderApp("/case-approvals");
    const rows = (await screen.findByText(NAME)).closest("li")!;
    expect(rows.textContent).toContain("取引先：[UNIT_TEST_506]取引先（無効）");
    expect(rows.textContent).toContain("部署甲・部署乙");
    expect(rows.textContent).toContain("納期：2026-12-31");
    expect(rows.textContent).toContain("候補：testuser_a・testuser_b（無効）");
    expect(rows.textContent).toContain(`却下の理由：${REASON}`);
    const second = screen.getByText(OTHER).closest("li")!.textContent;
    expect(second).not.toContain("納期");
    expect(second).not.toContain("候補");
    expect(second).not.toContain("却下の理由");
  });
});

/** 1 回目の決裁の POST を保留し、解いたら 404 を返す */
function holdNotFound(path: string) {
  const held = gate();
  const state = { count: 0, release: held.release };
  server.use(
    http.post(path, async () => {
      state.count += 1;
      await held.promise;
      return notFound();
    }),
  );
  return state;
}
/** 対象の 404 の後の取り直しでは、対象の行を返さない一覧 */
function removableList() {
  const state = { removed: false };
  server.use(
    http.get("/api/case-requests", () =>
      HttpResponse.json({
        items: state.removed ? [other] : [target, other],
        nextCursor: null,
      }),
    ),
  );
  return state;
}
async function answer(release: () => void) {
  await act(async () => {
    release();
    await sleep();
  });
}
/** 承認か却下を送る */
async function send(user: AppRender["user"], kind: "承認" | "却下") {
  if (kind === "承認") await submitApprove(user, await openApprove(user));
  else await submitReason(user, await openReason(user));
}

describe("#506 AC-1・AC-2 S-29 の離れた画面で送った決裁の 404（C11）", () => {
  it.each([
    { old: "承認", current: "却下" },
    { old: "却下", current: "承認" },
  ] as const)(
    "#506 AC-2 C11: $oldを送った後に開き直した画面で、同じ申請の$currentの確認・入力と行を捨てて、名前の無い文を出す",
    async ({ old, current }) => {
      const list = removableList();
      const held = holdNotFound(old === "承認" ? approvePath : rejectPath);
      const { user, client } = await open();
      await send(user, old);
      await waitFor(() => expect(held.count).toBe(1));
      await leaveAndReturn(user, "案件承認");
      await screen.findByRole("button", { name: APPROVE_BUTTON });
      if (current === "承認") await openApprove(user);
      else await openReason(user);
      list.removed = true;
      await answer(held.release);
      expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByDisplayValue(REASON)).toBeNull();
      await waitFor(() => expect(screen.queryByText(NAME)).toBeNull());
      expect(cachedData(client)).not.toContain(NAME);
      await waitFor(() =>
        expect(mutationVariables(client)).not.toContain(REASON),
      );
    },
  );

  it.each(["承認", "却下"] as const)(
    "#506 AC-1 C11: 開き直した画面の、別の申請の%sの確認は残す",
    async (current) => {
      const list = removableList();
      const held = holdNotFound(approvePath);
      const { user } = await open();
      await send(user, "承認");
      await waitFor(() => expect(held.count).toBe(1));
      await leaveAndReturn(user, "案件承認");
      await user.click(
        await screen.findByRole("button", {
          name: `${OTHER}の申請を${current}する`,
        }),
      );
      list.removed = true;
      await answer(held.release);
      expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
      expect(screen.getByRole("dialog")).toBeTruthy();
    },
  );
});

describe("#506 AC-2 S-29 の喪失の後の未発行の決裁（C11）", () => {
  it("#506 AC-2 C11: 開き直した画面で通信の復帰を待っている同じ申請の却下は、ダイアログを閉じて送らない", async () => {
    const list = removableList();
    const held = holdNotFound(approvePath);
    const sent = posts(rejectPath, rejected);
    const { user, client } = await open();
    await send(user, "承認");
    await waitFor(() => expect(held.count).toBe(1));
    await leaveAndReturn(user, "案件承認");
    await screen.findByRole("button", { name: REJECT_BUTTON });
    const dialog = await openReason(user);
    onlineManager.setOnline(false);
    await submitReason(user, dialog);
    list.removed = true;
    await answer(held.release);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    await waitForNoMutations(client);
    expect(sent.count).toBe(0);
  });
});

describe("#506 AC-1・AC-2 S-29 の前のセッションと、離れた後の 403（C14・C15）", () => {
  it.each(["承認", "却下"] as const)(
    "#506 AC-1 C14: 前のセッションの決裁の 404 は、入り直した画面の同じ申請の%sの確認・入力と一覧を変えない",
    async (current) => {
      let reads = 0;
      server.use(
        http.get("/api/case-requests", () => {
          reads += 1;
          return HttpResponse.json({
            items: [target, other],
            nextCursor: null,
          });
        }),
      );
      const held = holdNotFound(approvePath);
      const { user, client } = await open();
      await send(user, "承認");
      await waitFor(() => expect(held.count).toBe(1));
      await signInAgain({ user, client }, "案件承認");
      await screen.findByRole("button", { name: APPROVE_BUTTON });
      const dialog =
        current === "承認" ? await openApprove(user) : await openReason(user);
      const before = reads;
      await answer(held.release);
      expect(screen.queryByText(TARGET_LOST)).toBeNull();
      if (current === "承認")
        expect(
          within(dialog).getByRole("button", {
            name: `${CANDIDATE.displayName}を外す`,
          }),
        ).toBeTruthy();
      else expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
      expect(screen.getByText(NAME)).toBeTruthy();
      expect(reads).toBe(before);
    },
  );

  it.each([
    { kept: false, label: "無ければ、確認・入力を消してホームで知らせる" },
    { kept: true, label: "残れば、今の確認と入力を保つ" },
  ])(
    "#506 AC-2 C15: 画面を離れた後に届く決裁の 403 は、開き直した画面で資格を確かめ直し、$label",
    async ({ kept }) => {
      let fail = false;
      server.use(
        http.get("/api/case-requests", () =>
          fail
            ? failed()
            : HttpResponse.json({ items: [target], nextCursor: null }),
        ),
      );
      const held = gate();
      const sent = posts(approvePath, async () => {
        await held.promise;
        return forbidden();
      });
      const { user, client, session } = await open();
      await send(user, "承認");
      await waitFor(() => expect(sent.count).toBe(1));
      await leaveAndReturn(user, "案件承認");
      await screen.findByRole("button", { name: REJECT_BUTTON });
      const dialog = await openReason(user);
      const before = session.sessions;
      if (!kept) {
        fail = true;
        session.permissions = [];
      }
      await answer(held.release);
      if (kept) {
        await waitFor(() => expect(session.sessions).toBe(before + 1));
        expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
        expect(screen.queryByRole("alert")).toBeNull();
      } else {
        await expectHomeWithNotice(LOST);
        expect(screen.queryByDisplayValue(REASON)).toBeNull();
        expect(cachedData(client)).not.toContain(NAME);
      }
      expect(sent.count).toBe(1);
    },
  );
});

describe("#506 AC-3 S-29 の権限が残る個別の拒否（C-220。C12）", () => {
  it("#506 AC-3 C12: 承認の 403 で権限が残れば、ダイアログと追加の候補を残して、文を出す", async () => {
    respondReviewCaseRequests([target]);
    const { user } = await open();
    const sent = posts(approvePath, forbidden);
    const dialog = await openApprove(user);
    await submitApprove(user, dialog);
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この申請は承認・却下できません",
    );
    expect(
      within(dialog).getByRole("button", {
        name: `${CANDIDATE.displayName}を外す`,
      }),
    ).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(sent.count).toBe(1);
  });

  it("#506 AC-3 C12: 却下の 403 で権限が残れば、ダイアログと理由を残して、文を出す", async () => {
    respondReviewCaseRequests([target]);
    const { user } = await open();
    const sent = posts(rejectPath, forbidden);
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "この申請は承認・却下できません",
    );
    expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(sent.count).toBe(1);
  });
});

describe("#506 AC-2 S-29 の通信の復帰待ちのまま画面を離れる（C13）", () => {
  it.each(["承認", "却下"] as const)(
    "#506 AC-2 C13: %sは、離れた時点で理由・候補を捨て、資格を失ってから復帰しても送らない",
    async (kind) => {
      respondReviewCaseRequests([target]);
      const sent = posts(
        kind === "承認" ? approvePath : rejectPath,
        kind === "承認" ? approved : rejected,
      );
      const { user, client } = await open();
      const dialog =
        kind === "承認" ? await openApprove(user) : await openReason(user);
      onlineManager.setOnline(false);
      if (kind === "承認") await submitApprove(user, dialog);
      else await submitReason(user, dialog);
      await waitFor(() => expect(client.isMutating()).toBe(1));
      await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
      await waitForNoMutations(client);
      loseOffline(client);
      await act(async () => {
        onlineManager.setOnline(true);
        await sleep();
      });
      expect(sent.count).toBe(0);
    },
  );
});

describe("#506 AC-2 S-29 の喪失の後に届く成功の本文（K7）", () => {
  it("#506 AC-2 K7・C3: 喪失の後に届いた成功の本文は、MutationCache に一度も入らない", async () => {
    respondReviewCaseRequests([target]);
    const held = gate();
    const sent = posts(approvePath, async () => {
      await held.promise;
      return approved();
    });
    const { user, client, session } = await open();
    const data = watchMutationData(client);
    await submitApprove(user, await openApprove(user));
    await waitFor(() => expect(sent.count).toBe(1));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await answer(held.release);
    await waitForNoMutations(client);
    expect(data()).not.toContain("QZA-");
  });
});
