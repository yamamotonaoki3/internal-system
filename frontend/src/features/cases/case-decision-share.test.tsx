// #561 AC-1〜AC-6（5-2 AC-10〜AC-15）、画面 S-07：案件のスレッドの返信から、決定事項を案件全体へ共有する（確認画面で決定文を編集して送る）。
// ThreadPane（S-07）に、features/cases の renderCaseDecisionShare を差し込んで描く。API は MSW。データは架空（testuser_・[UNIT_TEST]）。
// この層で確かめるもの：ボタンを出す条件、確認画面（共有先の固定・初期値・編集・注意書き）、送信（1件だけ・既存の部屋への投稿）、
//   送れない本文・二重押下・失敗・成否不明・送信の拒否・確認中の状態の変化。サーバーの認可・未読はサーバーの既存のテストと E2E で確かめる。
// 画面の契約（実装の担当へ。テストが決めたもの）：
//   features/threads の ThreadPane（と ThreadLayout）は renderReplyAction を受け取り、返信の行ごとに呼ぶ（引数は
//     { reply, parentMessageId, roomId, caseId, writable }。writable は「参加していて部屋に書き込める・アーカイブでない」）。
//   features/cases の index.ts が renderCaseDecisionShare を公開する（caseId が null なら何も出さない）。
//   ボタン：名前に「案件全体に共有」を含む button（aria-label「{投稿者}の返信を案件全体に共有」）。writable で未削除の返信だけ。
//   確認画面：dialog「決定事項を案件全体に共有」。共有先は「{案件番号}　{件名}」の文字（入力欄にしない）。textbox「決定文」（初期値は返信の本文）。
//     注意書き NOTE（下）。button「共有する」「キャンセル」。送信中は両方押せない。
//   成功：dialog を閉じ、role=status「案件全体に共有しました」。
//   失敗：role=alert。成否不明（応答なし・5xx）は UNKNOWN を含める。409 はサーバーの文を出し、以後「共有する」を押せない。
//   403・404（送信・概要）：共有先と決定文を出さず、LOST を出す。
//   概要が終了：CLOSED を出し、送れない。確認中に元の返信が削除済みになったら DELETED を出し、送れない。
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  outsiderSummary,
  respondCases,
} from "../../test/case-handlers";
import {
  apiErrorResponse,
  message,
  OTHER_AUTHOR,
  reply,
  respondReplies,
  type TestMessage,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { requestAccessLossReload } from "../access-loss";
import { authKeys } from "../auth";
import { messageKeys, type ThreadRepliesData } from "../messages";
import { ThreadPane } from "../threads";
import { caseKeys } from "./api/query-keys";
import { startCaseParticipationPeriod } from "./case-access-loss-monitor";
import { renderCaseDecisionShare } from "./index";

const N = 561;
const CASE_ID = caseId(N);
const ROOM = caseRoomId(N);
const NOTE = "元の返信を後から編集・削除しても、共有した内容は変わりません";
const SUCCESS = "案件全体に共有しました";
const UNKNOWN = "案件のやり取りで投稿されたかを確かめてから";
const LOST = "この案件に投稿できなくなったため、共有を中止しました";
const CLOSED = "終了した案件のため、共有できません";
const DELETED = "元の返信が削除されたため、共有できません";
const NOT_WRITABLE = "この案件のやり取りに今は投稿できないため、共有できません";
const RECHECK = "確かめ直す";
const STALE = "確かめている間に参加の状態が変わりました。確かめ直してください";
const BLANK = "決定文を入力してください";
const TOO_LONG = "見出しとリンクを含めて4000文字以内にしてください";
const SHARE = /案件全体に共有/;
// 共有先は「{案件番号}　{件名}」（全角の空白）。Testing Library は要素の文字の空白を半角1つにそろえて比べるため、比べる側も半角で書く
const DESTINATION = `${caseNumberOf(N)} ${caseTitle(N)}`;

const PARENT = message(1, {
  roomId: ROOM,
  body: "[UNIT_TEST]561見積書の初版",
  author: { id: SELF.id, displayName: SELF.displayName },
});
const THEIRS = reply(PARENT, 2, {
  body: "[UNIT_TEST]561取り外しと搬出を含みます",
  author: OTHER_AUTHOR,
});
const MINE = reply(PARENT, 3, {
  body: "[UNIT_TEST]561承知しました",
  author: { id: SELF.id, displayName: SELF.displayName },
});

type RoomPost = {
  roomId: string;
  body: string;
  mentions?: unknown;
  attachmentIds?: unknown;
};

/** 部屋への投稿（POST /api/rooms/:roomId/messages）を記録する。respond で応答を替えられる */
function recordRoomPosts(
  respond: () => Promise<Response> | Response = () =>
    HttpResponse.json(
      {
        id: "01JTESTMSG9999999999999999",
        roomId: ROOM,
        createdAt: "2026-12-22T00:00:00.000Z",
      },
      { status: 201 },
    ),
) {
  const posts: RoomPost[] = [];
  server.use(
    http.post("/api/rooms/:roomId/messages", async ({ params, request }) => {
      const json = (await request.json()) as Omit<RoomPost, "roomId">;
      posts.push({ roomId: String(params.roomId), ...json });
      return respond();
    }),
  );
  return posts;
}

function build(
  options: {
    replies?: TestMessage[];
    caseId?: string | null;
    replyBlockedReason?: string | null;
    joined?: boolean;
    roomWritable?: boolean;
    summary?: ReturnType<typeof caseSummary> | null;
    fakeTimers?: boolean;
  } = {},
) {
  respondCases({
    summaries:
      options.summary === null ? [] : [options.summary ?? caseSummary(N)],
  });
  const thread = respondReplies({
    parent: PARENT,
    replies: options.replies ?? [THEIRS, MINE],
    caseRoom: options.caseId !== null,
    caseId: options.caseId === undefined ? CASE_ID : options.caseId,
    replyBlockedReason: options.replyBlockedReason ?? null,
    joined: options.joined ?? true,
    roomWritable: options.roomWritable ?? true,
  });
  const view = renderInApp(
    <ThreadPane
      parentMessageId={PARENT.id}
      renderReplyAction={renderCaseDecisionShare}
    />,
    {
      path: `/threads?thread=${PARENT.id}`,
      fakeTimers: options.fakeTimers,
    },
  );
  return { ...view, thread };
}

const replyLog = () => screen.getByRole("log", { name: "返信一覧" });
const rowOf = (text: string) => {
  const row = within(replyLog())
    .getAllByRole("listitem")
    .find((li) => (li.textContent ?? "").includes(text));
  if (row === undefined) throw new Error(`「${text}」の行がありません`);
  return row;
};
const dialog = () =>
  screen.getByRole("dialog", { name: "決定事項を案件全体に共有" });
const decisionBox = () =>
  within(dialog()).getByRole<HTMLTextAreaElement>("textbox", {
    name: "決定文",
  });
const submit = () => within(dialog()).getByRole("button", { name: "共有する" });

async function openShare(
  user: ReturnType<typeof renderInApp>["user"],
  replyText = "取り外しと搬出",
) {
  await screen.findByText(new RegExp(replyText));
  await user.click(
    within(rowOf(replyText)).getByRole("button", { name: SHARE }),
  );
  return dialog();
}

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#561 AC-1 「案件全体に共有」を出す条件", () => {
  it("#561 AC-1: 進行中の案件の参加者には、他人と自分の未削除の返信に出し、親には出さない", async () => {
    build();
    await screen.findByText(/取り外しと搬出/);
    expect(
      within(rowOf("取り外しと搬出")).getByRole("button", {
        name: `${OTHER_AUTHOR.displayName}の返信を案件全体に共有`,
      }),
    ).toBeDefined();
    expect(
      within(rowOf("承知しました")).getByRole("button", {
        name: `${SELF.displayName}の返信を案件全体に共有`,
      }),
    ).toBeDefined();
    expect(screen.getAllByRole("button", { name: SHARE })).toHaveLength(2);
  });

  it("#561 AC-1: 削除済みの返信には出さない", async () => {
    const deleted = reply(PARENT, 4, {
      body: null,
      deleted: true,
      author: OTHER_AUTHOR,
    });
    build({ replies: [deleted, MINE] });
    await screen.findByText(/承知しました/);
    expect(screen.getAllByRole("button", { name: SHARE })).toHaveLength(1);
  });

  it.each([
    ["通常のチャンネル・DM（案件の部屋でない）", { caseId: null }],
    [
      "終了した案件",
      { replyBlockedReason: "case_closed", roomWritable: false },
    ],
    [
      "参加していない（閲覧だけ）",
      { replyBlockedReason: "not_joined", joined: false, roomWritable: false },
    ],
    [
      "読み取り専用（部署が無効）",
      { replyBlockedReason: "read_only", roomWritable: false },
    ],
  ] as const)("#561 AC-1: %s では出さない", async (_label, options) => {
    build(options);
    await screen.findByText(/取り外しと搬出/);
    expect(screen.queryByRole("button", { name: SHARE })).toBeNull();
  });

  it("#561 AC-1: アーカイブが届いたら出さない", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { thread } = build({ fakeTimers: true });
    await screen.findByText(/取り外しと搬出/);
    expect(screen.getAllByRole("button", { name: SHARE })).toHaveLength(2);
    thread.archived = true;
    thread.replies.push(reply(PARENT, 5, { author: OTHER_AUTHOR }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: SHARE })).toBeNull(),
    );
  });
});

describe("#561 AC-2 確認画面", () => {
  it("#561 AC-2・AC-3: 共有先（案件番号と件名）を文字で固定して出し、決定文の初期値は返信の本文。注意書きを出す", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    const shown = await openShare(user);
    expect(await within(shown).findByText(DESTINATION)).toBeDefined();
    // 宛先を変える入力欄はない（決定文だけ）
    expect(within(shown).getAllByRole("textbox")).toHaveLength(1);
    expect(within(shown).queryByRole("combobox")).toBeNull();
    expect(decisionBox().value).toBe("[UNIT_TEST]561取り外しと搬出を含みます");
    expect(within(shown).getByText(new RegExp(NOTE))).toBeDefined();
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-2: 決定文は送る前に編集できる", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.clear(decisionBox());
    await user.type(decisionBox(), "[[UNIT_TEST]561決定：処分は別見積もり");
    await user.click(submit());
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]?.body).toContain("> [UNIT_TEST]561決定：処分は別見積もり");
    expect(posts[0]?.body).not.toContain("取り外しと搬出を含みます");
  });

  it("#561 AC-2: 添付だけの返信は決定文が空で始まり、入力するまで送れない", async () => {
    const attachmentOnly = reply(PARENT, 6, {
      body: "",
      author: OTHER_AUTHOR,
      attachments: [
        {
          id: "01JTESTATT5610000000000001",
          name: "range-561.xlsx",
          kind: "document",
          contentType: "application/octet-stream",
          size: 10,
        },
      ],
    });
    const posts = recordRoomPosts();
    const { user } = build({ replies: [attachmentOnly] });
    await screen.findByText("range-561.xlsx");
    await user.click(
      within(rowOf("range-561.xlsx")).getByRole("button", { name: SHARE }),
    );
    await screen.findByText(DESTINATION);
    expect(decisionBox().value).toBe("");
    expect(within(dialog()).getByText(BLANK)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    await user.type(decisionBox(), "[[UNIT_TEST]561範囲は確認表のとおり");
    expect(submit()).toHaveProperty("disabled", false);
    await user.click(submit());
    await waitFor(() => expect(posts).toHaveLength(1));
    // 添付は引き継がない
    expect(posts[0]?.attachmentIds ?? []).toEqual([]);
  });

  it("#561 AC-2: キャンセルで投稿は増えず、返信の入力欄の書きかけもそのまま", async () => {
    const posts = recordRoomPosts();
    const { user, thread } = build();
    await screen.findByText(/取り外しと搬出/);
    const replyBox = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "返信",
    });
    await user.type(replyBox, "[[UNIT_TEST]561書きかけの返信");
    await openShare(user);
    await user.click(
      within(dialog()).getByRole("button", { name: "キャンセル" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts).toHaveLength(0);
    expect(thread.posts).toHaveLength(0);
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "返信" }).value,
    ).toBe("[UNIT_TEST]561書きかけの返信");
  });

  it("#561 AC-2: 決定文を変えたまま閉じようとすると、ページの離脱を止める", async () => {
    const { user } = build();
    await openShare(user);
    await user.type(decisionBox(), "追記");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("#561 AC-3・AC-4 共有の送信", () => {
  it("#561 AC-3・AC-4: 同じ案件の部屋に、本人の通常の投稿を1件だけ送る（返信は送らず、メンション・添付なし）", async () => {
    const posts = recordRoomPosts();
    const { user, thread } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.click(submit());
    const done = await screen.findByText(SUCCESS);
    expect(done.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts).toHaveLength(1);
    expect(thread.posts).toHaveLength(0);
    const sent = posts[0];
    expect(sent?.roomId).toBe(ROOM);
    expect(sent?.mentions ?? []).toEqual([]);
    expect(sent?.attachmentIds ?? []).toEqual([]);
    expect(sent?.body).toBe(`**【決定事項】**

> [UNIT_TEST]561取り外しと搬出を含みます

[元のスレッドを開く](${window.location.origin}/cases/${CASE_ID}?thread=${PARENT.id}&reply=${THEIRS.id})`);
  });

  it("#561 AC-3: 確認中に元の返信が編集されても、決定文は開いた時点の本文のまま", async () => {
    const { user, client } = build();
    await openShare(user);
    act(() => {
      client.setQueryData<ThreadRepliesData>(
        messageKeys.thread(PARENT.id),
        (data) =>
          data && {
            ...data,
            replies: data.replies.map((item) =>
              item.id === THEIRS.id
                ? { ...item, body: "[UNIT_TEST]561後からの編集" }
                : item,
            ),
          },
      );
    });
    await screen.findByText(/後からの編集/);
    expect(decisionBox().value).toBe("[UNIT_TEST]561取り外しと搬出を含みます");
  });
});

describe("#561 AC-5 送れない本文・二重押下・失敗", () => {
  it("#561 AC-5: 空白だけの決定文は送れない", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await openShare(user);
    await user.clear(decisionBox());
    await user.type(decisionBox(), "   ");
    expect(within(dialog()).getByText(BLANK)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-5: 見出し・リンクを含めて上限を超える決定文は送れない", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    // 決定文だけなら上限内でも、見出し・リンクを足すと超える長さ
    fireEvent.change(decisionBox(), { target: { value: "あ".repeat(3990) } });
    expect(within(dialog()).getByText(TOO_LONG)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-5: 続けて押しても送るのは1件で、送信中は押せない", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts = recordRoomPosts(async () => {
      await held;
      return HttpResponse.json(
        {
          id: "01JTESTMSG9999999999999999",
          roomId: ROOM,
          createdAt: "2026-12-22T00:00:00.000Z",
        },
        { status: 201 },
      );
    });
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    const button = submit();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(submit()).toHaveProperty("disabled", true));
    expect(
      within(dialog()).getByRole("button", { name: "キャンセル" }),
    ).toHaveProperty("disabled", true);
    await waitFor(() => expect(posts).toHaveLength(1));
    release();
    await screen.findByText(SUCCESS);
    expect(posts).toHaveLength(1);
  });

  it("#561 AC-5: 500 では成功と出さず、確かめを案内し、時間がたっても再送しない", async () => {
    const posts = recordRoomPosts(() =>
      apiErrorResponse(500, "INTERNAL", "サーバーでエラーが発生しました"),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = build({ fakeTimers: true });
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.click(submit());
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain(UNKNOWN);
    expect(screen.queryByText(SUCCESS)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(posts).toHaveLength(1);
    // 決定文は残り、利用者が自分で押し直せる
    expect(decisionBox().value).toBe("[UNIT_TEST]561取り外しと搬出を含みます");
  });

  it("#561 AC-5: 応答がない（通信の失敗）ときも、成否不明として確かめを案内する", async () => {
    const posts = recordRoomPosts(() => HttpResponse.error());
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.click(submit());
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain(UNKNOWN);
    expect(screen.queryByText(SUCCESS)).toBeNull();
    expect(posts).toHaveLength(1);
  });
});

describe("#561 AC-6 確認中の状態の変化", () => {
  it("#561 AC-6: 送信が 409（案件が終了した）なら理由を出し、以後は送れない", async () => {
    const posts = recordRoomPosts(() =>
      apiErrorResponse(409, "CONFLICT", "終了した案件には投稿できません"),
    );
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.click(submit());
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain("終了した案件には投稿できません");
    expect(screen.queryByText(SUCCESS)).toBeNull();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(1);
  });

  it("#561 AC-6: 概要が終了なら、終了の理由を出して送れない", async () => {
    const posts = recordRoomPosts();
    const { user } = build({ summary: caseSummary(N, { status: "closed" }) });
    await openShare(user);
    expect(await within(dialog()).findByText(CLOSED)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-6: 概要が参加者でない・部屋が違うなら送れない", async () => {
    const posts = recordRoomPosts();
    const { user } = build({
      summary: caseSummary(N, { channelId: caseRoomId(N + 1) }),
    });
    await openShare(user);
    expect(await within(dialog()).findByText(LOST)).toBeDefined();
    expect(
      within(dialog()).queryByRole("button", { name: "共有する" }),
    ).toBeNull();
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-6: 送信が 403（参加資格を失った）なら、共有先と決定文を隠して中止を伝える", async () => {
    recordRoomPosts(() =>
      apiErrorResponse(403, "FORBIDDEN", "参加者だけが見られます（非公開）"),
    );
    const { user } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    await user.click(submit());
    expect(await within(dialog()).findByText(LOST)).toBeDefined();
    expect(within(dialog()).queryByText(new RegExp(caseTitle(N)))).toBeNull();
    expect(within(dialog()).queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(SUCCESS)).toBeNull();
  });

  it("#561 AC-6: 確認中に元の返信が削除済みと分かったら、送れない", async () => {
    const posts = recordRoomPosts();
    const { user, client } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    act(() => {
      client.setQueryData<ThreadRepliesData>(
        messageKeys.thread(PARENT.id),
        (data) =>
          data && {
            ...data,
            replies: data.replies.map((item) =>
              item.id === THEIRS.id
                ? { ...item, deleted: true, body: null }
                : item,
            ),
          },
      );
    });
    expect(await within(dialog()).findByText(DELETED)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });
});

describe("#561 AC-6 確認のための最新の確かめ", () => {
  it("#561 AC-6: 確認中に返信の取得で書き込めなくなったと分かったら、その時点で送れなくし、確かめ直して理由を出す", async () => {
    const posts = recordRoomPosts();
    const { user, client, thread } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    expect(submit()).toHaveProperty("disabled", false);
    // 別の社員が案件を終了した。確かめ直しの答えは、送れないことを確かめるまで止めておく
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.get(`/api/cases/${CASE_ID}`, async () => {
        await gate;
        return HttpResponse.json(caseSummary(N, { status: "closed" }));
      }),
    );
    thread.roomWritable = false;
    thread.replyBlockedReason = "case_closed";
    await act(async () => {
      await client.refetchQueries({ queryKey: messageKeys.thread(PARENT.id) });
    });
    // 確かめ直しの答え（終了）が届く前に、返信の取得の答えだけで送れなくなる
    await waitFor(() => expect(submit()).toHaveProperty("disabled", true));
    expect(within(dialog()).getByText(NOT_WRITABLE)).toBeDefined();
    act(() => release());
    expect(await within(dialog()).findByText(CLOSED)).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });

  it.each([
    ["参加者でなくなった", () => HttpResponse.json(outsiderSummary(N))],
    [
      "案件が見えない（404）",
      () => apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]見つかりません"),
    ],
  ])(
    "#561 AC-6: 確認の概要で%sと確定したら、次の取得を待たずに、既存の資格の喪失の確定（スレッドの片付けと読み込み直し）に進む",
    async (_label, respond) => {
      vi.mocked(requestAccessLossReload).mockClear();
      const posts = recordRoomPosts();
      const { user, client } = build();
      await screen.findByText(/取り外しと搬出/);
      server.use(
        http.get(`/api/cases/${CASE_ID}`, respond),
        // 返信の取り直しは答えない（次の取得の成功を待たずに隠すことを確かめる）
        http.get(`/api/messages/${PARENT.id}/replies`, async () => {
          await delay("infinite");
        }),
      );
      await openShare(user);
      // 既存の資格の喪失の確定（settleVerifiedCaseAccess）に渡る：この部屋のスレッドを片付け、読み込み直しを求める。
      // 読み込み直しを待つ間は、境界（AccessLossBoundary）が画面全体を隠す（test/setup.ts で入口を差し替えているため、ここでは呼ばれたことを確かめる）
      await waitFor(() =>
        expect(requestAccessLossReload).toHaveBeenCalledWith(client, {
          ownerId: SELF.id,
          reason: "lost",
          // 151-b：読み込み直しの要求に、喪失した案件を添える（case-access-loss-monitor.ts の requestLostReload）
          caseId: CASE_ID,
        }),
      );
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1);
      expect(
        client.getQueryData(messageKeys.thread(PARENT.id)),
      ).toBeUndefined();
      expect(posts).toHaveLength(0);
    },
  );

  it("#561 AC-6: 確認の取得に失敗したら、古い概要があっても送れず、確かめ直して成功すれば送れる。画面の概要の状態は変えない", async () => {
    const posts = recordRoomPosts();
    const { user, client } = build();
    // 画面（S-17 の親など）が持っている古い概要
    const pageKey = caseKeys.summary(SELF.id, CASE_ID);
    client.setQueryData(pageKey, caseSummary(N));
    await screen.findByText(/取り外しと搬出/);
    let fail = true;
    server.use(
      http.get(`/api/cases/${CASE_ID}`, () =>
        fail
          ? apiErrorResponse(500, "INTERNAL", "[UNIT_TEST]一時的な失敗")
          : HttpResponse.json(caseSummary(N)),
      ),
    );
    await openShare(user);
    const recheck = await within(dialog()).findByRole("button", {
      name: RECHECK,
    });
    expect(submit()).toHaveProperty("disabled", true);
    expect(within(dialog()).queryByText(DESTINATION)).toBeNull();
    const pageState = client.getQueryState(pageKey);
    expect(pageState?.status).toBe("success");
    expect(pageState?.error).toBeNull();
    fail = false;
    await user.click(recheck);
    expect(await within(dialog()).findByText(DESTINATION)).toBeDefined();
    await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
    await user.click(submit());
    await screen.findByText(SUCCESS);
    expect(posts).toHaveLength(1);
  });

  it("#561 AC-6: 確かめが終わるまでは送れない", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await screen.findByText(/取り外しと搬出/);
    server.use(
      http.get(`/api/cases/${CASE_ID}`, async () => {
        await delay("infinite");
      }),
    );
    await openShare(user);
    expect(within(dialog()).getByText("共有先を確かめています")).toBeDefined();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-2: 確認画面は返信一覧（読み上げの領域 role=log）の外に出し、入力ごとの残りの文字数を新着として読み上げさせない", async () => {
    const { user } = build();
    await openShare(user);
    expect(replyLog().contains(dialog())).toBe(false);
    expect(dialog().closest("[aria-live]")).toBeNull();
  });
});

describe("#561 AC-6 確かめの答えと、その時点の参加の期間・利用者", () => {
  it("#561 AC-6: 確かめの間に参加者に戻ったと分かったら、古い非参加の答えで片付けず、確かめ直しを案内する", async () => {
    vi.mocked(requestAccessLossReload).mockClear();
    const posts = recordRoomPosts();
    const { user, client } = build();
    await screen.findByText(/取り外しと搬出/);
    // 返信の入力欄の書きかけ（古い答えで消されないこと）
    await user.type(
      screen.getByRole("textbox", { name: "返信" }),
      "[[UNIT_TEST]561返信の書きかけ",
    );
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    server.use(
      http.get(`/api/cases/${CASE_ID}`, async () => {
        calls += 1;
        if (calls > 1) return HttpResponse.json(caseSummary(N));
        await gate;
        return HttpResponse.json(outsiderSummary(N));
      }),
    );
    await openShare(user);
    // 答えが届く前に、別の確かめ（案件の画面など）が、参加者に戻ったと確かめた
    act(() => startCaseParticipationPeriod(client, SELF.id, CASE_ID));
    act(() => release());
    expect(await within(dialog()).findByText(STALE)).toBeDefined();
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(client.getQueryData(messageKeys.thread(PARENT.id))).toBeDefined();
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "返信" }).value,
    ).toBe("[UNIT_TEST]561返信の書きかけ");
    await user.click(within(dialog()).getByRole("button", { name: RECHECK }));
    expect(await within(dialog()).findByText(DESTINATION)).toBeDefined();
    await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
    expect(requestAccessLossReload).not.toHaveBeenCalled();
    expect(posts).toHaveLength(0);
  });

  it("#561 AC-6: 確認中にログインの利用者が替わったら、確認画面を閉じ、前の利用者の名前で送らない", async () => {
    const posts = recordRoomPosts();
    const { user, client } = build();
    await openShare(user);
    await screen.findByText(DESTINATION);
    act(() => {
      client.setQueryData(authKeys.session, {
        user: {
          id: "01JTESTUSER000000000000561",
          displayName: "testuser_561_other",
          loginId: "testuser_561_other",
        },
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: new Date(Date.now() - 60_000).toISOString(),
      });
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "決定事項を案件全体に共有" }),
      ).toBeNull(),
    );
    expect(posts).toHaveLength(0);
  });
});
