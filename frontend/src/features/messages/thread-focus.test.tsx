import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  type TestMessage,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp } from "../../test/thread-harness";
import { ThreadLayout } from "../threads";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const FILE = {
  id: "01JTEST43600000000000000F1",
  name: "[UNIT_TEST]資料436.txt",
  kind: "document",
  contentType: "text/plain",
  size: 3,
} as const;
const PARENT = message(1, { attachments: [FILE] });
const LATEST = reply(PARENT, 50);
const OLDER = reply(PARENT, 20, { attachments: [FILE] });
const MARK = "整理スペースに登録したファイル";
const FIRST_CURSOR = "old-1";
const missingId = reply(PARENT, 2).id;

function page(items: TestMessage[], nextCursor: string | null = null) {
  return HttpResponse.json({
    items,
    nextCursor,
    hasMore: false,
    parent: PARENT,
    joined: true,
    roomWritable: true,
    caseRoom: false,
    caseId: null,
    replyBlockedReason: null,
  });
}

function respond(
  older: (cursor: string, signal: AbortSignal) => Response | Promise<Response>,
  options: { latest?: TestMessage[]; cursor?: string | null } = {},
) {
  const cursors: string[] = [];
  respondThreadReadOnly();
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) => {
      const url = new URL(request.url);
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null) {
        cursors.push(cursor);
        return older(cursor, request.signal);
      }
      if (url.searchParams.has("after")) return page([]);
      return page(
        options.latest ?? [LATEST],
        options.cursor === undefined ? FIRST_CURSOR : options.cursor,
      );
    }),
  );
  return cursors;
}

function open(focus?: string, file?: string) {
  const params = new URLSearchParams({ thread: PARENT.id, tab: "1" });
  if (focus !== undefined) params.set("focus", focus);
  if (file !== undefined) params.set("file", file);
  return renderInApp(
    <ThreadLayout roomId={PARENT.roomId}>{null}</ThreadLayout>,
    {
      path: `/channels/${PARENT.roomId}?${params}`,
    },
  );
}

function rowContaining(text: string) {
  const row = screen.getByText(text, { exact: true }).closest("li");
  if (row === null) throw new Error("対象の投稿の行がありません");
  return row;
}

async function olderButton() {
  return screen.findByRole("button", { name: "以前の返信を表示" });
}

it("#436 2-8 AC-3 FE-14: 以前の返信を取得中はボタンが押せず、応答後は古い順に並ぶ", async () => {
  const pending = deferred<Response>();
  const cursors = respond(() => pending.promise);
  const { user } = open();
  const button = await olderButton();
  await user.click(button);
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
  pending.resolve(page([OLDER]));
  const log = screen.getByRole("log", { name: "返信一覧" });
  await within(log).findByText(OLDER.body ?? "");
  expect(OLDER.body).not.toBeNull();
  expect(log.textContent?.indexOf(OLDER.body ?? "")).toBeLessThan(
    log.textContent?.indexOf(LATEST.body ?? "") ?? 0,
  );
  expect(cursors).toEqual([FIRST_CURSOR]);
  expect(button.isConnected).toBe(false);
});

it.each(["parent", "latest", "older"] as const)(
  "#436 2-8 AC-3 FE-17〜19: %s の対象行へフォーカスし、その行の添付だけに印を付ける",
  async (position) => {
    const target =
      position === "parent" ? PARENT : position === "latest" ? LATEST : OLDER;
    const cursors = respond(() => page([OLDER]), {
      latest: [{ ...LATEST, attachments: [FILE] }],
    });
    open(target.id, FILE.id);
    await waitFor(() =>
      expect(document.activeElement).toBe(rowContaining(target.body ?? "")),
    );
    expect(
      within(rowContaining(target.body ?? "")).getByText(MARK),
    ).toBeDefined();
    expect(screen.getAllByText(MARK)).toHaveLength(1);
    expect(cursors).toEqual(position === "older" ? [FIRST_CURSOR] : []);
  },
);

it("#436 2-8 AC-3 FE-19: 自動取得は10ページで止まり、ボタンで続きを読める", async () => {
  const cursors = respond((cursor) => {
    const n = Number(cursor.slice(4));
    return n === 11
      ? page([OLDER])
      : page([reply(PARENT, 50 - n)], `old-${n + 1}`);
  });
  const { user } = open(OLDER.id, FILE.id);
  expect(
    await screen.findByText("目的の返信は、さらに前にあります"),
  ).toBeDefined();
  expect(cursors).toEqual(Array.from({ length: 10 }, (_, n) => `old-${n + 1}`));
  await user.click(await olderButton());
  await waitFor(() =>
    expect(document.activeElement).toBe(rowContaining(OLDER.body ?? "")),
  );
  expect(cursors.at(-1)).toBe("old-11");
  expect(screen.getByText(MARK)).toBeDefined();
});

it.each([
  {
    file: undefined,
    notice: "整理スペースに登録したメッセージは削除されています",
  },
  { file: FILE.id, notice: "登録したファイルは削除されています" },
])(
  "#436 2-8 AC-3・AC-6 FE-20: 削除済みの返信を示す。$notice",
  async ({ file, notice }) => {
    const cursors = respond(() =>
      page([{ ...OLDER, deleted: true, body: null, attachments: [] }], "old-2"),
    );
    open(OLDER.id, file);
    expect(await screen.findByText(notice)).toBeDefined();
    expect(document.activeElement).toBe(
      rowContaining("このメッセージは削除されました"),
    );
    expect(cursors).toEqual([FIRST_CURSOR]);
  },
);

it("#436 2-8 AC-3・AC-6 FE-20: 対象の行に添付がなければ削除されたことを示す", async () => {
  respond(() => page([OLDER]));
  open(LATEST.id, FILE.id);
  expect(
    await screen.findByText("登録したファイルは削除されています"),
  ).toBeDefined();
  expect(document.activeElement).toBe(rowContaining(LATEST.body ?? ""));
  expect(screen.queryByText(MARK)).toBeNull();
});

it("#436 2-8 AC-3 FE-20: 空の最後のページまでに対象がなければ案内して止まる", async () => {
  const cursors = respond(() => page([]));
  open(missingId);
  expect(
    (await screen.findByText("目的のメッセージが見つかりません")).getAttribute(
      "role",
    ),
  ).toBe("status");
  expect(cursors).toEqual([FIRST_CURSOR]);
  expect(screen.queryByRole("button", { name: "以前の返信を表示" })).toBeNull();
});

it("#436 2-8 AC-3 FE-20: 読み込みが失敗したら自動で再試行せず、取得済みの返信を残す", async () => {
  let fail = true;
  const cursors = respond(() =>
    fail
      ? apiErrorResponse(500, "INTERNAL_ERROR", "検証用の失敗")
      : page([OLDER]),
  );
  const { user } = open(OLDER.id);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "以前の返信を読み込めませんでした",
  );
  expect(screen.getByText(LATEST.body ?? "")).toBeDefined();
  expect(cursors).toEqual([FIRST_CURSOR]);
  fail = false;
  await user.click(await olderButton());
  await waitFor(() =>
    expect(document.activeElement).toBe(rowContaining(OLDER.body ?? "")),
  );
  expect(cursors).toEqual([FIRST_CURSOR, FIRST_CURSOR]);
});

it("#436 2-8 AC-3 FE-23: スレッドを閉じると位置指定を外し、古い返信の要求を中止する", async () => {
  const received = deferred<AbortSignal>();
  const pending = deferred<Response>();
  respond((_cursor, signal) => {
    received.resolve(signal);
    return pending.promise;
  });
  const { user } = open(OLDER.id, FILE.id);
  const close = await screen.findByRole("button", { name: "スレッドを閉じる" });
  await olderButton();
  const signal = await received.promise;
  await user.click(close);
  try {
    await waitFor(() => expect(signal.aborted).toBe(true));
    expect(screen.getByTestId("url").textContent).toBe(
      `/channels/${PARENT.roomId}?tab=1`,
    );
    expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
  } finally {
    pending.resolve(page([OLDER]));
  }
});
