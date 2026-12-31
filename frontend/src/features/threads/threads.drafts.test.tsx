// #137 AC-1（1-4 AC-3・1-1 AC-4）: スレッドの返信の入力欄の下書き（端末への一時保存）と、画面を離れる前の確認。API は MSW。データは架空。
// 契約（実装前の仮置き。計画 plan-137 の「9. 画面」と改訂1の重大2。実装者へ）：
//   返信の入力欄（MessageComposer を使い回す）は、scope `thread:<roomId>:<親ID>`（threadDraftScope。roomId は取得した親の roomId）で、
//   localStorage の "internal-system:draft:v1:<利用者ID>:thread:<部屋ID>:<親ID>" に {"body","updatedAt"} を保存する（部屋の入力欄のキーには書かない）。
//   入力欄は key=`${利用者ID ?? "anonymous"}:thread:${部屋ID}:${親ID}` で作り直し、同じ部屋のスレッドを ?thread= だけ替えても、前のスレッドの入力・下書きを持ち越さない。
//   送信の成功で、そのスレッドの下書きだけを消して空にする。変更があるまま別の画面へ移るときは、部屋の入力欄と同じ確認（LeaveGuardProvider）を出し、
//   「破棄して離れる」はそのスレッドの下書きだけを消す。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  Link,
  Route,
  RouterProvider,
  Routes,
} from "react-router";
import { http } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { holdResponse } from "../../test/leave-guard-harness";
import {
  ROOM_ID,
  message,
  reply,
  respondReplies,
  OTHER_AUTHOR,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import {
  CurrentUrl,
  SELF,
  newClient,
  renderInApp,
  respondSelf,
} from "../../test/thread-harness";
import { LeaveGuardProvider } from "../leave-guard";
import { ThreadPane, useThreadParam } from "./index";

const PARENT_A = message(1, {
  body: "[E2E_TEST]親A",
  author: OTHER_AUTHOR,
  replyCount: 1,
});
const PARENT_B = message(2, {
  body: "[E2E_TEST]親B",
  author: OTHER_AUTHOR,
  replyCount: 1,
});
const replyOf = (parent: typeof PARENT_A, n: number) =>
  reply(parent, n, {
    author: OTHER_AUTHOR,
    body: `[E2E_TEST]親${parent.body?.slice(-1)}への返信`,
  });

const keyOf = (
  parentId: string,
  roomId: string = ROOM_ID,
  userId: string = SELF.id,
) => `internal-system:draft:v1:${userId}:thread:${roomId}:${parentId}`;
const roomKey = () => `internal-system:draft:v1:${SELF.id}:room:${ROOM_ID}`;
const putDraft = (parentId: string, body: string) =>
  window.localStorage.setItem(
    keyOf(parentId),
    JSON.stringify({ body, updatedAt: Date.now() }),
  );
const savedBody = (parentId: string): string | null => {
  const raw = window.localStorage.getItem(keyOf(parentId));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && "body" in parsed
    ? String(parsed.body)
    : null;
};

const pane = () => screen.getByRole("region", { name: "スレッド" });
const box = () =>
  within(pane()).getByRole<HTMLTextAreaElement>("textbox", { name: "返信" });
const send = () => within(pane()).getByRole("button", { name: "送信" });
const ready = () => within(pane()).findByRole("log", { name: "返信一覧" });

/** ?thread= の親 ID のスレッドを開く（アプリの ChannelDetailView と同じ使い方）。リンクで ?thread= だけを替えられる */
function ParamPane() {
  const { parentMessageId } = useThreadParam();
  return (
    <>
      <nav aria-label="テストのメニュー">
        <Link to={`?thread=${PARENT_A.id}`}>スレッドA</Link>
        <Link to={`?thread=${PARENT_B.id}`}>スレッドB</Link>
      </nav>
      {parentMessageId !== null && (
        <ThreadPane parentMessageId={parentMessageId} />
      )}
    </>
  );
}

function worlds() {
  const a = respondReplies({
    parent: PARENT_A,
    replies: [replyOf(PARENT_A, 1)],
  });
  const b = respondReplies({
    parent: PARENT_B,
    replies: [replyOf(PARENT_B, 2)],
  });
  return { a, b };
}

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
});

describe("#137 AC-1（1-4 AC-3・1-1 AC-4）返信の下書き", () => {
  it("#137 AC-1: 入力すると scope thread:<部屋ID>:<親ID> のキーに保存し、部屋の入力欄のキーには書かない", async () => {
    worlds();
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]書きかけの返信");
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]書きかけの返信");
    expect(
      JSON.parse(window.localStorage.getItem(keyOf(PARENT_A.id)) ?? "{}"),
    ).toEqual({
      body: "[E2E_TEST]書きかけの返信",
      updatedAt: expect.any(Number),
    });
    expect(window.localStorage.getItem(roomKey())).toBeNull();
    expect(window.localStorage.length).toBe(1);
  });

  it("#137 AC-1: 閉じて開き直す（作り直す）と、下書きが戻る", async () => {
    worlds();
    const first = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await first.user.type(box(), "[[E2E_TEST]戻る下書き");
    first.unmount();

    renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    expect(box().value).toBe("[E2E_TEST]戻る下書き");
  });

  it("#137 AC-1: 送信に成功すると、そのスレッドの下書きを消して空にし、作り直しても戻らない", async () => {
    const { a } = worlds();
    putDraft(PARENT_A.id, "[E2E_TEST]送る下書き");
    const first = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    expect(box().value).toBe("[E2E_TEST]送る下書き");
    await first.user.click(send());
    await waitFor(() => expect(a.posts).toEqual(["[E2E_TEST]送る下書き"]));
    await waitFor(() => expect(box().value).toBe(""));
    expect(window.localStorage.getItem(keyOf(PARENT_A.id))).toBeNull();
    first.unmount();

    renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    expect(box().value).toBe("");
  });

  it("#137 AC-1: 送信に失敗したときは、下書きを残す", async () => {
    const { a } = worlds();
    a.failNextPost = { status: 500, code: "INTERNAL" };
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]失敗しても残る");
    await user.click(send());
    await within(pane()).findByRole("alert");
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]失敗しても残る");
  });

  it("#137 AC-1: 別の利用者の同じスレッドの下書きは、復元しない", async () => {
    worlds();
    window.localStorage.setItem(
      keyOf(PARENT_A.id, ROOM_ID, "01JTESTUSER000000000000099"),
      JSON.stringify({ body: "[E2E_TEST]他人の下書き", updatedAt: Date.now() }),
    );
    renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    expect(box().value).toBe("");
  });
});

describe("#137 AC-1 同じ部屋のスレッド A・B を ?thread= だけ替える（改訂1の重大2）", () => {
  it("#137 AC-1: A・B に別の下書きを保存し、?thread= だけを替えて往復しても混ざらない", async () => {
    worlds();
    putDraft(PARENT_A.id, "[E2E_TEST]Aの下書き");
    putDraft(PARENT_B.id, "[E2E_TEST]Bの下書き");
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    expect(box().value).toBe("[E2E_TEST]Aの下書き");

    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe("[E2E_TEST]Bの下書き"));
    await user.click(screen.getByRole("link", { name: "スレッドA" }));
    await waitFor(() => expect(box().value).toBe("[E2E_TEST]Aの下書き"));
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe("[E2E_TEST]Bの下書き"));

    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]Aの下書き");
    expect(savedBody(PARENT_B.id)).toBe("[E2E_TEST]Bの下書き");
  });

  it("#137 AC-1: A で入力した本文は、B に切り替えても B の下書きへ書かれず、B の入力欄は空で始まる", async () => {
    worlds();
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]Aの入力");
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe(""));
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]Aの入力");
    expect(window.localStorage.getItem(keyOf(PARENT_B.id))).toBeNull();
    // B で入力しても、B のキーだけに書く
    await user.type(box(), "[[E2E_TEST]Bの入力");
    expect(savedBody(PARENT_B.id)).toBe("[E2E_TEST]Bの入力");
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]Aの入力");
  });

  it("#137 AC-1: A の入力のまま B へ切り替えて送っても、A の本文は B に送られない（B の入力欄の内容だけが B に送られる）", async () => {
    const { a, b } = worlds();
    putDraft(PARENT_B.id, "[E2E_TEST]Bの下書き");
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]Aの入力");
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe("[E2E_TEST]Bの下書き"));
    await user.click(send());
    await waitFor(() => expect(b.posts).toEqual(["[E2E_TEST]Bの下書き"]));
    expect(a.posts).toEqual([]);
    // 送信・破棄は、対象のスレッド（B）の下書きだけに作用する。A の下書きは残る
    expect(window.localStorage.getItem(keyOf(PARENT_B.id))).toBeNull();
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]Aの入力");
  });

  it("#137 AC-1: B の下書きがないとき、A の入力のまま B で送信を押しても（空白だけ・空は送れず）A の本文は送られない", async () => {
    const { a, b } = worlds();
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]Aの入力");
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe(""));
    await user.click(send());
    await waitFor(() =>
      expect(box().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(b.posts).toEqual([]);
    expect(a.posts).toEqual([]);
  });
});

describe("#137 AC-1 変更があるまま別の画面へ移ると確認が出る", () => {
  const DIALOG_NAME = /入力した内容は失われます/;

  function renderGuarded() {
    const client: QueryClient = newClient();
    const router = createMemoryRouter(
      [
        {
          path: "*",
          element: (
            <LeaveGuardProvider>
              <Routes>
                <Route
                  path="/channels/room"
                  element={
                    <>
                      <nav aria-label="テストのメニュー">
                        <Link to="/other">別の画面</Link>
                      </nav>
                      <ParamPane />
                    </>
                  }
                />
                <Route path="/other" element={<p>別の画面です</p>} />
              </Routes>
              <CurrentUrl />
            </LeaveGuardProvider>
          ),
        },
      ],
      { initialEntries: [`/channels/room?thread=${PARENT_A.id}`] },
    );
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return { user };
  }

  it("#137 AC-1: 変更があるときにリンクで別の画面へ移ろうとすると、移らずに確認を出し、「編集を続ける」で本文と下書きが残る", async () => {
    worlds();
    const { user } = renderGuarded();
    await ready();
    await user.type(box(), "[[E2E_TEST]書きかけ");
    await user.click(screen.getByRole("link", { name: "別の画面" }));
    expect(
      await screen.findByRole("dialog", { name: DIALOG_NAME }),
    ).toBeTruthy();
    expect(screen.getByTestId("url").textContent).toBe(
      `/channels/room?thread=${PARENT_A.id}`,
    );
    await user.click(screen.getByRole("button", { name: "編集を続ける" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG_NAME })).toBeNull(),
    );
    expect(box().value).toBe("[E2E_TEST]書きかけ");
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]書きかけ");
  });

  it("#137 AC-1: 「破棄して離れる」は、このスレッドの下書きだけを消して移る（別のスレッドの下書きは残す）", async () => {
    worlds();
    putDraft(PARENT_B.id, "[E2E_TEST]Bの下書き");
    const { user } = renderGuarded();
    await ready();
    await user.type(box(), "[[E2E_TEST]Aの書きかけ");
    await user.click(screen.getByRole("link", { name: "別の画面" }));
    await user.click(
      await screen.findByRole("button", { name: "破棄して離れる" }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("url").textContent).toBe("/other"),
    );
    expect(window.localStorage.getItem(keyOf(PARENT_A.id))).toBeNull();
    expect(savedBody(PARENT_B.id)).toBe("[E2E_TEST]Bの下書き");
  });

  it("#137 AC-1: 変更がない（復元しただけ・入力なし）ときは、確認を出さずに移れる", async () => {
    worlds();
    putDraft(PARENT_A.id, "[E2E_TEST]復元しただけ");
    const { user } = renderGuarded();
    await ready();
    expect(box().value).toBe("[E2E_TEST]復元しただけ");
    await user.click(screen.getByRole("link", { name: "別の画面" }));
    await waitFor(() =>
      expect(screen.getByTestId("url").textContent).toBe("/other"),
    );
    expect(screen.queryByRole("dialog", { name: DIALOG_NAME })).toBeNull();
    await act(async () => {});
  });
});

// #556（計画 第3版 第1節の D1・重大7、第5節「返信先の切り替えと書き足し」）：返信の欄でも、送信の成功で別のタブの書きかけを消さず、
// 応答を待つ間に書き足した分を残す。別のタブの保存は、端末の値を直接書き換えて見立てる（スレッドの欄は1つの画面に1つのため）。
// 応答を止める時は、その親への POST だけを止め、返したら状態つきの応答（respondReplies）へ回す。データは架空。
function holdReplyPosts(parentId: string) {
  const gate = holdResponse();
  let started = 0;
  server.use(
    http.post("/api/messages/:messageId/replies", async ({ params }) => {
      if (params.messageId !== parentId) return undefined;
      started += 1;
      await gate.promise;
      return undefined;
    }),
  );
  return { release: gate.resolve, started: () => started };
}

describe("#556 返信の欄：送信の成功で、別のタブの書きかけと書き足しを消さない", () => {
  it("#556 D1（返信）: 送信に成功しても、後から別のタブが保存した返信の書きかけは端末に残る", async () => {
    const { a } = worlds();
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]556送る返信");
    putDraft(PARENT_A.id, "[E2E_TEST]556別のタブの返信");
    await user.click(send());
    await waitFor(() => expect(a.posts).toEqual(["[E2E_TEST]556送る返信"]));
    await waitFor(() => expect(box().value).toBe(""));
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]556別のタブの返信");
  });

  it("#556 重大7（返信）: 応答を待つ間に書き足して成功したら、入力欄にも端末にも送った部分と書き足しが残る", async () => {
    const { a } = worlds();
    const held = holdReplyPosts(PARENT_A.id);
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]556送る返信");
    await user.click(send());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(box(), "の書き足し");
    held.release();
    await waitFor(() => expect(a.posts).toEqual(["[E2E_TEST]556送る返信"]));
    await waitFor(() =>
      expect(
        within(pane()).getByRole("button", { name: "送信" }),
      ).toHaveProperty("disabled", false),
    );
    expect(box().value).toBe("[E2E_TEST]556送る返信の書き足し");
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]556送る返信の書き足し");
  });

  it("#556 返信先の切り替え: A で送って待つ間に書き足し、B へ切り替えた後に A の応答が成功しても、A の書き足しは端末に残り、A に戻ると復元する", async () => {
    const { a } = worlds();
    const held = holdReplyPosts(PARENT_A.id);
    const { user, client } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]556Aへ送る返信");
    await user.click(send());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.type(box(), "の書き足し");
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe(""));
    await user.type(box(), "[[E2E_TEST]556Bの入力");
    held.release();
    await waitFor(() => expect(a.posts).toEqual(["[E2E_TEST]556Aへ送る返信"]));
    // A の返信の送信の記録が成功で終わるのを待ち、成功の後の処理（mutateAsync の後ろ）まで流す。時間を決めて待つのではない
    // （既読などほかの記録も成功するので、送った本文で絞る）
    await waitFor(() =>
      expect(
        client
          .getMutationCache()
          .getAll()
          .filter((mutation) => {
            const sentInput = mutation.state.variables;
            const sentBody =
              typeof sentInput === "string"
                ? sentInput
                : typeof sentInput === "object" &&
                    sentInput !== null &&
                    "body" in sentInput
                  ? sentInput.body
                  : undefined;
            return (
              mutation.state.status === "success" &&
              sentBody === "[E2E_TEST]556Aへ送る返信"
            );
          }),
      ).toHaveLength(1),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(savedBody(PARENT_A.id)).toBe("[E2E_TEST]556Aへ送る返信の書き足し");
    expect(savedBody(PARENT_B.id)).toBe("[E2E_TEST]556Bの入力");
    await user.click(screen.getByRole("link", { name: "スレッドA" }));
    await waitFor(() =>
      expect(box().value).toBe("[E2E_TEST]556Aへ送る返信の書き足し"),
    );
  });

  it("#556 返信先の切り替え（対照）: A で送って書き足さずに B へ切り替え、A の応答が成功したら、A の下書きだけを消し、B の入力は残す（今と同じ）", async () => {
    const { a } = worlds();
    const held = holdReplyPosts(PARENT_A.id);
    const { user } = renderInApp(<ParamPane />, {
      path: `/channels/room?thread=${PARENT_A.id}`,
    });
    await ready();
    await user.type(box(), "[[E2E_TEST]556Aへ送る返信");
    await user.click(send());
    await waitFor(() => expect(held.started()).toBe(1));
    await user.click(screen.getByRole("link", { name: "スレッドB" }));
    await waitFor(() => expect(box().value).toBe(""));
    await user.type(box(), "[[E2E_TEST]556Bの入力");
    held.release();
    await waitFor(() => expect(a.posts).toEqual(["[E2E_TEST]556Aへ送る返信"]));
    await waitFor(() =>
      expect(window.localStorage.getItem(keyOf(PARENT_A.id))).toBeNull(),
    );
    expect(savedBody(PARENT_B.id)).toBe("[E2E_TEST]556Bの入力");
    expect(box().value).toBe("[E2E_TEST]556Bの入力");
  });
});
