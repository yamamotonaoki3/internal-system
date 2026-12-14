// #500 AC-2：アーカイブで書き込めなくなった入力欄（locked）。読み取り専用の欄だけを出し、送る手段を持たない。
// 画面全体の切り替えは features/channels の結合テストが持つ。ここは部品の描画の細部だけ。API は MSW、データは架空。
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  continueEditing,
  renderLeaveGuard,
} from "../../../test/leave-guard-harness";
import {
  recordReplyPosts,
  respondAttachments,
  sizedFile,
} from "../../../test/attachment-handlers";
import { ROOM_ID } from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { MessageComposer } from "./MessageComposer";

const USER_ID = "01JTESTUSER000000000000500";
const LABEL = "書きかけの文";

/** 返信の POST に応答を付け、要求の数を記録する */
function recordReplies(
  uploads: Parameters<typeof recordReplyPosts>[0],
  parentMessageId: string,
) {
  server.use(
    http.post("/api/messages/:messageId/replies", () =>
      HttpResponse.json(
        {
          id: "01JTESTMSG0000000000009998",
          parentMessageId,
          createdAt: "2026-11-16T00:00:00.000Z",
        },
        { status: 201 },
      ),
    ),
  );
  recordReplyPosts(uploads, parentMessageId);
}

function setup(parentMessageId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup();
  const tree = (locked: boolean) => (
    <QueryClientProvider client={client}>
      <MessageComposer
        roomId={ROOM_ID}
        parentMessageId={parentMessageId}
        userId={USER_ID}
        locked={locked}
      />
    </QueryClientProvider>
  );
  const view = render(tree(false));
  return { user, lock: () => view.rerender(tree(true)), view };
}

describe("#500 AC-2: locked の入力欄", () => {
  it("#500 AC-2: 本文があると読み取り専用の欄だけを出し、添付・送信・取り消し・メンション候補を出さない", async () => {
    let candidates = 0;
    server.use(
      http.get("/api/rooms/:roomId/mention-candidates", () => {
        candidates += 1;
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    const { user, lock } = setup();
    await user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      "[[UNIT_TEST] 本文",
    );
    lock();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: LABEL,
    });
    expect(box.value).toBe("[UNIT_TEST] 本文");
    expect(box.readOnly).toBe(true);
    expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
    expect(screen.queryByLabelText("ファイルを添付")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    await user.type(box, "@");
    expect(box.value).toBe("[UNIT_TEST] 本文");
    await act(async () => {});
    expect(candidates).toBe(0);
  });

  it.each(["", "  "])(
    "#500 AC-2: 本文が空白だけ（%j）なら何も描画しない",
    async (text) => {
      const { user, lock, view } = setup();
      if (text !== "")
        await user.type(
          screen.getByRole("textbox", { name: "メッセージ" }),
          text,
        );
      lock();
      expect(view.container.textContent).toBe("");
      expect(screen.queryByRole("textbox")).toBeNull();
    },
  );

  it("#500 AC-2: 書きかけが残る間は離脱を止め、キーボードで全選択してコピーできる", async () => {
    const { user, lock } = setup();
    await user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      "[[UNIT_TEST] 全選択",
    );
    lock();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: LABEL,
    });
    await user.click(box);
    await user.keyboard("{Control>}a{/Control}");
    expect([box.selectionStart, box.selectionEnd]).toEqual([
      0,
      box.value.length,
    ]);
  });
});

describe("#500 AC-2: 離脱確認で編集を続けるときの戻り先", () => {
  function open() {
    function Screen() {
      const [locked, setLocked] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setLocked(true)}>
            読むだけにする
          </button>
          <MessageComposer roomId={ROOM_ID} userId={USER_ID} locked={locked} />
        </>
      );
    }
    return renderLeaveGuard(<Screen />);
  }

  it.each([
    ["入力欄", false, "メッセージ"],
    ["書きかけの欄", true, LABEL],
  ])("#500 AC-2: %sへ戻す", async (_name, lock, label) => {
    const { user, router } = open();
    await user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      "[[UNIT_TEST] 戻り先",
    );
    if (lock)
      await user.click(screen.getByRole("button", { name: "読むだけにする" }));
    // リンクから離れるとリンクへ戻るため、戻り先が入力欄になる「戻る」などと同じ、操作元の無い遷移にする
    (document.activeElement as HTMLElement).blur();
    await act(() => router.navigate("/other"));
    await user.click(await continueEditing());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: label }),
      ),
    );
  });
});

describe("#500 AC-3: 切り替えの前に始めた送信の続き", () => {
  afterEach(() => onlineManager.setOnline(true));

  it.each([
    ["投稿", undefined],
    ["返信", "01JTESTMSG0000000000000500"],
  ])(
    "#500 AC-3（コードレビュー1回目 重大3）: 添付の応答を待つ%sは、切り替えた後に本体を送らない",
    async (_name, parentMessageId) => {
      const uploads = respondAttachments();
      // 返信の投稿も同じ記録（messagePosts）に入れる
      if (parentMessageId !== undefined)
        recordReplies(uploads, parentMessageId);
      uploads.holdNames.add("[UNIT_TEST]保留.pdf");
      const { user, lock } = setup(parentMessageId);
      await user.type(screen.getByRole("textbox"), "[[UNIT_TEST] 保留中");
      await user.upload(
        screen.getByLabelText<HTMLInputElement>("ファイルを添付"),
        sizedFile("[UNIT_TEST]保留.pdf", 10),
      );
      await user.click(screen.getByRole("button", { name: "送信" }));
      await waitFor(() => expect(uploads.uploads).toHaveLength(1));
      lock();
      await act(async () => uploads.release());
      expect((await screen.findByRole("alert")).textContent).toContain(
        "アーカイブされたため送信できませんでした",
      );
      expect(uploads.messagePosts).toHaveLength(0);
      expect(
        screen.getByRole<HTMLTextAreaElement>("textbox", { name: LABEL }).value,
      ).toBe("[UNIT_TEST] 保留中");
    },
  );

  it("#500 AC-3（コードレビュー2回目 軽微1）: 対照として、切り替えなければ返信の投稿が記録される", async () => {
    const uploads = respondAttachments();
    const parentMessageId = "01JTESTMSG0000000000000500";
    recordReplies(uploads, parentMessageId);
    const { user } = setup(parentMessageId);
    await user.type(screen.getByRole("textbox"), "[[UNIT_TEST] 返信");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(uploads.messagePosts).toHaveLength(1));
    expect(uploads.messagePosts[0]?.entry).toBe("reply");
  });

  it("#500 AC-3（コードレビュー1回目 重大3）: 通信の復帰を待っている本文だけの投稿は、切り替えた後に送らない", async () => {
    const uploads = respondAttachments();
    const { user, lock } = setup();
    await user.type(screen.getByRole("textbox"), "[[UNIT_TEST] 通信待ち");
    onlineManager.setOnline(false);
    await user.click(screen.getByRole("button", { name: "送信" }));
    lock();
    await act(async () => onlineManager.setOnline(true));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "アーカイブされたため送信できませんでした",
    );
    expect(uploads.messagePosts).toHaveLength(0);
  });
});
