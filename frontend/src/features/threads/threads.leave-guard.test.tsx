import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { Link } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import {
  continueEditing,
  discardAndLeave,
  leaveDialogName,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import {
  message,
  reply as makeReply,
  respondReplies,
  ROOM_ID,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { respondSelf, SELF } from "../../test/thread-harness";
import { authKeys } from "../auth";
import { ThreadPane, useThreadParam } from "./index";

const a = message(1, { body: "[E2E_TEST]親A" });
const b = message(2, { body: "[E2E_TEST]親B" });
const draftKey = (parent: string) =>
  `internal-system:draft:v1:${SELF.id}:thread:${ROOM_ID}:${parent}`;
const pane = () => screen.getByRole("region", { name: "スレッド" });
const opener = (name: string) => screen.getByRole("link", { name });
const close = () =>
  within(pane()).getByRole("button", { name: "スレッドを閉じる" });
const reply = () => within(pane()).findByRole("textbox", { name: "返信" });

function Threads() {
  const { parentMessageId } = useThreadParam();
  return (
    <>
      <Link to={`?thread=${a.id}`}>スレッドA</Link>
      <Link to={`?thread=${b.id}`}>スレッドB</Link>
      {parentMessageId !== null && (
        <ThreadPane parentMessageId={parentMessageId} />
      )}
    </>
  );
}

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
  respondReplies({ parent: a, replies: [] });
  respondReplies({ parent: b, replies: [] });
});

it("#245 AC-4・AC-5 T-24: 返信を続けると閉じるボタンへ戻り、破棄すると開いたリンクへ戻る", async () => {
  const { user } = renderLeaveGuard(<Threads />);
  await user.click(opener("スレッドA"));
  await user.type(await reply(), "[[E2E_TEST]返信");
  await user.click(close());
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(close());
  expect(await reply()).toHaveProperty("value", "[E2E_TEST]返信");
  await user.click(close());
  await user.click(await discardAndLeave());
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull(),
  );
  expect(document.activeElement).toBe(opener("スレッドA"));
  expect(window.localStorage.getItem(draftKey(a.id))).toBeNull();
});

it("#245 AC-4 T-24b: 変更なしで切り替えた後に閉じると、現在のスレッドを開いたリンクへ戻る", async () => {
  const { user } = renderLeaveGuard(<Threads />);
  await user.click(opener("スレッドA"));
  await reply();
  await user.click(opener("スレッドB"));
  await reply();
  await user.click(close());
  expect(document.activeElement).toBe(opener("スレッドB"));
});

it("#245 AC-4・AC-5 T-24c: 切り替えを破棄で進めると、元の返信の下書きだけを消す", async () => {
  const roomDraft = `internal-system:draft:v1:${SELF.id}:room:${ROOM_ID}`;
  window.localStorage.setItem(
    roomDraft,
    JSON.stringify({ body: "[E2E_TEST]部屋", updatedAt: Date.now() }),
  );
  const { user, router } = renderLeaveGuard(<Threads />);
  await user.click(opener("スレッドA"));
  await user.type(await reply(), "[[E2E_TEST]返信");
  await user.click(opener("スレッドB"));
  await user.click(await continueEditing());
  expect(document.activeElement).toBe(opener("スレッドB"));
  expect(router.state.location.search).toBe(`?thread=${a.id}`);
  expect(await reply()).toHaveProperty("value", "[E2E_TEST]返信");
  await user.click(opener("スレッドB"));
  await user.click(await discardAndLeave());
  expect(router.state.location.search).toBe(`?thread=${b.id}`);
  expect(document.activeElement).toBe(
    within(pane()).getByRole("heading", { name: "スレッド" }),
  );
  expect(window.localStorage.getItem(draftKey(a.id))).toBeNull();
  expect(window.localStorage.getItem(roomDraft)).toContain("[E2E_TEST]部屋");
  await user.click(close());
  expect(document.activeElement).toBe(opener("スレッドB"));
});

it("#245 AC-4・AC-5: 送信成功で自動的に切り替わると、見出しにフォーカスし、閉じると切り替えの起点へ戻る", async () => {
  let allowResponse: (() => void) | undefined;
  const responseGate = new Promise<void>((resolve) => {
    allowResponse = resolve;
  });
  const posted = vi.fn();
  const sent = makeReply(a, 1, { body: "[E2E_TEST]送信した返信" });
  server.use(
    http.post("/api/messages/:messageId/replies", async ({ params }) => {
      if (params.messageId !== a.id) return undefined;
      posted();
      await responseGate;
      return HttpResponse.json(
        { id: sent.id, parentMessageId: a.id, createdAt: sent.createdAt },
        { status: 201 },
      );
    }),
  );

  const { user, router } = renderLeaveGuard(<Threads />);
  const target = opener("スレッドB");
  try {
    await user.click(opener("スレッドA"));
    await user.type(await reply(), "[[E2E_TEST]送信した返信");
    await user.click(within(pane()).getByRole("button", { name: "送信" }));
    await waitFor(() => expect(posted).toHaveBeenCalledTimes(1));
    await user.click(target);
    await screen.findByRole("dialog", { name: leaveDialogName });
    expect(router.state.location.search).toBe(`?thread=${a.id}`);
  } finally {
    allowResponse?.();
  }

  await screen.findByText("[E2E_TEST]親B", { exact: true });
  expect(router.state.location.search).toBe(`?thread=${b.id}`);
  expect(screen.queryByRole("dialog", { name: leaveDialogName })).toBeNull();
  expect(document.activeElement).toBe(
    within(pane()).getByRole("heading", { name: "スレッド" }),
  );
  await user.click(close());
  await waitFor(() => expect(router.state.location.search).toBe(""));
  expect(document.activeElement).toBe(target);
});

it.each(["閉じる", "切り替える"])(
  "#245 AC-1・AC-5: 投稿済みの返信を編集中にスレッドを%s場合も確認する",
  async (action) => {
    respondReplies({
      parent: a,
      replies: [
        makeReply(a, 1, {
          body: "[E2E_TEST]自分の返信",
          author: { id: SELF.id, displayName: SELF.displayName },
        }),
      ],
    });
    const { client, user, router } = renderLeaveGuard(<Threads />);
    act(() => {
      client.setQueryData(authKeys.session, {
        user: SELF,
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
    });
    await user.click(opener("スレッドA"));
    await user.click(
      await within(pane()).findByRole("button", { name: "編集" }),
    );
    const edit = within(pane()).getByRole("textbox", {
      name: "メッセージの編集",
    });
    await user.type(edit, "の変更");
    expect(await reply()).toHaveProperty("value", "");
    const actionButton = action === "閉じる" ? close() : opener("スレッドB");
    await user.click(actionButton);
    await user.click(await continueEditing());
    expect(edit).toHaveProperty("value", "[E2E_TEST]自分の返信の変更");
    expect(router.state.location.search).toBe(`?thread=${a.id}`);

    await user.click(actionButton);
    await user.click(await discardAndLeave());
    expect(router.state.location.search).toBe(
      action === "閉じる" ? "" : `?thread=${b.id}`,
    );
    expect(
      screen.queryByRole("textbox", { name: "メッセージの編集" }),
    ).toBeNull();
  },
);
