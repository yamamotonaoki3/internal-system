// #500 AC-1〜AC-3：開いているスレッド（S-05 の右側・S-35）の返信欄も、アーカイブで読むだけに変わり、
// 書きかけは選んでコピーできる欄に残る。返信の取得の archived、または部屋の一覧の archived が合図。API は MSW、データは架空。
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROOM_ID,
  apiErrorResponse,
  message,
  reply,
  respondMessages,
  respondReplies,
  type MessageServer,
  type ReplyServer,
} from "../../test/message-handlers";
import {
  respondChannelDetail,
  respondRoomRead,
  type DetailServer,
} from "../../test/archive-open-harness";
import { holdResponse } from "../../test/leave-guard-harness";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { ChannelDetailView } from "../channels";
import { ThreadPane } from "./index";

const PARENT = message(1, { body: "[UNIT_TEST] #500 親" });
const REPLY = reply(PARENT, 1, { body: "[UNIT_TEST] #500 返信" });
const DRAFT = "[UNIT_TEST] #500 返信の書きかけ";
const typed = (text: string) => text.replaceAll("[", "[[");
const COPY_LABEL = "書きかけの文";
const BLOCKED = "このチャンネルは読み取り専用のため、返信できません";
const DRAFT_KEY = `internal-system:draft:v1:${SELF.id}:thread:${ROOM_ID}:${PARENT.id}`;

let replies: ReplyServer;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  respondSelf();
  replies = respondReplies({ parent: PARENT, replies: [REPLY] });
  respondThreadReadOnly();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function archiveReplies() {
  replies.archived = true;
  replies.replyBlockedReason = "read_only";
  replies.roomWritable = false;
}

const openPane = () =>
  renderInApp(<ThreadPane parentMessageId={PARENT.id} />, {
    fakeTimers: true,
  });

const copyBox = (root: HTMLElement) =>
  within(root).queryByRole<HTMLTextAreaElement>("textbox", {
    name: COPY_LABEL,
  });
const replyBox = (root: HTMLElement) =>
  within(root).queryByRole<HTMLTextAreaElement>("textbox", { name: "返信" });
const pane = () => screen.getByRole("region", { name: "スレッド" });

async function openAndType() {
  const view = openPane();
  await view.user.type(
    await screen.findByRole("textbox", { name: "返信" }),
    typed(DRAFT),
  );
  return view;
}

describe("#500 AC-1・AC-2: 開いているスレッドの返信欄", () => {
  it("#500 AC-1・AC-2: 次の取得で archived・read_only が届くと、案内と書きかけの欄に変わり、返信と送信が消える", async () => {
    await openAndType();
    archiveReplies();
    await advance(2500);
    await waitFor(() => expect(copyBox(pane())?.value).toBe(DRAFT));
    expect(within(pane()).getByText(BLOCKED)).toBeDefined();
    expect(replyBox(pane())).toBeNull();
    expect(within(pane()).queryByRole("button", { name: "送信" })).toBeNull();
    expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull();
  });

  it("#500 AC-2: 下書きを端末に保存できない環境でも本文が残る", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST] 使えません", "SecurityError");
    });
    await openAndType();
    archiveReplies();
    await advance(2500);
    await waitFor(() => expect(copyBox(pane())?.value).toBe(DRAFT));
  });

  it("#500 AC-1（計画レビュー重大2）: 読むだけの後の取得が500でも欄を保ち、返信の入口もメンション候補の取得も戻らず、404なら中身を消す", async () => {
    let candidates = 0;
    server.use(
      http.get("/api/rooms/:roomId/mention-candidates", () => {
        candidates += 1;
        return apiErrorResponse(404, "NOT_FOUND");
      }),
    );
    await openAndType();
    archiveReplies();
    await advance(2500);
    await waitFor(() => expect(copyBox(pane())).not.toBeNull());
    server.use(
      http.get("/api/messages/:messageId/replies", () =>
        apiErrorResponse(500, "INTERNAL_ERROR"),
      ),
    );
    await advance(5000);
    expect(copyBox(pane())?.value).toBe(DRAFT);
    expect(replyBox(pane())).toBeNull();
    expect(within(pane()).queryByRole("button", { name: "送信" })).toBeNull();
    expect(candidates).toBe(0);
    server.use(
      http.get("/api/messages/:messageId/replies", () =>
        apiErrorResponse(404, "NOT_FOUND"),
      ),
    );
    await advance(3000);
    await waitFor(() => expect(copyBox(pane())).toBeNull());
  });

  it("#500 AC-3（計画レビュー重大3）: 切り替えの後に届いた返信の送信の失敗も知らせ、送り直さない", async () => {
    const gate = holdResponse();
    let attempts = 0;
    server.use(
      http.post(`/api/messages/${PARENT.id}/replies`, async () => {
        attempts += 1;
        await gate.promise;
        return apiErrorResponse(404, "NOT_FOUND");
      }),
    );
    const { user } = await openAndType();
    await user.click(within(pane()).getByRole("button", { name: "送信" }));
    archiveReplies();
    await advance(2500);
    await waitFor(() => expect(copyBox(pane())?.value).toBe(DRAFT));
    gate.resolve();
    await waitFor(() =>
      expect(within(pane()).getByRole("alert").textContent).toContain(
        "アーカイブされたため送信できませんでした",
      ),
    );
    await advance(5000);
    expect(attempts).toBe(1);
  });

  it("#500 AC-1: アーカイブではない理由（終了した案件）では、案内だけで書きかけの欄を出さない", async () => {
    await openAndType();
    replies.replyBlockedReason = "case_closed";
    await advance(2500);
    await waitFor(() => expect(replyBox(pane())).toBeNull());
    expect(copyBox(pane())).toBeNull();
  });

  it("#500 AC-2: アーカイブ中のスレッドを開き直すと、参加者の端末の返信の下書きを欄に出す", async () => {
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    archiveReplies();
    openPane();
    await waitFor(() => expect(copyBox(pane())?.value).toBe(DRAFT));
    expect(within(pane()).getByText(BLOCKED)).toBeDefined();
  });
});

describe("#500 AC-1: S-05 の本体とスレッドは、どちらが先にアーカイブを知っても両方とも閉じる", () => {
  let messages: MessageServer;
  let detail: DetailServer;

  beforeEach(() => {
    messages = respondMessages([PARENT]);
    detail = respondChannelDetail(ROOM_ID);
    respondRoomRead(ROOM_ID);
  });

  async function openChannel() {
    const view = renderInApp(<ChannelDetailView channelId={ROOM_ID} />, {
      path: `/channels/${ROOM_ID}?thread=${PARENT.id}`,
      fakeTimers: true,
    });
    await view.user.type(
      await screen.findByRole("textbox", { name: "返信" }),
      typed(DRAFT),
    );
    await view.user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      typed("[UNIT_TEST] #500 本体の書きかけ"),
    );
    return view;
  }

  const boxValues = () =>
    screen
      .queryAllByRole<HTMLTextAreaElement>("textbox", { name: COPY_LABEL })
      .map((box) => box.value)
      .sort();

  it.each([
    [
      "本体の一覧",
      () => {
        messages.archived = true;
        detail.archived = true;
      },
    ],
    ["返信の取得", archiveReplies],
  ])(
    "#500 AC-1: %sが先でも、本体と返信の両方が欄に変わる",
    async (_l, act_) => {
      await openChannel();
      act_();
      await advance(2500);
      await waitFor(() =>
        expect(boxValues()).toEqual(
          [DRAFT, "[UNIT_TEST] #500 本体の書きかけ"].sort(),
        ),
      );
      expect(screen.queryByRole("textbox", { name: "返信" })).toBeNull();
      expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
      expect(screen.queryByRole("button", { name: "送信" })).toBeNull();
    },
  );
});

describe("#500 AC-1: 開いているスレッドの既読", () => {
  function countThreadReads() {
    const sent: string[] = [];
    server.use(
      http.put(
        "/api/messages/:messageId/thread-read-position",
        async ({ request }) => {
          const { lastReadMessageId } = (await request.json()) as {
            lastReadMessageId: string;
          };
          sent.push(lastReadMessageId);
          return new HttpResponse(null, { status: 204 });
        },
      ),
    );
    return sent;
  }
  const addReply = () => {
    const next = reply(PARENT, 2, { body: "[UNIT_TEST] #500 新しい返信" });
    replies.replies.push(next);
    return next;
  };

  it("#500 AC-1: アーカイブが届く前は送り、届いたあとの新しい返信は送らない", async () => {
    const sent = countThreadReads();
    openPane();
    await waitFor(() => expect(sent).toEqual([REPLY.id]));
    archiveReplies();
    await advance(2500);
    addReply();
    await advance(5000);
    expect(screen.getByText("[UNIT_TEST] #500 新しい返信")).toBeDefined();
    expect(sent).toEqual([REPLY.id]);
  });

  it.each([
    ["本体がアーカイブを確かめた", { roomArchived: true }],
    ["既読を送らない画面", { markRead: false }],
  ])("#500 AC-1: %sときは送らない", async (_name, props) => {
    const sent = countThreadReads();
    renderInApp(<ThreadPane parentMessageId={PARENT.id} {...props} />, {
      fakeTimers: true,
    });
    await screen.findByText("[UNIT_TEST] #500 返信");
    await advance(2500);
    expect(sent).toEqual([]);
  });
});

describe("#500 AC-1: 返信の取り足しの途中でアーカイブが届く", () => {
  it("#500 AC-1（コードレビュー1回目 重大1）: 最初のページの印で返信欄を読むだけにし、次のページが保留・失敗でも戻さない", async () => {
    replies = respondReplies(
      { parent: PARENT, replies: [REPLY] },
      { afterPageSize: 1 },
    );
    const sent: string[] = [];
    server.use(
      http.put("/api/messages/:messageId/thread-read-position", () => {
        sent.push("送信");
        return apiErrorResponse(500, "INTERNAL_ERROR");
      }),
    );
    await openAndType();
    await waitFor(() => expect(sent).toHaveLength(1));
    const second = reply(PARENT, 2, { body: "[UNIT_TEST] #500 2件目" });
    const gate = holdResponse();
    let requested = false;
    server.use(
      http.get("/api/messages/:messageId/replies", async ({ request }) => {
        if (new URL(request.url).searchParams.get("after") !== second.id)
          return undefined;
        requested = true;
        await gate.promise;
        return apiErrorResponse(500, "INTERNAL_ERROR");
      }),
    );
    replies.replies.push(
      second,
      reply(PARENT, 3, { body: "[UNIT_TEST] #500 3件目" }),
    );
    archiveReplies();
    await advance(2500);
    await waitFor(() => expect(requested).toBe(true));
    expect(replyBox(pane())).toBeNull();
    expect(copyBox(pane())?.value).toBe(DRAFT);
    const visibility = vi.spyOn(document, "visibilityState", "get");
    for (const value of ["hidden", "visible"] as const) {
      visibility.mockReturnValue(value);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    visibility.mockRestore();
    await advance(100);
    expect(sent).toHaveLength(1);
    gate.resolve();
    await advance(100);
    expect(replyBox(pane())).toBeNull();
    expect(copyBox(pane())?.value).toBe(DRAFT);
  });
});
