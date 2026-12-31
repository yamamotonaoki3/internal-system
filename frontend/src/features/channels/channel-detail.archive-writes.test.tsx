// #500 コードレビュー2回目：読むだけに切り替えた後は、待っている間の書き込み・既読の送信を始めない。
// 通信の復帰・再認証を待つ間に、取得中だった詳細がアーカイブを伝える形で切り替える。API は MSW、データは架空。
import {
  defaultScheduler,
  notifyManager,
  onlineManager,
} from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  respondChannelDetail,
  respondRoomRead,
  type DetailServer,
} from "../../test/archive-open-harness";
import { respondAttachmentDeletes } from "../../test/attachment-delete-handlers";
import { respondAttachments, sizedFile } from "../../test/attachment-handlers";
import { holdResponse } from "../../test/leave-guard-harness";
import {
  ROOM_ID,
  message,
  reply,
  respondMessages,
  respondReplies,
  type MessageServer,
} from "../../test/message-handlers";
import { member } from "../../test/profile-handlers";
import { respondReactions } from "../../test/reaction-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import {
  newClient,
  renderInApp,
  respondSelf,
  SELF,
} from "../../test/thread-harness";
import { authKeys } from "../auth";
import { messageKeys } from "../messages/api/query-keys";
import { channelKeys } from "./api/query-keys";
import { ChannelDetailView } from "./index";

const NOTICE = "このチャンネルはアーカイブされています。読むことだけできます";
/** 見出しに付く、アーカイブ中の印（取得を確かめていない値で出してはいけない） */
const ARCHIVED_MARK = "（アーカイブ中）";
const BODY = "[UNIT_TEST] #500 親の本文";
const REPLY_BODY = "[UNIT_TEST] #500 返信の本文";
const DRAFT = "[UNIT_TEST] #500 書きかけ";
const COPY_LABEL = "書きかけの文";
const OTHER_ROOM_ID = "01JTESTROOM00000000000R999";
const INVITEE = "testuser_500_invitee";
const PASSWORD = "TestPass123!";
const DRAFT_KEY = `internal-system:draft:v1:${SELF.id}:room:${ROOM_ID}`;

const ATTACHMENT = {
  id: "01JTESTFILE000000000000500",
  name: "[UNIT_TEST]500.pdf",
  kind: "document",
  contentType: "application/pdf",
  size: 10,
} as const;
const PARENT = message(1, {
  body: BODY,
  replyCount: 1,
  attachments: [ATTACHMENT],
  reactions: [
    {
      kind: "emoji",
      value: "👍",
      count: 1,
      reactedByMe: false,
      users: [
        {
          id: "01JTESTUSER000000000000002",
          displayName: "testuser_002",
          isActive: true,
        },
      ],
    },
  ],
});
const REPLY = reply(PARENT, 1, { body: REPLY_BODY });

let messages: MessageServer;
let detail: DetailServer;
let reads: string[];
let threadReads: ReturnType<typeof respondThreadReadOnly>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  respondSelf();
  messages = respondMessages([PARENT]);
  detail = respondChannelDetail(ROOM_ID);
  reads = respondRoomRead(ROOM_ID);
  threadReads = respondThreadReadOnly();
});
afterEach(() => {
  onlineManager.setOnline(true);
  notifyManager.setScheduler(defaultScheduler);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const typed = (text: string) => text.replaceAll("[", "[[");
const composer = () =>
  screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "メッセージ" });
const copyBox = () =>
  screen.queryByRole<HTMLTextAreaElement>("textbox", { name: COPY_LABEL });
const pane = () => screen.getByRole("region", { name: "スレッド" });

function open(options: {
  path?: string;
  client?: ReturnType<typeof newClient>;
}) {
  return renderInApp(<ChannelDetailView channelId={ROOM_ID} />, {
    path: options.path ?? `/channels/${ROOM_ID}`,
    fakeTimers: true,
    ...(options.client && { client: options.client }),
  });
}

async function openChannel(options: Parameters<typeof open>[0] = {}) {
  const view = open(options);
  // スレッドを開いていると、親の本文は一覧とスレッドの2か所に出る
  await screen.findAllByText(BODY);
  await waitFor(() => expect(composer()).not.toBeNull());
  return view;
}

async function openWithThread(options: Parameters<typeof open>[0] = {}) {
  const view = await openChannel({
    path: `/channels/${ROOM_ID}?thread=${PARENT.id}`,
    ...options,
  });
  await within(pane()).findByText(REPLY_BODY);
  return view;
}

type View = Awaited<ReturnType<typeof openChannel>>;

/**
 * 詳細の取り直しを飛ばしておき、通信を切ってから during（操作）を行う。通信が切れたまま詳細の応答を受け
 * （archived なら読むだけに切り替わる）、その後で通信を戻す。
 */
async function whileOffline(
  view: View,
  archived: boolean,
  during: () => Promise<void>,
) {
  detail.archived = archived;
  const gate = holdResponse();
  detail.hold = gate.promise;
  const before = detail.reads;
  act(() => {
    void view.client.invalidateQueries({
      queryKey: channelKeys.detail(ROOM_ID),
      exact: true,
    });
  });
  await waitFor(() => expect(detail.reads).toBe(before + 1));
  act(() => onlineManager.setOnline(false));
  await during();
  await act(async () => gate.resolve());
  detail.hold = null;
  await advance(100);
  if (archived) expect(screen.getAllByText(NOTICE)).toHaveLength(1);
  messages.archived = archived;
  await act(async () => onlineManager.setOnline(true));
  await advance(3000);
}

/** 期限内の再認証が無い状態で開き、再認証の応答を保留する */
function holdReauthentication() {
  const client = newClient();
  const session = {
    user: SELF,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  };
  client.setQueryData(authKeys.session, session);
  const gate = holdResponse();
  const state = { requested: false, release: gate.resolve };
  server.use(
    http.get("/api/auth/session", () => HttpResponse.json(session)),
    http.post("/api/auth/reauthenticate", async () => {
      state.requested = true;
      await gate.promise;
      return HttpResponse.json({ reauthenticatedAt: new Date().toISOString() });
    }),
  );
  return { client, state };
}

async function submitReauthentication(view: View) {
  const dialog = await screen.findByRole("dialog", { name: "再認証" });
  await view.user.type(within(dialog).getByLabelText("パスワード"), PASSWORD);
  await view.user.click(within(dialog).getByRole("button", { name: "再認証" }));
}

/** 別の人のアーカイブが、2秒ごとの取得で届くまで進める */
async function archive() {
  messages.archived = true;
  detail.archived = true;
  await advance(2500);
  await waitFor(() => expect(screen.getAllByText(NOTICE)).toHaveLength(1));
}

describe("#500 コードレビュー2回目 重大1: 別の部屋の親を返す応答では切り替えない", () => {
  it("#500 重大1: 別のアーカイブ済みチャンネルのスレッドは見つからない扱いにし、本体の送信・既読・詳細の取得は変えない", async () => {
    const replies = respondReplies({
      parent: { ...PARENT, roomId: OTHER_ROOM_ID },
      replies: [REPLY],
    });
    replies.archived = true;
    const view = await openChannel({
      path: `/channels/${ROOM_ID}?thread=${PARENT.id}`,
    });
    expect(
      await within(pane()).findByText("スレッドが見つかりません"),
    ).toBeDefined();
    await advance(5000);
    expect(detail.reads).toBe(1);
    expect(screen.queryByText(NOTICE)).toBeNull();
    const added = message(2, { body: "[UNIT_TEST] #500 新着" });
    messages.messages.push(added);
    await advance(2500);
    await waitFor(() => expect(reads.at(-1)).toBe(added.id));
    await view.user.type(composer()!, typed(DRAFT));
    await view.user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(messages.posts).toEqual([DRAFT]));
    expect(detail.reads).toBe(1);
  });
});

describe("#500 コードレビュー2回目 重大2: 詳細を取り直すかは、印を受けた時点の状態で決める", () => {
  it("#500 重大2: 詳細がアーカイブを確かめた後に届く2ページ目の印では、詳細を取り直さない", async () => {
    messages = respondMessages([PARENT], { afterPageSize: 1 });
    await openChannel();
    const second = message(2, { body: "[UNIT_TEST] #500 2件目" });
    const gate = holdResponse();
    const next = { requested: false };
    server.use(
      http.get("/api/rooms/:roomId/messages", async ({ request }) => {
        if (new URL(request.url).searchParams.get("after") !== second.id)
          return undefined;
        next.requested = true;
        await gate.promise;
        return undefined;
      }),
    );
    messages.messages.push(
      second,
      message(3, { body: "[UNIT_TEST] #500 3件目" }),
    );
    const before = detail.reads;
    await archive();
    await waitFor(() => expect(next.requested).toBe(true));
    await advance(500);
    expect(detail.reads).toBe(before + 1);
    await act(async () => gate.resolve());
    await screen.findByText("[UNIT_TEST] #500 3件目");
    await advance(500);
    expect(detail.reads).toBe(before + 1);
  });

  it("#500 重大2: 前の詳細がアーカイブ中で今回の初回が500でも、後の一覧の印で取り直して書きかけの欄を出す", async () => {
    const first = await openChannel();
    await archive();
    first.unmount();
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    detail.failStatus = 500;
    open({ client: first.client });
    await screen.findByText(/チャンネルの情報を読み込めませんでした/);
    await advance(2500);
    expect(copyBox()).toBeNull();
    detail.failStatus = null;
    await advance(2500);
    await waitFor(() => expect(copyBox()?.value).toBe(DRAFT));
  });

  it("#544: 前の画面の詳細に手で archived だけを書いて開き直し、今回の取得が500なら、アーカイブ中の表示も下書きも出さない", async () => {
    const first = await openChannel();
    first.unmount();
    first.client.setQueryData<object>(channelKeys.detail(ROOM_ID), (data) => ({
      ...data,
      archived: true,
    }));
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    detail.failStatus = 500;
    open({ client: first.client });
    await screen.findByText(/チャンネルの情報を読み込めませんでした/);
    await advance(500);
    expect(document.body.textContent).not.toContain(ARCHIVED_MARK);
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(copyBox()).toBeNull();
  });

  it("#544: 対照として、前の取得が本当にアーカイブ中なら、同じ500でもアーカイブ中の表示を保つ", async () => {
    const first = await openChannel();
    await archive();
    first.unmount();
    // 一覧の印では伝わらない状態にし、表示の元が前の取得の詳細だけであることを確かめる
    messages.archived = false;
    detail.failStatus = 500;
    open({ client: first.client });
    await screen.findByText(/チャンネルの情報を読み込めませんでした/);
    await advance(500);
    expect(document.body.textContent).toContain(ARCHIVED_MARK);
  });

  it("#544: 前の取得が本当にアーカイブ中なら、キャッシュに手で false を書いても、開き直しの500でアーカイブ中の表示を保ち、下書きは出さない", async () => {
    const first = await openChannel();
    await archive();
    first.unmount();
    messages.archived = false;
    first.client.setQueryData<object>(channelKeys.detail(ROOM_ID), (data) => ({
      ...data,
      archived: false,
    }));
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    detail.failStatus = 500;
    open({ client: first.client });
    await screen.findByText(/チャンネルの情報を読み込めませんでした/);
    await advance(500);
    expect(document.body.textContent).toContain(ARCHIVED_MARK);
    expect(copyBox()).toBeNull();
  });
});

/** アーカイブした場合は送らず、しない場合（対照）は送る */
const CASES = [
  ["アーカイブを確かめたら送らない", true, 0],
  ["アーカイブしていなければ送る", false, 1],
] as const;

describe.each(CASES)(
  "#500 コードレビュー2回目 重大4: 通信の復帰を待つ操作は、%s",
  (_label, archived, sent) => {
    it("#500 重大4: 部屋の既読", async () => {
      const view = await openChannel();
      await waitFor(() => expect(reads).toEqual([PARENT.id]));
      const gate = holdResponse();
      let requested = false;
      server.use(
        http.get(
          "/api/rooms/:roomId/messages",
          async () => {
            requested = true;
            await gate.promise;
            return undefined;
          },
          { once: true },
        ),
      );
      messages.messages.push(message(2, { body: "[UNIT_TEST] #500 新着" }));
      await advance(2500);
      await waitFor(() => expect(requested).toBe(true));
      await whileOffline(view, archived, async () => {
        await act(async () => gate.resolve());
        await screen.findByText("[UNIT_TEST] #500 新着");
      });
      expect(reads).toHaveLength(1 + sent);
    });

    it("#500 重大4: スレッドの既読", async () => {
      const replies = respondReplies({ parent: PARENT, replies: [REPLY] });
      const view = await openWithThread();
      await waitFor(() => expect(threadReads).toHaveLength(1));
      const gate = holdResponse();
      let requested = false;
      server.use(
        http.get(
          "/api/messages/:messageId/replies",
          async () => {
            requested = true;
            await gate.promise;
            return undefined;
          },
          { once: true },
        ),
      );
      replies.replies.push(
        reply(PARENT, 2, { body: "[UNIT_TEST] #500 新しい返信" }),
      );
      await advance(2500);
      await waitFor(() => expect(requested).toBe(true));
      await whileOffline(view, archived, async () => {
        await act(async () => gate.resolve());
        await screen.findByText("[UNIT_TEST] #500 新しい返信");
      });
      expect(threadReads).toHaveLength(1 + sent);
    });

    it("#500 重大4: 編集", async () => {
      const view = await openChannel();
      await view.user.click(screen.getByRole("button", { name: "編集" }));
      const box = screen.getByRole("textbox", { name: "メッセージの編集" });
      await view.user.type(box, "{End} 直し");
      await whileOffline(view, archived, async () => {
        await view.user.click(screen.getByRole("button", { name: "保存" }));
      });
      expect(messages.edits).toHaveLength(sent);
    });

    it("#500 重大4: リアクション", async () => {
      const reactions = respondReactions();
      const view = await openChannel();
      await whileOffline(view, archived, async () => {
        await view.user.click(screen.getByRole("button", { name: /👍/ }));
      });
      expect(reactions.posts).toHaveLength(sent);
    });

    it("#500 重大4: 返信の投稿（スレッドを閉じた後も）", async () => {
      const replies = respondReplies({ parent: PARENT, replies: [REPLY] });
      const view = await openWithThread();
      await view.user.type(
        within(pane()).getByRole("textbox", { name: "返信" }),
        typed(DRAFT),
      );
      await whileOffline(view, archived, async () => {
        await view.user.click(
          within(pane()).getByRole("button", { name: "送信" }),
        );
        await view.user.click(
          screen.getByRole("button", { name: "スレッドを閉じる" }),
        );
      });
      expect(replies.posts).toHaveLength(sent);
    });

    it("#500 重大4: 招待", async () => {
      let invites = 0;
      server.use(
        http.get("/api/users", () =>
          HttpResponse.json({
            items: [member(3, { displayName: INVITEE })],
            nextCursor: null,
          }),
        ),
        http.post(`/api/channels/${ROOM_ID}/invitations`, () => {
          invites += 1;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      const view = await openChannel();
      await view.user.click(screen.getByRole("button", { name: "招待" }));
      await view.user.click(
        await screen.findByRole("button", { name: new RegExp(INVITEE) }),
      );
      const confirm = await screen.findByRole("button", { name: "確定" });
      await whileOffline(view, archived, async () => {
        await view.user.click(confirm);
      });
      expect(invites).toBe(sent);
    });

    it("#500 重大4: 参加", async () => {
      let joins = 0;
      server.use(
        http.post(`/api/channels/${ROOM_ID}/join`, () => {
          joins += 1;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      detail.joined = false;
      const view = open({});
      await screen.findByText(BODY);
      const join = await screen.findByRole("button", { name: "参加する" });
      await whileOffline(view, archived, async () => {
        await view.user.click(join);
      });
      expect(joins).toBe(sent);
    });

    it("#500 重大4: 整理スペースへの登録", async () => {
      let registrations = 0;
      server.use(
        http.post("/api/me/personal-items", () => {
          registrations += 1;
          return HttpResponse.error();
        }),
      );
      const view = await openChannel();
      await whileOffline(view, archived, async () => {
        await view.user.click(
          screen.getByRole("button", { name: /整理スペースに登録/ }),
        );
      });
      expect(registrations).toBe(sent);
    });
  },
);

describe("#500 コードレビュー2回目 重大3: 再認証を待つ削除は、切り替えた後に送らない", () => {
  async function expectStopped(
    view: View,
    reauth: { requested: boolean; release: () => void },
    dialogName: string,
  ) {
    await submitReauthentication(view);
    await waitFor(() => expect(reauth.requested).toBe(true));
    await archive();
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull();
    });
    await act(async () => reauth.release());
    await advance(1000);
  }

  it("#500 重大3: 本文の削除", async () => {
    const { client, state } = holdReauthentication();
    const view = await openChannel({ client });
    await view.user.click(screen.getByRole("button", { name: "削除" }));
    await view.user.click(screen.getByRole("button", { name: "削除する" }));
    await expectStopped(view, state, "メッセージの削除");
    expect(messages.deletes).toEqual([]);
  });

  it("#500 重大3: 返信の削除", async () => {
    const replies = respondReplies({ parent: PARENT, replies: [REPLY] });
    const { client, state } = holdReauthentication();
    const view = await openWithThread({ client });
    const item = within(pane()).getByText(REPLY_BODY).closest("li")!;
    await view.user.click(within(item).getByRole("button", { name: "削除" }));
    await view.user.click(screen.getByRole("button", { name: "削除する" }));
    await expectStopped(view, state, "メッセージの削除");
    expect(messages.deletes).toEqual([]);
    expect(replies.deletes).toEqual([]);
  });

  it("#500 重大3: 添付の削除", async () => {
    const attachments = respondAttachmentDeletes();
    const { client, state } = holdReauthentication();
    const view = await openChannel({ client });
    await view.user.click(
      screen.getByRole("button", { name: `${ATTACHMENT.name}を削除` }),
    );
    await view.user.click(screen.getByRole("button", { name: "削除する" }));
    await expectStopped(view, state, "添付の削除");
    expect(attachments.deletes).toEqual([]);
  });

  it("#500 重大3: 招待の再認証も取りやめ、招待の画面を閉じて送らない", async () => {
    let invites = 0;
    server.use(
      http.get("/api/users", () =>
        HttpResponse.json({
          items: [member(3, { displayName: INVITEE })],
          nextCursor: null,
        }),
      ),
      http.post(`/api/channels/${ROOM_ID}/invitations`, () => {
        invites += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { client, state } = holdReauthentication();
    const view = await openChannel({ client });
    await view.user.click(screen.getByRole("button", { name: "招待" }));
    await view.user.click(
      await screen.findByRole("button", { name: new RegExp(INVITEE) }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "チャンネルへの招待の再認証",
      }),
    ).toBeDefined();
    await expectStopped(view, state, "チャンネルに招待");
    expect(screen.queryByRole("dialog", { name: "招待の確認" })).toBeNull();
    expect(invites).toBe(0);
  });

  it("#500 重大3: 対照として、切り替えなければ再認証の後に削除を送る", async () => {
    const { client, state } = holdReauthentication();
    const view = await openChannel({ client });
    await view.user.click(screen.getByRole("button", { name: "削除" }));
    await view.user.click(screen.getByRole("button", { name: "削除する" }));
    await submitReauthentication(view);
    await waitFor(() => expect(state.requested).toBe(true));
    await act(async () => state.release());
    await waitFor(() => expect(messages.deletes).toEqual([PARENT.id]));
  });
});

describe("#500 コードレビュー2回目: 閉じたスレッドに残る添付の送信", () => {
  it("#500 重大4: 1件目の添付の応答を待つ間にスレッドを閉じてアーカイブが届いたら、次の添付も返信も送らない", async () => {
    const replies = respondReplies({ parent: PARENT, replies: [REPLY] });
    const uploads = respondAttachments();
    uploads.holdNames.add("[UNIT_TEST]1件目.pdf");
    const view = await openWithThread();
    await view.user.upload(
      within(pane()).getByLabelText<HTMLInputElement>("ファイルを添付"),
      [
        sizedFile("[UNIT_TEST]1件目.pdf", 10),
        sizedFile("[UNIT_TEST]2件目.pdf", 10),
      ],
    );
    await view.user.click(within(pane()).getByRole("button", { name: "送信" }));
    await waitFor(() => expect(uploads.uploads).toHaveLength(1));
    await view.user.click(
      screen.getByRole("button", { name: "スレッドを閉じる" }),
    );
    await archive();
    await act(async () => uploads.release());
    await advance(3000);
    expect(uploads.uploads).toHaveLength(1);
    expect(replies.posts).toHaveLength(0);
  });
});

/**
 * 画面への通知を保留する。取得の結果は Query に確定するが、useQuery の利用側は描き直されない。
 * 戻り値を呼ぶと、保留した通知を流して元に戻す。
 */
function holdRender() {
  const queue: (() => void)[] = [];
  notifyManager.setScheduler((callback) => queue.push(callback));
  return () =>
    act(async () => {
      notifyManager.setScheduler(defaultScheduler);
      queue.splice(0).forEach((callback) => callback());
    });
}

const detailFilter = { queryKey: channelKeys.detail(ROOM_ID), exact: true };
const roomFilter = { queryKey: messageKeys.room(ROOM_ID), exact: true };

describe("#500 コードレビュー3回目: 詳細の成功は、描き直しを待たずに書き込みを止める", () => {
  describe.each(CASES)("%s", (_label, archived, sent) => {
    it("#500: 再認証を待つ削除", async () => {
      const { client, state } = holdReauthentication();
      const view = await openChannel({ client });
      await view.user.click(screen.getByRole("button", { name: "削除" }));
      await view.user.click(screen.getByRole("button", { name: "削除する" }));
      await submitReauthentication(view);
      await waitFor(() => expect(state.requested).toBe(true));
      detail.archived = archived;
      const releaseRender = holdRender();
      await act(() => view.client.refetchQueries(detailFilter));
      await act(async () => state.release());
      await advance(1000);
      expect(messages.deletes).toHaveLength(sent);
      await releaseRender();
    });

    it("#500: 通信の復帰を待つ編集", async () => {
      const view = await openChannel();
      await view.user.click(screen.getByRole("button", { name: "編集" }));
      const box = screen.getByRole("textbox", { name: "メッセージの編集" });
      await view.user.type(box, "{End} 直し");
      detail.archived = archived;
      const gate = holdResponse();
      detail.hold = gate.promise;
      const before = detail.reads;
      act(() => {
        void view.client.invalidateQueries(detailFilter);
      });
      await waitFor(() => expect(detail.reads).toBe(before + 1));
      act(() => onlineManager.setOnline(false));
      await view.user.click(screen.getByRole("button", { name: "保存" }));
      const releaseRender = holdRender();
      await act(async () => gate.resolve());
      detail.hold = null;
      await advance(100);
      await act(async () => onlineManager.setOnline(true));
      await advance(1000);
      expect(messages.edits).toHaveLength(sent);
      await releaseRender();
    });
  });

  it("#500: 描き直す前に一覧の印を受けても、詳細を取り直さない", async () => {
    const view = await openChannel();
    detail.archived = true;
    const releaseRender = holdRender();
    await act(() => view.client.refetchQueries(detailFilter));
    const before = detail.reads;
    messages.archived = true;
    await act(() => view.client.refetchQueries(roomFilter));
    await advance(500);
    expect(detail.reads).toBe(before);
    await releaseRender();
  });

  it("#500: 手で書き込んだ詳細は、今回の取得の成功に数えない", async () => {
    const view = await openChannel();
    const releaseRender = holdRender();
    act(() => {
      view.client.setQueryData<object>(channelKeys.detail(ROOM_ID), (data) => ({
        ...data,
        archived: true,
      }));
    });
    const before = detail.reads;
    messages.archived = true;
    await act(() => view.client.refetchQueries(roomFilter));
    await waitFor(() => expect(detail.reads).toBe(before + 1));
    await releaseRender();
  });

  it("#544: 手で書き込んだ詳細を描き直しても読むだけにせず、一覧がアーカイブを伝えて初めて切り替える", async () => {
    const view = await openChannel();
    await view.user.click(screen.getByRole("button", { name: "編集" }));
    const box = screen.getByRole("textbox", { name: "メッセージの編集" });
    await view.user.type(box, "{End} 直し");
    act(() => onlineManager.setOnline(false));
    await view.user.click(screen.getByRole("button", { name: "保存" }));
    act(() => {
      view.client.setQueryData<object>(channelKeys.detail(ROOM_ID), (data) => ({
        ...data,
        archived: true,
      }));
    });
    await advance(100);
    expect(composer()).not.toBeNull();
    expect(screen.queryByText(NOTICE)).toBeNull();

    // 一覧・返信の印より先に通信を戻し、待っていた編集が送られることを確かめる
    await act(async () => onlineManager.setOnline(true));
    await advance(1000);
    expect(messages.edits).toHaveLength(1);
    expect(screen.queryByText(NOTICE)).toBeNull();

    // 通信の復帰の取り直しで戻らないよう、もう一度手で書いてから、本物の印を受ける
    act(() => {
      view.client.setQueryData<object>(channelKeys.detail(ROOM_ID), (data) => ({
        ...data,
        archived: true,
      }));
    });
    await advance(100);
    const before = detail.reads;
    messages.archived = true;
    detail.archived = true;
    await act(() => view.client.refetchQueries(roomFilter));
    await advance(500);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(detail.reads).toBe(before + 1);
  });
});

describe("#500 コードレビュー2回目: 開いたままの管理の操作", () => {
  it("#500: 名前・説明の編集はアーカイブ中も許可される操作なので、待っていた保存を止めない", async () => {
    let patches = 0;
    server.use(
      http.patch(`/api/channels/${ROOM_ID}`, () => {
        patches += 1;
        return HttpResponse.error();
      }),
    );
    detail.canRename = true;
    const view = await openChannel();
    await view.user.click(
      screen.getByRole("button", { name: /チャンネルの操作$/ }),
    );
    await view.user.click(
      screen.getByRole("menuitem", { name: "名前・説明を編集" }),
    );
    const dialog = screen.getByRole("dialog", { name: "チャンネルの編集" });
    const name = within(dialog).getByLabelText(/名前/);
    await view.user.clear(name);
    await view.user.type(name, "testuser500renamed");
    await whileOffline(view, true, async () => {
      await view.user.click(
        within(dialog).getByRole("button", { name: "保存" }),
      );
    });
    expect(patches).toBe(1);
  });

  it("#500: 再認証を待つアーカイブの操作は、他の人のアーカイブで取りやめる", async () => {
    let archives = 0;
    server.use(
      http.post(`/api/channels/${ROOM_ID}/delete`, () => {
        archives += 1;
        return HttpResponse.error();
      }),
    );
    detail.canArchive = true;
    // 編集の項目が残り、メニューとダイアログが外れない場合
    detail.canRename = true;
    const { client, state } = holdReauthentication();
    const view = await openChannel({ client });
    await view.user.click(
      screen.getByRole("button", { name: /チャンネルの操作$/ }),
    );
    await view.user.click(screen.getByRole("menuitem", { name: "アーカイブ" }));
    await view.user.click(
      await within(
        screen.getByRole("dialog", { name: /アーカイブしますか/ }),
      ).findByRole("button", { name: "アーカイブ" }),
    );
    await submitReauthentication(view);
    await waitFor(() => expect(state.requested).toBe(true));
    await archive();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    await act(async () => state.release());
    await advance(1000);
    expect(archives).toBe(0);
  });
});
