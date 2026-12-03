import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  apiErrorResponse,
  message,
  reply,
  type TestMessage,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp } from "../../test/thread-harness";
import { ThreadLayout, useThreadParam } from "../threads";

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
const OTHER_FILE = {
  ...FILE,
  id: "01JTEST43600000000000000F2",
  name: "[UNIT_TEST]別の資料436.txt",
};
const PARENT = message(1, { attachments: [FILE, OTHER_FILE] });
const LATEST = reply(PARENT, 50);
const OLDER = reply(PARENT, 20, { attachments: [FILE] });
const MARK = "整理スペースに登録したファイル";
const FIRST_CURSOR = "old-1";
const missingId = reply(PARENT, 2).id;

function page(
  items: TestMessage[],
  nextCursor: string | null = null,
  parent: TestMessage = PARENT,
) {
  return HttpResponse.json({
    items,
    nextCursor,
    hasMore: false,
    parent,
    joined: true,
    roomWritable: true,
    caseRoom: false,
    caseId: null,
    replyBlockedReason: null,
  });
}

function respond(
  older: (cursor: string) => Response | Promise<Response>,
  options: {
    latest?: TestMessage[];
    cursor?: string | null;
    after?: () => Response;
    parent?: TestMessage;
  } = {},
) {
  const cursors: string[] = [];
  respondThreadReadOnly();
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) => {
      const url = new URL(request.url);
      const cursor = url.searchParams.get("cursor");
      if (cursor !== null) {
        cursors.push(cursor);
        return older(cursor);
      }
      if (url.searchParams.has("after")) return options.after?.() ?? page([]);
      return page(
        options.latest ?? [LATEST],
        options.cursor === undefined ? FIRST_CURSOR : options.cursor,
        options.parent,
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
    expect(screen.getByText(MARK).closest("li")?.textContent).toContain(
      FILE.name,
    );
    expect(screen.queryByText("登録したファイルは削除されています")).toBeNull();
    expect(cursors).toEqual(position === "older" ? [FIRST_CURSOR] : []);
  },
);

it("#436 2-8 AC-3 FE-19: 自動取得は10ページで止まり、ボタンで続きを読める", async () => {
  const first = deferred<Response>();
  const cursors = respond((cursor) => {
    const n = Number(cursor.slice(4));
    if (n === 1) return first.promise;
    return n === 11
      ? page([OLDER])
      : page([reply(PARENT, 50 - n)], `old-${n + 1}`);
  });
  const { user } = open(OLDER.id, FILE.id);
  try {
    await waitFor(() => expect(cursors).toEqual([FIRST_CURSOR]));
    expect(screen.queryByText("目的の返信は、さらに前にあります")).toBeNull();
  } finally {
    first.resolve(page([reply(PARENT, 49)], "old-2"));
  }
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

it("#436 2-8 AC-3 FE-17: スレッドを開いたときに対象の行をスクロールする", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollIntoView",
  );
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    value: scroll,
    configurable: true,
  });
  try {
    respond(() => page([]), { cursor: null });
    open(PARENT.id);
    await waitFor(() =>
      expect(document.activeElement).toBe(rowContaining(PARENT.body)),
    );
    expect(scroll).toHaveBeenCalledWith({ block: "nearest" });
    expect(scroll.mock.contexts[0]).toBe(rowContaining(PARENT.body));
    expect(
      screen.queryByText("整理スペースに登録したメッセージは削除されています"),
    ).toBeNull();
  } finally {
    if (descriptor === undefined)
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    else
      Object.defineProperty(
        HTMLElement.prototype,
        "scrollIntoView",
        descriptor,
      );
  }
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
    await waitFor(() =>
      expect(document.activeElement).toBe(
        rowContaining("このメッセージは削除されました"),
      ),
    );
    expect(cursors).toEqual([FIRST_CURSOR]);
  },
);

it("#436 2-8 AC-3・AC-6 FE-20: 対象の行に添付がなければ削除されたことを示す", async () => {
  respond(() => page([OLDER]), {
    latest: [{ ...LATEST, attachments: [OTHER_FILE] }],
  });
  open(LATEST.id, FILE.id);
  expect(
    await screen.findByText("登録したファイルは削除されています"),
  ).toBeDefined();
  await waitFor(() =>
    expect(document.activeElement).toBe(rowContaining(LATEST.body ?? "")),
  );
  expect(screen.queryByText(MARK)).toBeNull();
});

it("#436 2-8 AC-3 FE-14: 位置指定も古い返信もなければ読み込みの案内を出さない", async () => {
  const cursors = respond(() => page([]), { cursor: null });
  open();
  await screen.findByText(LATEST.body ?? "");
  expect(screen.queryByRole("button", { name: "以前の返信を表示" })).toBeNull();
  expect(screen.queryByText("目的のメッセージが見つかりません")).toBeNull();
  expect(cursors).toEqual([]);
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

it("#436 2-8 AC-3・AC-6 FE-20: 削除済みの親を示して古い返信を読まない", async () => {
  const cursors = respond(() => page([]), {
    parent: { ...PARENT, deleted: true, body: null, attachments: [] },
  });
  open(PARENT.id);
  expect(
    await screen.findByText(
      "整理スペースに登録したメッセージは削除されています",
    ),
  ).toBeDefined();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      rowContaining("このメッセージは削除されました"),
    ),
  );
  expect(cursors).toEqual([]);
});

it("#436 2-8 AC-3・AC-5 FE-16: 自動取得中に通常の取得が拒否されたら続きのページを要求しない", async () => {
  const pending = deferred<Response>();
  const cursors = respond(() => pending.promise, {
    after: () => apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]閲覧不可"),
  });
  const { client } = open(OLDER.id);
  const key = ["messages", "thread", PARENT.id];
  try {
    await waitFor(() => expect(cursors).toEqual([FIRST_CURSOR]));
    await act(() => client.refetchQueries({ queryKey: key, exact: true }));
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    await act(async () => pending.resolve(page([reply(PARENT, 30)], "old-2")));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(cursors).toEqual([FIRST_CURSOR]);
    expect(client.getQueryState(key)?.status).toBe("error");
  } finally {
    pending.resolve(page([]));
  }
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

it.each([
  { status: 401, code: "UNAUTHENTICATED" },
  { status: 409, code: "SESSION_USER_MISMATCH" },
])(
  "#436 2-8 AC-3・AC-5 FE-21: $code で自動取得を止める",
  async ({ status, code }) => {
    const pending = deferred<Response>();
    const cursors = respond(() => pending.promise);
    const { client } = open(OLDER.id);
    try {
      await waitFor(() => expect(cursors).toEqual([FIRST_CURSOR]));
      await act(async () =>
        pending.resolve(
          apiErrorResponse(status, code, "[UNIT_TEST] セッション失効"),
        ),
      );
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(cursors).toEqual([FIRST_CURSOR]);
      expect(screen.queryByText(/以前の返信を読み込めませんでした/)).toBeNull();
    } finally {
      pending.resolve(page([OLDER]));
    }
  },
);

it("#436 2-8 AC-3 FE-23: スレッドを閉じると位置指定を外し、古い返信の要求を中止する", async () => {
  // MSW は中止を Request.signal に反映しないため、ブラウザーの通信を止める呼び出しを確かめる。
  const abort = vi.spyOn(XMLHttpRequest.prototype, "abort");
  const received = deferred<void>();
  const pending = deferred<Response>();
  respond(() => {
    received.resolve();
    return pending.promise;
  });
  try {
    const { user } = open(OLDER.id, FILE.id);
    const close = await screen.findByRole("button", {
      name: "スレッドを閉じる",
    });
    await olderButton();
    await received.promise;
    await user.click(close);
    await waitFor(() => expect(abort).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("url").textContent).toBe(
      `/channels/${PARENT.roomId}?tab=1`,
    );
    expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
  } finally {
    pending.resolve(page([OLDER]));
    abort.mockRestore();
  }
});

it("#436 2-8 AC-3 FE-23: 別のスレッドを開くと投稿と添付の位置指定を外す", async () => {
  const another = message(99);
  function OpenAnother() {
    const { open } = useThreadParam();
    return (
      <button type="button" onClick={() => open(another.id)}>
        別のスレッドを開く
      </button>
    );
  }
  const query = new URLSearchParams({
    thread: PARENT.id,
    focus: PARENT.id,
    file: FILE.id,
    tab: "1",
  });
  const { user } = renderInApp(<OpenAnother />, {
    path: `/channels/${PARENT.roomId}?${query}`,
  });
  await user.click(screen.getByRole("button", { name: "別のスレッドを開く" }));
  const result = new URLSearchParams(
    screen.getByTestId("url").textContent?.split("?")[1],
  );
  expect([...result]).toEqual([
    ["thread", another.id],
    ["tab", "1"],
  ]);
});
