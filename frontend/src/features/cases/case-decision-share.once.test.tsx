// #564 AC-1〜AC-4：決定共有の確認画面の「共有する」の1回の操作ごとに、操作の番号（decisionShareKey、UUID の形）を1つ付けて送る
// （実装より先に書く試験。修正前は番号を送らないため失敗する）。
// この層で確かめるもの：押下1回で番号1つ・送信中の二度押しでも送信1回・番号1つ・応答がないときは自動で送り直さない・
//   本人の押し直しや開き直し（手動の再共有）は別の番号・409 はサーバーの文を出して成功と言わない・返信の送信には番号を付けない。
// サーバー側の重複の防止は backend の routes/messages.decision-share-once.test.ts で確かめ、ここでは重ねない。
// 入力の項目名 decisionShareKey は設計の案に合わせた仮の名前（公開 API の確定ではない。変わったら合わせる）。
// ThreadPane に features/cases の renderCaseDecisionShare を差し込んで描く。API は MSW。データは架空（[UNIT_TEST]）。
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  respondCases,
} from "../../test/case-handlers";
import {
  apiErrorResponse,
  message,
  OTHER_AUTHOR,
  reply,
  respondReplies,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf } from "../../test/thread-harness";
import { ThreadPane } from "../threads";
import { renderCaseDecisionShare } from "./index";

const N = 564;
const ROOM = caseRoomId(N);
const SUCCESS = "案件全体に共有しました";
const UNKNOWN = "案件のやり取りで投稿されたかを確かめてから";
const SHARE = /案件全体に共有/;
const DESTINATION = `${caseNumberOf(N)} ${caseTitle(N)}`;
/** UUID の形（版は問わない） */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PARENT = message(1, { roomId: ROOM, body: "[UNIT_TEST]564見積書の初版" });
const THEIRS = reply(PARENT, 2, {
  body: "[UNIT_TEST]564取り外しと搬出を含みます",
  author: OTHER_AUTHOR,
});

type Sent = Record<string, unknown>;

const created = () =>
  HttpResponse.json(
    {
      id: "01JTESTMSG5640000000000001",
      roomId: ROOM,
      createdAt: "2026-12-23T00:00:00.000Z",
    },
    { status: 201 },
  );

/** 部屋への投稿の本文（JSON 全体）を記録する */
function recordRoomPosts(
  respond: () => Promise<Response> | Response = created,
) {
  const posts: Sent[] = [];
  server.use(
    http.post("/api/rooms/:roomId/messages", async ({ request }) => {
      posts.push((await request.json()) as Sent);
      return respond();
    }),
  );
  return posts;
}

/** 返信の要求の本文（JSON 全体）を記録し、応答は後の模擬に任せる */
function recordReplyPosts() {
  const replies: Sent[] = [];
  server.use(
    http.post("/api/messages/:messageId/replies", async ({ request }) => {
      replies.push((await request.clone().json()) as Sent);
      return undefined;
    }),
  );
  return replies;
}

function build(options: { fakeTimers?: boolean } = {}) {
  respondCases({ summaries: [caseSummary(N)] });
  respondReplies({
    parent: PARENT,
    replies: [THEIRS],
    caseRoom: true,
    caseId: caseId(N),
  });
  return renderInApp(
    <ThreadPane
      parentMessageId={PARENT.id}
      renderReplyAction={renderCaseDecisionShare}
    />,
    { path: `/threads?thread=${PARENT.id}`, fakeTimers: options.fakeTimers },
  );
}

const dialog = () =>
  screen.getByRole("dialog", { name: "決定事項を案件全体に共有" });
const submit = () => within(dialog()).getByRole("button", { name: "共有する" });

async function openShare(user: ReturnType<typeof renderInApp>["user"]) {
  await screen.findByText(/取り外しと搬出/);
  await user.click(screen.getByRole("button", { name: SHARE }));
  await within(dialog()).findByText(DESTINATION);
  await waitFor(() => expect(submit()).toHaveProperty("disabled", false));
}

const keyOf = (sent: Sent | undefined) => sent?.decisionShareKey;

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("#564 AC-1 共有の1回の操作に番号を1つ付ける", () => {
  it("#564 AC-1: 「共有する」を1回押すと、UUID の形の番号を1つ付けた投稿を1件送る（メンションは空・添付なし）", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await openShare(user);
    await user.click(submit());
    await screen.findByText(SUCCESS);
    expect(posts).toHaveLength(1);
    expect(keyOf(posts[0])).toEqual(expect.stringMatching(UUID));
    expect(posts[0]?.mentions ?? []).toEqual([]);
    expect(posts[0]?.attachmentIds).toBeUndefined();
  });

  it("#564 AC-1: 送信中に続けて押しても、送るのは1件で、番号も1つ", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const posts = recordRoomPosts(async () => {
      await held;
      return created();
    });
    const { user } = build();
    await openShare(user);
    const button = submit();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(posts).toHaveLength(1));
    release();
    await screen.findByText(SUCCESS);
    expect(posts).toHaveLength(1);
    expect(keyOf(posts[0])).toEqual(expect.stringMatching(UUID));
  });

  it("#564 AC-1・AC-2: 応答がないときは成否不明を案内し、時間がたっても自動で送り直さない。本人が押し直すと別の番号で送る", async () => {
    const posts = recordRoomPosts(() => HttpResponse.error());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { user } = build({ fakeTimers: true });
    await openShare(user);
    await user.click(submit());
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain(UNKNOWN);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(posts).toHaveLength(1);
    const firstKey = keyOf(posts[0]);
    expect(firstKey).toEqual(expect.stringMatching(UUID));
    await user.click(submit());
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(keyOf(posts[1])).toEqual(expect.stringMatching(UUID));
    expect(keyOf(posts[1])).not.toBe(firstKey);
  });
});

describe("#564 AC-2 本人が改めて共有する", () => {
  it("#564 AC-2: 共有の後に確認画面を開き直して同じ本文で共有すると、別の番号で送る", async () => {
    const posts = recordRoomPosts();
    const { user } = build();
    await openShare(user);
    await user.click(submit());
    await screen.findByText(SUCCESS);
    await openShare(user);
    await user.click(submit());
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.body).toBe(posts[0]?.body);
    expect(keyOf(posts[0])).toEqual(expect.stringMatching(UUID));
    expect(keyOf(posts[1])).toEqual(expect.stringMatching(UUID));
    expect(keyOf(posts[1])).not.toBe(keyOf(posts[0]));
  });
});

describe("#564 AC-1 同じ番号で中身が違うと断られたとき（409）", () => {
  it("#564 AC-1: 409 ならサーバーの文を出し、成功と言わず、送り直さない（送った要求には番号が付いている）", async () => {
    const text = "[UNIT_TEST]564この共有は受け付けられませんでした";
    const posts = recordRoomPosts(() =>
      apiErrorResponse(409, "CONFLICT", text),
    );
    const { user } = build();
    await openShare(user);
    await user.click(submit());
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain(text);
    expect(screen.queryByText(SUCCESS)).toBeNull();
    expect(submit()).toHaveProperty("disabled", true);
    expect(posts).toHaveLength(1);
    expect(keyOf(posts[0])).toEqual(expect.stringMatching(UUID));
  });
});

describe("#564 AC-3 返信の送信には番号を付けない（正常対照。修正前から通る）", () => {
  it("#564 AC-3: 同じスレッドの返信の入力欄から送る返信には、decisionShareKey を付けない", async () => {
    const { user } = build();
    // 返信の模擬（build の中）より後に登録し、先に本文を記録する
    const replies = recordReplyPosts();
    await screen.findByText(/取り外しと搬出/);
    await user.type(
      screen.getByRole("textbox", { name: "返信" }),
      "[[UNIT_TEST]564通常の返信",
    );
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(replies).toHaveLength(1));
    expect(replies[0]).not.toHaveProperty("decisionShareKey");
  });
});
