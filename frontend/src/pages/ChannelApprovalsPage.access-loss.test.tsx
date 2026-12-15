// #506 AC-1・AC-2・AC-3（506-b。F-9〜F-13。C-240 の 5、C-220）：S-11 の資格喪失を、App を通して確かめる。
// 画面全体の喪失（権限 ID が無い・一覧の 403）はホームへ、対象の喪失（決裁の 404）は名前の無い文で画面に残り、
// 資格が残る 403（自分の申請）は今のまま。テスト名の W・K は、書き込みの表・キャッシュの表の行。データは架空。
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
import { ChannelRequestAccessGuard } from "../features/channel-requests";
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
  respondReauthOk,
  respondReviewRequests,
  reviewRequest,
} from "../test/channel-request-handlers";
import { TEST_PASSWORD } from "../test/auth-handlers";
import { server } from "../test/server";

const LOST =
  "チャンネル作成を承認する権限がなくなったため、ホームに移りました。";
const NAME = "[UNIT_TEST_506]対象の申請";
const OTHER = "[UNIT_TEST_506]別の申請";
const REASON = "[UNIT_TEST_506]却下の理由の本文";
const target = reviewRequest("1", { name: NAME });
const other = reviewRequest("2", { name: OTHER });

const approvePath = `/api/channel-requests/${target.id}/approve`;
const rejectPath = `/api/channel-requests/${target.id}/reject`;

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

async function open(fresh = true) {
  const session = approvalSession(APPROVE_PERMISSION, fresh);
  const rendered = renderApp("/channel-approvals");
  await screen.findByRole("button", { name: APPROVE_BUTTON });
  return { ...rendered, session };
}

/** POST を受けた数。respond を省くと、決裁の成功を返す */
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
    channelId: "01JTESTCHREQNEWROOM000001",
    roomId: "01JTESTCHREQNEWROOM000001",
  });
const rejected = () =>
  HttpResponse.json({
    requestId: target.id,
    status: "rejected",
    reason: REASON,
  });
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

const reviewQueries = (client: AppRender["client"]) =>
  client.getQueryCache().findAll({ queryKey: ["channel-requests", "review"] });

/** 別の経路（セッションの取り直し）で、画面全体の喪失を確定する */
async function loseBySession(
  client: AppRender["client"],
  session: ReturnType<typeof approvalSession>,
) {
  session.permissions = [];
  await act(() => client.refetchQueries({ queryKey: authKeys.session }));
}
/** 通信が切れている間は取り直せないので、セッションの中身を差し替えて確定する */
function loseOffline(client: AppRender["client"]) {
  act(() => {
    client.setQueryData(authKeys.session, (session: object) => ({
      ...session,
      permissions: [],
    }));
  });
}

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

/** 再認証のダイアログで送る（応答は hold が解かれるまで返さない） */
function holdReauth() {
  const held = gate();
  const state = { count: 0, release: held.release };
  server.use(
    http.post("/api/auth/reauthenticate", async () => {
      state.count += 1;
      await held.promise;
      return HttpResponse.json({
        reauthenticatedAt: new Date().toISOString(),
      });
    }),
  );
  return state;
}
async function sendPassword(user: AppRender["user"]) {
  const dialog = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(dialog).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(dialog).getByRole("button", { name: "再認証" }));
}

const expectNoContent = (client: AppRender["client"]) => {
  expect(screen.queryByText(NAME)).toBeNull();
  expect(screen.queryByDisplayValue(REASON)).toBeNull();
  expect(cachedData(client)).not.toContain(NAME);
};

describe("#506 AC-1 S-11 の画面全体の喪失", () => {
  it("#506 AC-1・AC-2 F-9・K1: 一覧の取り直しが403なら、申請と理由の入力を消してホームへ移り、審査一覧のキャッシュだけを捨てる", async () => {
    let calls = 0;
    server.use(
      http.get("/api/channel-requests", () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json({ items: [target], nextCursor: null })
          : forbidden();
      }),
    );
    const { user, client } = await open();
    const mine = { pages: [{ items: [], nextCursor: null }], pageParams: [] };
    client.setQueryData(["channel-requests", "mine"], mine);
    await openReason(user);
    await act(() =>
      client.refetchQueries({ queryKey: ["channel-requests", "review"] }),
    );
    await expectHomeWithNotice(LOST);
    await waitFor(() => expect(reviewQueries(client)).toHaveLength(0));
    expectNoContent(client);
    expect(client.getQueryData(["channel-requests", "mine"])).toEqual(mine);
  });

  it("#506 AC-1・AC-2 F-10・W10: 理由の入力中にセッションから権限が消えたら、ホームへ移り、何も送らない", async () => {
    const { sent } = respondReviewRequests([target]);
    const { user, client, session } = await open();
    await openReason(user);
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    expectNoContent(client);
    expect(sent).toHaveLength(0);
    await waitForNoMutations(client);
  });

  it("#506 AC-2 K1: 取り消した古い一覧の取得は通信を止め、遅い200は画面にもキャッシュにも入らない", async () => {
    let calls = 0;
    let signal: AbortSignal | undefined;
    const held = gate();
    server.use(
      http.get("/api/channel-requests", async ({ request }) => {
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
      void client.refetchQueries({ queryKey: ["channel-requests", "review"] });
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

  it("#506 AC-2 K1: 取り消した古い一覧の取得の遅い401は、ログイン画面への移動を起こさない", async () => {
    let calls = 0;
    const held = gate();
    server.use(
      http.get("/api/channel-requests", async () => {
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
      void client.refetchQueries({ queryKey: ["channel-requests", "review"] });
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

describe("#506 AC-2 S-11 の画面を離れた後の中身（K1・K6）", () => {
  it("#506 AC-2 K1: 画面を離れたら、審査一覧の中身をキャッシュに残さない", async () => {
    respondReviewRequests([target]);
    const { user, client } = await open();
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    await waitFor(() => expect(reviewQueries(client)).toHaveLength(0));
    expectNoContent(client);
  });

  it("#506 AC-2 K1（e）: 画面に出さない余分な項目は、キャッシュに入らない", async () => {
    server.use(
      http.get("/api/channel-requests", () =>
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
    respondReviewRequests([target]);
    const { user, client } = await open();
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    await waitFor(() =>
      expect(mutationVariables(client)).not.toContain(REASON),
    );
    await waitForNoMutations(client);
  });
});

describe("#506 AC-2 S-11 の承認の途中の喪失", () => {
  it("#506 AC-2 F-12・W1: 再認証の応答を待つ間に喪失したら、再認証を閉じ、承認を送らない", async () => {
    respondReviewRequests([target]);
    const sent = posts(approvePath, approved);
    const reauth = holdReauth();
    const { user, client, session } = await open(false);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await sendPassword(user);
    await waitFor(() => expect(reauth.count).toBe(1));
    await loseBySession(client, session);
    await act(async () => {
      reauth.release();
      await sleep();
    });
    await expectHomeWithNotice(LOST);
    expect(sent.count).toBe(0);
    await waitForNoMutations(client);
  });

  it("#506 AC-2 F-12・W2: 通信の復帰を待つ承認は、喪失で取り消して、復帰しても送らない", async () => {
    respondReviewRequests([target]);
    const sent = posts(approvePath, approved);
    const { user, client } = await open();
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(client.isMutating()).toBe(1));
    loseOffline(client);
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe("/"),
    );
    // 復帰を待たずに、未発行の書き込みを決着させて除く
    await waitForNoMutations(client);
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.count).toBe(0);
  });

  it("#506 AC-2 F-12・W2: 通信の復帰を待つ間に画面を離れた承認は、復帰しても送らない", async () => {
    respondReviewRequests([target]);
    const sent = posts(approvePath, approved);
    const { user, client } = await open();
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(client.isMutating()).toBe(1));
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    await waitForNoMutations(client);
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.count).toBe(0);
  });

  it("#506 AC-2 F-13・W3: 送信中の喪失の後に成功が届いても、表示せず、書き込みの変数も残さない", async () => {
    respondReviewRequests([target]);
    const held = gate();
    const sent = posts(approvePath, async () => {
      await held.promise;
      return approved();
    });
    const { user, client, session } = await open();
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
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
});

describe("#506 AC-2 S-11 の却下の途中の喪失", () => {
  it("#506 AC-2 F-12・W8: 却下の前の再認証を待つ間に喪失したら、理由の入力を出さず、何も送らない", async () => {
    respondReviewRequests([target]);
    const sent = posts(rejectPath, rejected);
    const reauth = holdReauth();
    const { user, client, session } = await open(false);
    await user.click(screen.getByRole("button", { name: REJECT_BUTTON }));
    await sendPassword(user);
    await waitFor(() => expect(reauth.count).toBe(1));
    await loseBySession(client, session);
    await act(async () => {
      reauth.release();
      await sleep();
    });
    await expectHomeWithNotice(LOST);
    expect(screen.queryByRole("dialog", { name: "却下の理由" })).toBeNull();
    expect(sent.count).toBe(0);
    await waitForNoMutations(client);
  });

  it("#506 AC-2 W9: 通信の復帰を待つ再認証の確認は、喪失で取り消し、復帰しても再認証も理由の入力も出さない", async () => {
    respondReviewRequests([target]);
    const reauth = respondReauthOk();
    const { user, client } = await open(false);
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("button", { name: REJECT_BUTTON }));
    await waitFor(() => expect(client.isMutating()).toBe(1));
    loseOffline(client);
    await waitForNoMutations(client);
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reauth.calls()).toBe(0);
  });

  it("#506 AC-2 F-12・W11: 却下の送信の再認証を待つ間に喪失したら、却下を送らず、理由を残さない", async () => {
    respondReviewRequests([target]);
    const sent = posts(rejectPath, rejected);
    const reauth = holdReauth();
    const { user, client, session } = await open();
    const dialog = await openReason(user);
    // 理由を入力している間に、再認証の有効期間が切れた
    session.reauthenticatedAt = null;
    act(() => {
      client.setQueryData(authKeys.session, (current: object) => ({
        ...current,
        reauthenticatedAt: null,
      }));
    });
    await submitReason(user, dialog);
    await sendPassword(user);
    await waitFor(() => expect(reauth.count).toBe(1));
    await loseBySession(client, session);
    await act(async () => {
      reauth.release();
      await sleep();
    });
    await expectHomeWithNotice(LOST);
    expect(sent.count).toBe(0);
    await waitForNoMutations(client);
    expectNoContent(client);
  });

  it("#506 AC-2 W12: 通信の復帰を待つ却下は、喪失で取り消して、理由ごと捨てる", async () => {
    respondReviewRequests([target]);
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

  it("#506 AC-2 F-13・W13: 却下の送信中の喪失の後に成功が届いても、表示せず、理由を残さない", async () => {
    respondReviewRequests([target]);
    const held = gate();
    const sent = posts(rejectPath, async () => {
      await held.promise;
      return rejected();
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
    expectNoContent(client);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#506 AC-2 W16: 理由の入力を閉じた（画面を離れた）後は、通信が戻っても却下を送らない", async () => {
    respondReviewRequests([target]);
    const sent = posts(rejectPath, rejected);
    const { user, client } = await open();
    const dialog = await openReason(user);
    onlineManager.setOnline(false);
    await submitReason(user, dialog);
    await waitFor(() => expect(client.isMutating()).toBe(1));
    await user.click(screen.getAllByRole("link", { name: "ホーム" })[0]!);
    // このテストの描画には離脱の確認の提供元が無いため、そのまま移る
    await waitFor(() =>
      expect(screen.getByTestId("path").textContent).toBe("/"),
    );
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    expect(sent.count).toBe(0);
    await waitForNoMutations(client);
  });
});

describe("#506 AC-3 S-11 の決裁の拒否（F-11）", () => {
  it("#506 AC-1・AC-2 W5: 承認の403で権限IDが無ければ、ホームへ移る（承認は1回）", async () => {
    respondReviewRequests([target]);
    const { user, client, session } = await open();
    const sent = posts(approvePath, () => {
      session.permissions = [];
      return forbidden();
    });
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await expectHomeWithNotice(LOST);
    expect(sent.count).toBe(1);
    expectNoContent(client);
    await waitForNoMutations(client);
  });

  it("#506 AC-3 W6（C-220）: 承認の403でも権限IDが残れば（自分の申請）、今のまま文を出し、確かめは1回", async () => {
    respondReviewRequests([target]);
    const { user, session } = await open();
    const sent = posts(approvePath, forbidden);
    const before = session.sessions;
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "この申請は承認・却下できません",
    );
    await waitFor(() => expect(session.sessions).toBe(before + 1));
    expect(sent.count).toBe(1);
    expect(screen.getByTestId("path").textContent).toBe("/channel-approvals");
    expect(screen.getByRole("button", { name: APPROVE_BUTTON })).toBeTruthy();
  });

  it("#506 AC-1・AC-2 W15: 却下の403で権限IDが無ければ、ホームへ移り、理由を残さない", async () => {
    respondReviewRequests([target]);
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

  it("#506 AC-3 W7: 再認証の期限切れ（403 REAUTH_REQUIRED）は喪失にせず、確かめも取らない", async () => {
    respondReviewRequests([target]);
    const { user, session } = await open();
    posts(approvePath, () =>
      HttpResponse.json(
        { code: "REAUTH_REQUIRED", message: "再認証してください" },
        { status: 403 },
      ),
    );
    const before = session.sessions;
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "再認証の有効期間が切れました",
    );
    await act(sleep);
    expect(session.sessions).toBe(before);
    expect(screen.getByTestId("path").textContent).toBe("/channel-approvals");
  });
});

/** 決裁の404の後の一覧の応答を保留できる、審査一覧の準備 */
function afterNotFound(
  next: () => Response = () =>
    HttpResponse.json({ items: [other], nextCursor: null }),
) {
  const held = gate();
  const state = { calls: 0, release: held.release };
  server.use(
    http.get("/api/channel-requests", async () => {
      state.calls += 1;
      if (state.calls === 1)
        return HttpResponse.json({ items: [target, other], nextCursor: null });
      await held.promise;
      return next();
    }),
  );
  return state;
}

describe("#506 AC-1 S-11 の対象の喪失（決裁の404）", () => {
  it("#506 AC-1・AC-2 F-11・W4・K1: 承認の404は、名前の無い文を出し、行を捨てて一覧を取り直し、画面に残る", async () => {
    const list = afterNotFound();
    const { user, client } = await open();
    posts(approvePath, notFound);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    // 取り直しが届く前から、対象の行も中身も残さない
    await waitFor(() => expect(list.calls).toBeGreaterThanOrEqual(2));
    expect(screen.queryByText(NAME)).toBeNull();
    expect(cachedData(client)).not.toContain(NAME);
    expect(screen.queryByText("申請が見つかりません")).toBeNull();
    await act(async () => {
      list.release();
      await sleep();
    });
    expect(await screen.findByText(OTHER)).toBeTruthy();
    expect(screen.getByTestId("path").textContent).toBe("/channel-approvals");
    expect(screen.getByText(TARGET_LOST)).toBeTruthy();
    await waitForNoMutations(client);
  });

  it("#506 AC-2 W4・K1: 取り直しが失敗しても、捨てた対象の名前を出さない", async () => {
    const list = afterNotFound(() =>
      HttpResponse.json(
        { code: "INTERNAL_ERROR", message: "失敗しました" },
        { status: 500 },
      ),
    );
    const { user, client } = await open();
    posts(approvePath, notFound);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(list.calls).toBeGreaterThanOrEqual(2));
    await act(async () => {
      list.release();
      await sleep();
    });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "失敗しました",
    );
    expect(screen.queryByText(NAME)).toBeNull();
    expect(cachedData(client)).not.toContain(NAME);
  });

  it("#506 AC-1・AC-2 F-11・W14: 却下の404は、理由のダイアログと入力を捨て、名前の無い文を出し、理由を残さない", async () => {
    const list = afterNotFound();
    const { user, client } = await open();
    posts(rejectPath, notFound);
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    // 取り直しを待たずに、ダイアログ・入力・理由を捨てる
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
    expect(screen.getByTestId("path").textContent).toBe("/channel-approvals");
  });

  it("#506 AC-2 K2: 状態を切り替えている間の仮の一覧にも、失った対象の行を出さない", async () => {
    const held = gate();
    server.use(
      http.get("/api/channel-requests", async ({ request }) => {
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
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    await act(sleep);
    expect(screen.queryByText(NAME)).toBeNull();
    await act(async () => {
      held.release();
      await sleep();
    });
    expect(screen.queryByText(NAME)).toBeNull();
  });

  it("#506 AC-1 K4: 対象の喪失でも、本人の申請の一覧は残す", async () => {
    afterNotFound();
    const { user, client } = await open();
    const mine = { pages: [{ items: [], nextCursor: null }], pageParams: [] };
    client.setQueryData(["channel-requests", "mine"], mine);
    posts(approvePath, notFound);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    expect(client.getQueryData(["channel-requests", "mine"])).toBeDefined();
  });
});

const writeKey = ["channel-requests", "write", SHELL_USER.id];
const writes = (client: AppRender["client"]) =>
  client.getMutationCache().findAll({ mutationKey: writeKey });

describe("#506 AC-2 S-11 の守りが捨てるもの（K1・K6）", () => {
  it("#506 AC-2 K1・K6: 喪失で、表示していない状態の審査一覧と決裁の書き込みも捨て、ほかの書き込みは残す", async () => {
    respondReviewRequests([target]);
    const { client, session } = await open();
    client.setQueryData(["channel-requests", "review", "approved"], {
      pages: [{ items: [target], nextCursor: null }],
      pageParams: [],
    });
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
    expect(writes(client)).toHaveLength(0);
    expect(
      client.getMutationCache().findAll({ mutationKey: ["unit-test-other"] }),
    ).toHaveLength(1);
  });

  it("#506 AC-2: 資格の拒否の印がある間は中身を出さず、確かめ直しのボタンと確認中の文を出す", async () => {
    server.use(http.get("/api/auth/session", () => new Promise(() => {})));
    const client = new QueryClient();
    client.setQueryData(authKeys.session, {
      user: SHELL_USER,
      permissions: [APPROVE_PERMISSION],
      mustChangePassword: false,
      reauthenticatedAt: null,
    });
    client.setQueryData(
      ["management-access", "channelRequestReview", SHELL_USER.id],
      false,
    );
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ChannelRequestAccessGuard fallback={null}>
            <p>{NAME}</p>
          </ChannelRequestAccessGuard>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    act(() => {
      screen
        .getByRole("button", {
          name: "チャンネル作成を承認する権限をもう一度確認する",
        })
        .click();
    });
    expect((await screen.findByRole("status")).textContent).toBe(
      "チャンネル作成を承認する権限を確認しています",
    );
    expect(screen.queryByText(NAME)).toBeNull();
  });

  it("#506: セッションが確かめられるまでは、中身を出さずに確認中と出す", () => {
    server.use(http.get("/api/auth/session", () => new Promise(() => {})));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ChannelRequestAccessGuard fallback={null}>
            <p>{NAME}</p>
          </ChannelRequestAccessGuard>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole("status").textContent).toBe("確認中です");
    expect(screen.queryByText(NAME)).toBeNull();
  });
});

describe("#506 AC-3 S-11 の今までの操作（守りを足しても変えない）", () => {
  it("#506 AC-3: 続きがあれば次のページを読み、無くなればボタンを出さない", async () => {
    server.use(
      http.get("/api/channel-requests", ({ request }) =>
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

  it("#506 AC-3: 再認証を中止すると、送っていないことを伝え、次の操作で文を消す", async () => {
    respondReviewRequests([target]);
    const sent = posts(rejectPath, rejected);
    const { user } = await open(false);
    await user.click(screen.getByRole("button", { name: REJECT_BUTTON }));
    const dialog = await screen.findByRole("dialog", { name: "再認証" });
    expect(dialog.textContent).toContain("チャンネル作成の却下");
    await user.click(
      within(dialog).getByRole("button", { name: "キャンセル" }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "再認証が完了しなかったため、操作は実行していません",
    );
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    expect(
      (await screen.findByRole("dialog", { name: "再認証" })).textContent,
    ).toContain("チャンネル作成の承認");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent.count).toBe(0);
  });

  it("#506 AC-3: 失敗の文は、次の操作を始めると消える", async () => {
    respondReviewRequests([target]);
    const { user } = await open();
    const held = gate();
    let count = 0;
    server.use(
      http.post(approvePath, async () => {
        count += 1;
        if (count === 1)
          return HttpResponse.json(
            { code: "INTERNAL_ERROR", message: "失敗しました" },
            { status: 500 },
          );
        await held.promise;
        return approved();
      }),
    );
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    held.release();
  });

  it("#506 AC-2 K6: 送信中の決裁は、利用者ごとの書き込みのキーを持つ", async () => {
    respondReviewRequests([target]);
    const held = gate();
    posts(approvePath, async () => {
      await held.promise;
      return approved();
    });
    const { user, client } = await open();
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(writes(client)).toHaveLength(1));
    held.release();
  });

  it.each([
    { kind: "承認", channels: true },
    { kind: "却下", channels: false },
  ])(
    "#506 AC-3: $kindの成功で取り直すチャンネルの一覧は今までどおりで、関係の無いキャッシュは無効にしない",
    async ({ kind, channels }) => {
      respondReviewRequests([target]);
      const { user, client } = await open();
      client.setQueryData(["channels", "unit-test"], []);
      client.setQueryData(["unit-test-unrelated"], []);
      if (kind === "承認")
        await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
      else await submitReason(user, await openReason(user));
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: APPROVE_BUTTON }),
        ).toBeNull(),
      );
      expect(
        client.getQueryState(["channels", "unit-test"])?.isInvalidated,
      ).toBe(channels);
      expect(client.getQueryState(["unit-test-unrelated"])?.isInvalidated).toBe(
        false,
      );
    },
  );

  it.each([
    { label: "承認", name: `${OTHER}の申請を承認する` },
    { label: "却下", name: `${OTHER}の申請を却下する` },
  ])(
    "#506 AC-1: 対象の喪失の文は、はじめは出さず、次の$labelを始めると消える。取り直しは1回",
    async ({ name }) => {
      const list = afterNotFound();
      const { user } = await open();
      expect(screen.queryByText(TARGET_LOST)).toBeNull();
      posts(approvePath, notFound);
      await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
      expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
      await act(async () => {
        list.release();
        await sleep();
      });
      await screen.findByText(OTHER);
      expect(list.calls).toBe(2);
      posts(`/api/channel-requests/${other.id}/approve`, approved);
      await user.click(screen.getByRole("button", { name }));
      await waitFor(() => expect(screen.queryByText(TARGET_LOST)).toBeNull());
    },
  );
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
    http.get("/api/channel-requests", () =>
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

describe("#506 AC-1・AC-2 S-11 の離れた画面で送った決裁の 404（W17・W18）", () => {
  // 前の決裁の POST の間は、再認証の要る次の操作が始められない（理由の入力は作れない）
  it.each(["承認", "却下"] as const)(
    "#506 AC-2 W17: %sを送った後に開き直した画面で、申請の行と出ていた文を捨てて、名前の無い文を出す",
    async (kind) => {
      const list = removableList();
      const held = holdNotFound(kind === "承認" ? approvePath : rejectPath);
      const { user, client } = await open();
      if (kind === "承認")
        await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
      else await submitReason(user, await openReason(user));
      await waitFor(() => expect(held.count).toBe(1));
      await leaveAndReturn(user, "チャンネル承認");
      await user.click(
        await screen.findByRole("button", { name: REJECT_BUTTON }),
      );
      await screen.findByRole("alert");
      list.removed = true;
      await answer(held.release);
      expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() => expect(screen.queryByText(NAME)).toBeNull());
      expect(cachedData(client)).not.toContain(NAME);
      await waitFor(() =>
        expect(mutationVariables(client)).not.toContain(REASON),
      );
    },
  );

  it("#506 AC-2 W18: 開き直した画面で通信の復帰を待っている同じ申請の承認は、送らない", async () => {
    const list = removableList();
    const held = holdNotFound(approvePath);
    const { user, client } = await open();
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(held.count).toBe(1));
    await leaveAndReturn(user, "チャンネル承認");
    await screen.findByRole("button", { name: APPROVE_BUTTON });
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    list.removed = true;
    await answer(held.release);
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    await act(async () => {
      onlineManager.setOnline(true);
      await sleep();
    });
    await waitForNoMutations(client);
    expect(held.count).toBe(1);
  });
});

describe("#506 AC-1・AC-2 S-11 の前のセッションと、離れた後の 403（W20・W21）", () => {
  it("#506 AC-1 W20: 前のセッションの決裁の 404 は、入り直した画面の別の申請の理由と一覧を変えない", async () => {
    let reads = 0;
    server.use(
      http.get("/api/channel-requests", () => {
        reads += 1;
        return HttpResponse.json({ items: [target, other], nextCursor: null });
      }),
    );
    const held = holdNotFound(approvePath);
    const { user, client, session } = await open();
    await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
    await waitFor(() => expect(held.count).toBe(1));
    await signInAgain({ user, client }, "チャンネル承認");
    await user.click(
      await screen.findByRole("button", { name: `${OTHER}の申請を却下する` }),
    );
    const dialog = await screen.findByRole("dialog", { name: "却下の理由" });
    await user.type(
      within(dialog).getByRole("textbox", { name: /理由/ }),
      REASON.replace("[", "[["),
    );
    const before = { reads, sessions: session.sessions };
    await answer(held.release);
    expect(screen.queryByText(TARGET_LOST)).toBeNull();
    expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
    expect(screen.getByText(NAME)).toBeTruthy();
    expect({ reads, sessions: session.sessions }).toEqual(before);
  });

  it.each([
    { kept: false, label: "無ければ、中身を消してホームで知らせる" },
    { kept: true, label: "残れば、今の一覧のまま" },
  ])(
    "#506 AC-2 W21: 画面を離れた後に届く決裁の 403 は、開き直した画面で資格を確かめ直し、$label",
    async ({ kept }) => {
      let fail = false;
      server.use(
        http.get("/api/channel-requests", () =>
          fail
            ? HttpResponse.json(
                { code: "INTERNAL_ERROR", message: "失敗しました" },
                { status: 500 },
              )
            : HttpResponse.json({ items: [target], nextCursor: null }),
        ),
      );
      const held = gate();
      const sent = posts(approvePath, async () => {
        await held.promise;
        return forbidden();
      });
      const { user, client, session } = await open();
      await user.click(screen.getByRole("button", { name: APPROVE_BUTTON }));
      await waitFor(() => expect(sent.count).toBe(1));
      await leaveAndReturn(user, "チャンネル承認");
      await screen.findByRole("button", { name: APPROVE_BUTTON });
      const before = session.sessions;
      if (!kept) {
        fail = true;
        session.permissions = [];
      }
      await answer(held.release);
      if (kept) {
        await waitFor(() => expect(session.sessions).toBe(before + 1));
        expect(screen.getByText(NAME)).toBeTruthy();
      } else {
        await expectHomeWithNotice(LOST);
        expect(cachedData(client)).not.toContain(NAME);
      }
    },
  );
});

describe("#506 AC-3 S-11 の権限が残る個別の拒否（C-220。W19）", () => {
  it("#506 AC-3 W19: 却下の 403 で権限が残れば、ダイアログと理由を残して、文を出す", async () => {
    respondReviewRequests([target]);
    const { user, session } = await open();
    const sent = posts(rejectPath, forbidden);
    const before = session.sessions;
    const dialog = await openReason(user);
    await submitReason(user, dialog);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "この申請は承認・却下できません",
    );
    expect(session.sessions).toBe(before + 1);
    expect(within(dialog).getByDisplayValue(REASON)).toBeTruthy();
    expect(within(dialog).getByRole("alert")).toBeTruthy();
    expect(sent.count).toBe(1);
  });
});

describe("#506 AC-2 S-11 の喪失の後に届く成功の本文（K7）", () => {
  it("#506 AC-2 K7・W13: 喪失の後に届いた理由付きの成功は、MutationCache に一度も入らない", async () => {
    respondReviewRequests([target]);
    const held = gate();
    const sent = posts(rejectPath, async () => {
      await held.promise;
      return rejected();
    });
    const { user, client, session } = await open();
    const data = watchMutationData(client);
    await submitReason(user, await openReason(user));
    await waitFor(() => expect(sent.count).toBe(1));
    await loseBySession(client, session);
    await expectHomeWithNotice(LOST);
    await answer(held.release);
    await waitForNoMutations(client);
    expect(data()).not.toContain(REASON);
  });
});
