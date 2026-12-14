// #500 AC-1〜AC-3：開いているチャンネル（S-05）がアーカイブされたら、再読み込みなしで読むだけに変わり、
// 書きかけは選んでコピーできる欄に残り、送れない。2秒ごとの取得の archived が合図。API は MSW、データは架空。
import type { QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { respondAttachments, sizedFile } from "../../test/attachment-handlers";
import {
  ROOM_ID,
  apiErrorResponse,
  message,
  respondMessages,
  type MessageServer,
} from "../../test/message-handlers";
import { holdResponse } from "../../test/leave-guard-harness";
import { server } from "../../test/server";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import {
  respondChannelDetail,
  respondRoomRead,
  type DetailServer,
} from "../../test/archive-open-harness";
import { channelKeys } from "./api/query-keys";
import { ChannelDetailView } from "./index";

const NOTICE = "このチャンネルはアーカイブされています。読むことだけできます";
const DEPARTMENT_NOTICE = "部署が無効のため、このチャンネルは読み取り専用です";
const SEND_FAILED = "アーカイブされたため送信できませんでした";
const BODY = "[UNIT_TEST] #500 親の本文";
const DRAFT = "[UNIT_TEST] #500 書きかけ\n2行目";
const COPY_LABEL = "書きかけの文";
const DRAFT_KEY = `internal-system:draft:v1:${SELF.id}:room:${ROOM_ID}`;

let messages: MessageServer;
let detail: DetailServer;
let reads: string[];

const PARENT = message(1, { body: BODY });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  respondSelf();
  messages = respondMessages([PARENT]);
  detail = respondChannelDetail(ROOM_ID);
  reads = respondRoomRead(ROOM_ID);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function open() {
  return renderInApp(<ChannelDetailView channelId={ROOM_ID} />, {
    path: `/channels/${ROOM_ID}`,
    fakeTimers: true,
  });
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** 別の人がアーカイブし、次の2秒ごとの取得で届くまで進める */
async function archive() {
  messages.archived = true;
  detail.archived = true;
  await advance(2500);
}

const composer = () =>
  screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "メッセージ" });
const copyBox = () =>
  screen.queryByRole<HTMLTextAreaElement>("textbox", { name: COPY_LABEL });
const sendButton = () => screen.queryByRole("button", { name: "送信" });

/** userEvent.type は [ を特殊キーの指定として読むため、重ねて書く */
const typed = (text: string) => text.replaceAll("[", "[[");

async function openAndType(text = DRAFT) {
  const view = open();
  await screen.findByText(BODY);
  await view.user.type(
    await screen.findByRole("textbox", { name: "メッセージ" }),
    typed(text),
  );
  return view;
}

describe("#500 AC-1: 開いている画面が読むだけに変わる", () => {
  it("#500 AC-1: 次の取得で archived が届くと、再読み込みせずに案内が出て、入力欄と送信が消える", async () => {
    open();
    await screen.findByText(BODY);
    expect(composer()).not.toBeNull();
    const before = detail.reads;
    await archive();
    await waitFor(() => expect(composer()).toBeNull());
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.getByText("公開チャンネル（アーカイブ中）")).toBeDefined();
    expect(sendButton()).toBeNull();
    expect(detail.reads).toBe(before + 1);
    expect(screen.getByTestId("url").textContent).toBe(`/channels/${ROOM_ID}`);
  });

  it("#500 AC-1: メッセージが0件のチャンネル（最新の一覧で取り続ける）でも切り替わる", async () => {
    messages.messages.length = 0;
    open();
    await screen.findByRole("textbox", { name: "メッセージ" });
    await archive();
    await waitFor(() => expect(composer()).toBeNull());
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
  });

  it("#500 AC-1: 詳細が古い（使用中の）応答でも書き込みを再開させず、取り直しを重ねずに続け、アーカイブが届いたら止める", async () => {
    open();
    await screen.findByText(BODY);
    messages.archived = true;
    await advance(2500);
    await waitFor(() => expect(composer()).toBeNull());
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    const first = detail.reads;
    await advance(4000);
    expect(detail.reads).toBeGreaterThan(first);
    expect(composer()).toBeNull();
    detail.archived = true;
    await advance(4000);
    const settled = detail.reads;
    await advance(6000);
    expect(detail.reads).toBe(settled);
  });

  it("#500 AC-1: 一覧の取得の失敗では詳細を取り直さない", async () => {
    open();
    await screen.findByText(BODY);
    const before = detail.reads;
    server.use(
      http.get("/api/rooms/:roomId/messages", () =>
        apiErrorResponse(500, "INTERNAL_ERROR"),
      ),
    );
    await advance(2500);
    expect(detail.reads).toBe(before);
    expect(composer()).not.toBeNull();
  });

  it("#500 AC-1（計画レビュー重大1）: 詳細の応答待ちとその後の失敗の間も読むだけを保ち、新着の既読を送らない", async () => {
    const view = await openAndType();
    await waitFor(() => expect(reads).toEqual([PARENT.id]));
    const gate = holdResponse();
    detail.hold = gate.promise;
    messages.messages.push(message(2, { body: "[UNIT_TEST] #500 新着" }));
    messages.archived = true;
    await advance(2500);
    await screen.findByText("[UNIT_TEST] #500 新着");
    expect(composer()).toBeNull();
    expect(copyBox()?.value).toBe(DRAFT);
    expect(reads).toEqual([PARENT.id]);
    detail.failStatus = 500;
    gate.resolve();
    detail.hold = null;
    await advance(5000);
    expect(composer()).toBeNull();
    expect(copyBox()?.value).toBe(DRAFT);
    expect(sendButton()).toBeNull();
    expect(reads).toEqual([PARENT.id]);
    await view.user.keyboard("{Control>}{Enter}{/Control}");
    expect(messages.posts).toHaveLength(0);
    // 閲覧の拒否は、残す欄より優先して中身を捨てる
    detail.failStatus = 404;
    await advance(3000);
    await waitFor(() => expect(copyBox()).toBeNull());
    expect(screen.queryByText(BODY)).toBeNull();
  });

  it("#500 AC-1（計画レビュー重大1）: 失敗した既読の保留分は、アーカイブを確かめた後は送り直さない", async () => {
    reads = respondRoomRead(ROOM_ID, { failTimes: 1 });
    open();
    await screen.findByText(BODY);
    await waitFor(() => expect(reads).toHaveLength(1));
    await archive();
    await waitFor(() => expect(composer()).toBeNull());
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await advance(100);
    expect(reads).toHaveLength(1);
  });

  it("#500 AC-1: 部署の無効化だけでは書きかけの欄を出さず、アーカイブが重なればアーカイブの案内と欄を出す", async () => {
    await openAndType();
    detail.readOnly = true;
    server.use(
      http.post(`/api/rooms/${ROOM_ID}/messages`, () =>
        apiErrorResponse(409, "CONFLICT", "[UNIT_TEST] 部署が無効"),
      ),
    );
    await act(async () => {
      screen.getByRole("button", { name: "送信" }).click();
    });
    expect(await screen.findByText(DEPARTMENT_NOTICE)).toBeDefined();
    expect(copyBox()).toBeNull();
    await archive();
    await waitFor(() => expect(copyBox()).not.toBeNull());
    expect(copyBox()?.value).toBe(DRAFT);
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.queryByText(DEPARTMENT_NOTICE)).toBeNull();
  });
});

describe("#500 AC-2: 書きかけは送れない欄に残り、コピーできる", () => {
  it("#500 AC-2: 読み取り専用の欄に同じ本文が残り、送信ボタンもショートカットの送信もない", async () => {
    const { user } = await openAndType();
    await archive();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: COPY_LABEL,
    });
    expect(box.value).toBe(DRAFT);
    expect(box.readOnly).toBe(true);
    expect(sendButton()).toBeNull();
    expect(screen.queryByLabelText("ファイルを添付")).toBeNull();
    box.focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(messages.posts).toHaveLength(0);
    expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull();
  });

  it("#500 AC-2: 下書きを端末に保存できない環境でも、切り替え後に同じ本文が残る", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("[UNIT_TEST] 使えません", "SecurityError");
    });
    await openAndType();
    await archive();
    await waitFor(() => expect(copyBox()?.value).toBe(DRAFT));
  });

  it.each(["", "   "])(
    "#500 AC-2: 本文が空・空白だけ（%j）なら欄を出さず、案内だけを出す",
    async (text) => {
      const view = open();
      await screen.findByText(BODY);
      if (text !== "")
        await view.user.type(
          await screen.findByRole("textbox", { name: "メッセージ" }),
          text,
        );
      await archive();
      await waitFor(() => expect(composer()).toBeNull());
      expect(copyBox()).toBeNull();
      expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    },
  );

  it("#500 AC-2: 参加していない社員には、切り替え後も欄を出さない", async () => {
    detail.joined = false;
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    open();
    await screen.findByText(BODY);
    await archive();
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(copyBox()).toBeNull();
  });

  it("#500 AC-2: アーカイブ中のチャンネルを開き直すと、参加者本人の端末の下書きを欄に出す", async () => {
    detail.archived = true;
    messages.archived = true;
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    open();
    await screen.findByText(BODY);
    await waitFor(() => expect(copyBox()?.value).toBe(DRAFT));
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
  });

  it("#500 AC-2: 読めない（一覧が404）ときは、端末の下書きを出さない", async () => {
    detail.archived = true;
    window.localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ body: DRAFT, updatedAt: Date.now() }),
    );
    server.use(
      http.get("/api/rooms/:roomId/messages", () =>
        apiErrorResponse(404, "NOT_FOUND"),
      ),
    );
    open();
    await advance(500);
    expect(copyBox()).toBeNull();
    expect(screen.queryByDisplayValue(DRAFT)).toBeNull();
  });
});

describe("#500 AC-3: アーカイブの後に送った書き込みは拒否され、書きかけは失われず、送り直さない", () => {
  it("#500 AC-3: 404 の後は本文を残し、取得で確かめたら欄へ移して失敗を知らせ、送り直さない", async () => {
    let attempts = 0;
    server.use(
      http.post(`/api/rooms/${ROOM_ID}/messages`, () => {
        attempts += 1;
        return apiErrorResponse(404, "NOT_FOUND", "チャンネルが見つかりません");
      }),
    );
    const { user } = await openAndType();
    await user.click(screen.getByRole("button", { name: "送信" }));
    expect(await screen.findByText("チャンネルが見つかりません")).toBeDefined();
    expect(composer()?.value).toBe(DRAFT);
    await archive();
    await waitFor(() => expect(copyBox()?.value).toBe(DRAFT));
    expect(screen.getByRole("alert").textContent).toContain(SEND_FAILED);
    await advance(5000);
    expect(attempts).toBe(1);
    expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull();
  });

  it.each([
    [
      "404",
      () => apiErrorResponse(404, "NOT_FOUND", "チャンネルが見つかりません"),
      SEND_FAILED,
    ],
    ["通信の失敗", () => HttpResponse.error(), "送信できませんでした"],
  ])(
    "#500 AC-3（計画レビュー重大3）: 切り替えの後に届いた%sも欄の上に知らせ、送り直さない",
    async (_label, respond, expected) => {
      const gate = holdResponse();
      let attempts = 0;
      server.use(
        http.post(`/api/rooms/${ROOM_ID}/messages`, async () => {
          attempts += 1;
          await gate.promise;
          return respond();
        }),
      );
      const { user } = await openAndType();
      await user.click(screen.getByRole("button", { name: "送信" }));
      await archive();
      await waitFor(() => expect(copyBox()?.value).toBe(DRAFT));
      gate.resolve();
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain(expected),
      );
      expect(copyBox()?.value).toBe(DRAFT);
      await advance(5000);
      expect(attempts).toBe(1);
    },
  );

  it("#500 AC-3（計画レビュー重大3）: 添付だけの送信が切り替えの後に失敗しても知らせる", async () => {
    const gate = holdResponse();
    server.use(
      http.post(`/api/rooms/${ROOM_ID}/attachments`, async () => {
        await gate.promise;
        return apiErrorResponse(404, "NOT_FOUND", "チャンネルが見つかりません");
      }),
    );
    const { user } = open();
    await screen.findByText(BODY);
    await user.upload(
      await screen.findByLabelText("ファイルを添付"),
      new File(["[UNIT_TEST] 添付"], "test500.txt", { type: "text/plain" }),
    );
    await user.click(screen.getByRole("button", { name: "送信" }));
    await archive();
    await waitFor(() => expect(composer()).toBeNull());
    gate.resolve();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "アーカイブされたため",
      ),
    );
    expect(messages.posts).toHaveLength(0);
  });

  it("#500 AC-3（計画レビュー軽微1）: 送信の途中の切り替えで本文をコピーでき、201 が届いたら欄と下書きが消える", async () => {
    const gate = holdResponse();
    server.use(
      http.post(`/api/rooms/${ROOM_ID}/messages`, async ({ request }) => {
        const { body } = (await request.json()) as { body: string };
        await gate.promise;
        const created = message(2, { body });
        messages.messages.push(created);
        return HttpResponse.json(
          { id: created.id, roomId: ROOM_ID, createdAt: created.createdAt },
          { status: 201 },
        );
      }),
    );
    const { user } = await openAndType("[UNIT_TEST] #500 成功する本文");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await archive();
    await waitFor(() =>
      expect(copyBox()?.value).toBe("[UNIT_TEST] #500 成功する本文"),
    );
    gate.resolve();
    await waitFor(() => expect(copyBox()).toBeNull());
    expect(window.localStorage.getItem(DRAFT_KEY)).toBeNull();
    await advance(2500);
    expect(screen.getByText("[UNIT_TEST] #500 成功する本文")).toBeDefined();
  });
});

describe("#500 AC-1: アーカイブを確かめたあとの詳細の扱い", () => {
  it("#500 AC-1: 詳細の応答が遅くても、取り直しを途中でやめて重ねない", async () => {
    open();
    await screen.findByText(BODY);
    const before = detail.reads;
    const held = holdResponse();
    detail.hold = held.promise;
    await archive();
    await advance(6000);
    expect(detail.reads).toBe(before + 1);
    held.resolve();
  });

  it("#500 AC-1: 取り直すのはこのチャンネルの詳細だけで、ほかの問い合わせは古い扱いにしない", async () => {
    const view = open();
    await screen.findByText(BODY);
    const nested = [...channelKeys.detail(ROOM_ID), "unit-test-500"];
    view.client.setQueryData(nested, "そのまま");
    view.client.setQueryData(["unit-test-500"], "そのまま");
    await archive();
    await waitFor(() => expect(composer()).toBeNull());
    expect(view.client.getQueryState(nested)?.isInvalidated).toBe(false);
    expect(view.client.getQueryState(["unit-test-500"])?.isInvalidated).toBe(
      false,
    );
  });

  it("#500 AC-1: 詳細の取り直しが古い応答でも、アーカイブの操作は出さない", async () => {
    detail.canArchive = true;
    const { user } = open();
    await screen.findByText(BODY);
    await user.click(screen.getByRole("button", { name: /チャンネルの操作$/ }));
    expect(screen.getByRole("menuitem", { name: "アーカイブ" })).toBeDefined();
    await user.keyboard("{Escape}");
    messages.archived = true;
    await advance(2500);
    await waitFor(() => expect(composer()).toBeNull());
    expect(
      screen.queryByRole("button", { name: /チャンネルの操作$/ }),
    ).toBeNull();
  });
});

/** 差分の取り足しの、指定した位置だけを保留し、解除したら 500 にする（ほかは元の応答へ回す） */
function holdCatchUpAt(path: string, after: string) {
  const gate = holdResponse();
  const state = { requested: false, release: gate.resolve };
  server.use(
    http.get(path, async ({ request }) => {
      if (new URL(request.url).searchParams.get("after") !== after)
        return undefined;
      state.requested = true;
      await gate.promise;
      return apiErrorResponse(500, "INTERNAL_ERROR");
    }),
  );
  return state;
}

const toggleVisibility = () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const value of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(value);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  visibility.mockRestore();
};

describe("#500 AC-1: アーカイブの確かめは、受けた時点で固定する", () => {
  it("#500 AC-1（コードレビュー1回目 重大1）: 取り足しの最初のページの印で切り替わり、次のページが保留・失敗でも戻らない", async () => {
    messages = respondMessages([PARENT], { afterPageSize: 1 });
    reads = respondRoomRead(ROOM_ID, { failTimes: 1 });
    const second = message(2, { body: "[UNIT_TEST] #500 2件目" });
    await openAndType();
    await waitFor(() => expect(reads).toHaveLength(1));
    const next = holdCatchUpAt("/api/rooms/:roomId/messages", second.id);
    messages.messages.push(
      second,
      message(3, { body: "[UNIT_TEST] #500 3件目" }),
    );
    messages.archived = true;
    await advance(2500);
    await waitFor(() => expect(next.requested).toBe(true));
    expect(composer()).toBeNull();
    expect(copyBox()?.value).toBe(DRAFT);
    toggleVisibility();
    await advance(100);
    expect(reads).toHaveLength(1);
    messages.archived = false;
    next.release();
    await advance(5000);
    expect(composer()).toBeNull();
    expect(copyBox()?.value).toBe(DRAFT);
    expect(reads).toHaveLength(1);
  });

  it("#500 AC-1（コードレビュー1回目 重大2）: 詳細が先にアーカイブを伝えたら、後の使用中の詳細でも開き直すまで戻さない", async () => {
    reads = respondRoomRead(ROOM_ID, { failTimes: 1 });
    const view = await openAndType();
    await waitFor(() => expect(reads).toHaveLength(1));
    server.use(
      http.get(
        "/api/rooms/:roomId/messages",
        () => new Promise<never>(() => {}),
      ),
    );
    const refresh = () =>
      act(async () => {
        await view.client.invalidateQueries({
          queryKey: channelKeys.detail(ROOM_ID),
          exact: true,
        });
      });
    detail.archived = true;
    await refresh();
    await waitFor(() => expect(composer()).toBeNull());
    detail.archived = false;
    await refresh();
    await advance(100);
    expect(composer()).toBeNull();
    expect(copyBox()?.value).toBe(DRAFT);
    toggleVisibility();
    await advance(100);
    expect(reads).toHaveLength(1);
  });
});

describe("#500 AC-2: 保存済みの下書きは、この画面で閲覧と参加を確かめてから出す", () => {
  async function leaveWithDraft(archivedBefore: boolean) {
    const view = await openAndType();
    if (archivedBefore) {
      await archive();
      await waitFor(() => expect(copyBox()).not.toBeNull());
    }
    view.unmount();
    expect(window.localStorage.getItem(DRAFT_KEY)).not.toBeNull();
    return view.client;
  }
  const reopen = (client: QueryClient) =>
    renderInApp(<ChannelDetailView channelId={ROOM_ID} />, {
      path: `/channels/${ROOM_ID}`,
      fakeTimers: true,
      client,
    });
  const draftShown = () =>
    copyBox() !== null || composer() !== null
      ? "欄がある"
      : document.body.textContent.includes("#500 書きかけ")
        ? "本文がある"
        : "なし";

  it.each([
    ["アーカイブ中だった", true],
    ["使用中だった", false],
  ])(
    "#500 AC-2（コードレビュー1回目 重大4）: 前の詳細が%s画面を開き直して詳細が500の間は、一覧の結果を待つ間も下書きを出さない",
    async (_name, archivedBefore) => {
      const client = await leaveWithDraft(archivedBefore);
      detail.failStatus = 500;
      const gate = holdResponse();
      server.use(
        http.get("/api/rooms/:roomId/messages", async () => {
          await gate.promise;
          return apiErrorResponse(404, "NOT_FOUND");
        }),
      );
      reopen(client);
      await screen.findByText(/チャンネルの情報を読み込めませんでした/);
      expect(draftShown()).toBe("なし");
      gate.resolve();
      // 一覧の拒否（404）は、画面全体を差し替える
      await screen.findByText("チャンネルが見つかりません");
      expect(draftShown()).toBe("なし");
    },
  );

  it("#500 AC-2: 前の詳細がアーカイブ中でも、開き直して使用中の詳細が返れば入力欄を出す", async () => {
    const client = await leaveWithDraft(true);
    detail.archived = false;
    messages.archived = false;
    reopen(client);
    await waitFor(() => expect(composer()?.value).toBe(DRAFT));
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe("#500 AC-3: 切り替えの前に始めた送信は、続きを出さない", () => {
  it("#500 AC-3（コードレビュー1回目 重大3）: 1件目の添付の応答を待つ間にアーカイブが届いたら、次の添付も投稿も出さない", async () => {
    const uploads = respondAttachments();
    uploads.holdNames.add("[UNIT_TEST]1件目.pdf");
    const { user } = await openAndType();
    await user.upload(
      screen.getByLabelText<HTMLInputElement>("ファイルを添付"),
      [
        sizedFile("[UNIT_TEST]1件目.pdf", 10),
        sizedFile("[UNIT_TEST]2件目.pdf", 10),
      ],
    );
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(uploads.uploads).toHaveLength(1));
    await archive();
    await waitFor(() => expect(copyBox()).not.toBeNull());
    uploads.release();
    await advance(3000);
    expect(uploads.uploads).toHaveLength(1);
    expect(uploads.messagePosts).toHaveLength(0);
    expect(copyBox()?.value).toBe(DRAFT);
    expect(screen.getByRole("alert").textContent).toContain(SEND_FAILED);
  });
});
