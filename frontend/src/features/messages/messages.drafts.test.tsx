// #239 AC-1〜AC-4・AC-6（1-1 AC-4・C-82・C-117）：メッセージの入力欄（RoomMessages の中の MessageComposer）の下書き。
// ルーターと離脱の確認の提供元（LeaveGuardProvider）なしで描画する（既存のテストと同じ）。離脱の確認は features/leave-guard/leave-guard.test.tsx。
// 契約（実装前の仮置き。計画 plan-239 と改訂1〜5）：
//   RoomMessages は auth の useSignedInUserId() で利用者IDを取り、入力欄を key=`${userId}:${roomId}`（ないときは anonymous:<roomId>）で作り直す。
//   入力のたびに localStorage の "internal-system:draft:v1:<userId>:room:<roomId>" に {"body","updatedAt"} を同期して書く。空白だけなら消す。
//   作り直すと復元する。送信の成功で消して空にする。失敗では残す。利用者IDがないときは読み書きせず、保存できない案内も出さない。
//   保存できない環境（localStorage の参照が SecurityError・setItem が QuotaExceededError）では、
//   入力欄の下に「この環境では下書きを一時保存できません。」（role="status"）を出し、送信はそのまま働く。
//   変更があるあいだは beforeunload を止める（提供元がなくても働く）。
// 期待値は本番の定義から作らず、キーの形と 7日 を独立に書く。データは架空。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { respondAttachments, sizedFile } from "../../test/attachment-handlers";
import {
  discardAndLeave,
  holdResponse,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import {
  ROOM_ID,
  apiErrorResponse,
  respondMessages,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { authKeys } from "../auth";
import { useLeaveConfirmation } from "../leave-guard";
import { MessageComposer } from "./components/MessageComposer";
import { RoomMessages } from "./index";

const DAY = 24 * 60 * 60 * 1000;
const TTL = 7 * 24 * 60 * 60 * 1000;
const NOTICE = "この環境では下書きを一時保存できません。";

const USER_A = {
  id: "01JTESTUSER00000000000DA01",
  displayName: "testuser_draft_a",
  loginId: "testuser_draft_a",
};
const USER_B = {
  id: "01JTESTUSER00000000000DB01",
  displayName: "testuser_draft_b",
  loginId: "testuser_draft_b",
};
const sessionOf = (user: typeof USER_A) => ({
  user,
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
});

const keyOf = (userId: string, roomId = ROOM_ID) =>
  `internal-system:draft:v1:${userId}:room:${roomId}`;
const savedOf = (userId: string, roomId = ROOM_ID): unknown => {
  const raw = window.localStorage.getItem(keyOf(userId, roomId));
  return raw === null ? null : JSON.parse(raw);
};
const savedBody = (userId: string, roomId = ROOM_ID) => {
  const saved = savedOf(userId, roomId);
  return typeof saved === "object" && saved !== null && "body" in saved
    ? saved.body
    : null;
};

function newClient(user: typeof USER_A | null = USER_A) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  if (user !== null) client.setQueryData(authKeys.session, sessionOf(user));
  return client;
}

function renderRoom(client: QueryClient, roomId = ROOM_ID) {
  return render(
    <QueryClientProvider client={client}>
      <RoomMessages roomId={roomId} canPost joined />
    </QueryClientProvider>,
  );
}

const box = () =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name: "メッセージ" });

const original = Object.getOwnPropertyDescriptor(window, "localStorage");
afterEach(() => {
  if (original !== undefined)
    Object.defineProperty(window, "localStorage", original);
  vi.restoreAllMocks();
});

describe("#239 AC-1 保存と復元", () => {
  it("#239 AC-1: 入力すると端末に保存し、作り直すと復元する", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const before = Date.now();
    const first = renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]書きかけ");
    expect(savedOf(USER_A.id)).toEqual({
      body: "[E2E_TEST]書きかけ",
      updatedAt: expect.any(Number),
    });
    const saved = savedOf(USER_A.id) as { updatedAt: number };
    expect(saved.updatedAt).toBeGreaterThanOrEqual(before);
    expect(saved.updatedAt).toBeLessThanOrEqual(Date.now());
    first.unmount();

    renderRoom(newClient());
    expect(box().value).toBe("[E2E_TEST]書きかけ");
  });

  it("#239 AC-1: 下書きはサーバーへ送らない（送信を押すまで、読み取り以外の通信がない）", async () => {
    respondMessages([]);
    const sent: { method: string; body: string }[] = [];
    const listener = ({ request }: { request: Request }) => {
      const copy = request.clone();
      void copy
        .text()
        .then((body) => sent.push({ method: request.method, body }));
    };
    server.events.on("request:start", listener);
    try {
      const user = userEvent.setup();
      renderRoom(newClient());
      await user.type(box(), "[[E2E_TEST]送らない下書き");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(sent.filter((r) => r.method !== "GET")).toEqual([]);
      expect(sent.some((r) => r.body.includes("送らない下書き"))).toBe(false);
    } finally {
      server.events.removeListener("request:start", listener);
    }
  });

  it("#239 AC-1: 空白だけを入力したときは保存しない", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "   ");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#239 AC-1: 入力を全部消すと、保存していた下書きも消える", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]x");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]x");
    await user.clear(box());
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#239 AC-1: 別の部屋の下書きは、この部屋に復元しない", () => {
    respondMessages([]);
    window.localStorage.setItem(
      keyOf(USER_A.id, "01JTESTROOM00000000000OTHR"),
      JSON.stringify({ body: "[E2E_TEST]別の部屋", updatedAt: Date.now() }),
    );
    renderRoom(newClient());
    expect(box().value).toBe("");
  });
});

describe("#239 AC-2 利用者ごとの分離", () => {
  it("#239 AC-2: 同じ端末で別の利用者（B）が同じ部屋を開くと空で、A の下書きは残る", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const a = renderRoom(newClient(USER_A));
    await user.type(box(), "[[E2E_TEST]Aの書きかけ");
    a.unmount();

    renderRoom(newClient(USER_B));
    expect(box().value).toBe("");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]Aの書きかけ");
  });

  it("#239 AC-2: 描画したままセッションが A→B に替わると、入力欄は空になり、A の本文は B のキーに書かれない", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const client = newClient(USER_A);
    renderRoom(client);
    await user.type(box(), "[[E2E_TEST]Aの書きかけ");
    act(() => {
      client.setQueryData(authKeys.session, sessionOf(USER_B));
    });
    await waitFor(() => expect(box().value).toBe(""));
    await user.type(box(), "[[E2E_TEST]Bの入力");
    expect(savedBody(USER_B.id)).toBe("[E2E_TEST]Bの入力");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]Aの書きかけ");
  });

  it("#239 AC-2: ログイン中の利用者がわからない（セッションのキャッシュなし）ときは、読み書きせず、保存できない案内も出さない", async () => {
    respondMessages([]);
    window.localStorage.setItem(
      keyOf(USER_A.id),
      JSON.stringify({ body: "[E2E_TEST]Aの書きかけ", updatedAt: Date.now() }),
    );
    const user = userEvent.setup();
    renderRoom(newClient(null));
    expect(box().value).toBe("");
    await user.type(box(), "[[E2E_TEST]匿名の入力");
    expect(window.localStorage.length).toBe(1);
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]Aの書きかけ");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });
});

describe("#239 AC-3 期限", () => {
  it("#239 AC-3: 最終編集から7日たった下書きは復元せず、端末から消す", () => {
    respondMessages([]);
    window.localStorage.setItem(
      keyOf(USER_A.id),
      JSON.stringify({ body: "[E2E_TEST]古い", updatedAt: Date.now() - TTL }),
    );
    renderRoom(newClient());
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#239 AC-3: 最終編集から6日の下書きは復元する", () => {
    respondMessages([]);
    window.localStorage.setItem(
      keyOf(USER_A.id),
      JSON.stringify({
        body: "[E2E_TEST]期限内",
        updatedAt: Date.now() - 6 * DAY,
      }),
    );
    renderRoom(newClient());
    expect(box().value).toBe("[E2E_TEST]期限内");
  });
});

describe("#239 AC-4 送信したときに消す", () => {
  it("#239 AC-4: 送信に成功すると下書きを消して空にし、作り直しても復元しない", async () => {
    const state = respondMessages([]);
    window.localStorage.setItem(
      keyOf(USER_A.id),
      JSON.stringify({ body: "[E2E_TEST]復元した", updatedAt: Date.now() }),
    );
    const user = userEvent.setup();
    const first = renderRoom(newClient());
    await user.type(box(), "の続き");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() =>
      expect(state.posts).toEqual(["[E2E_TEST]復元したの続き"]),
    );
    await waitFor(() => expect(box().value).toBe(""));
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
    first.unmount();
    renderRoom(newClient());
    expect(box().value).toBe("");
  });

  it.each([
    [
      "422（本文の誤り）",
      () =>
        apiErrorResponse(422, "VALIDATION_ERROR", "[UNIT_TEST]本文の誤り", {
          fields: ["body"],
        }),
    ],
    ["500", () => apiErrorResponse(500, "INTERNAL")],
  ])(
    "#239 AC-4: 送信が %s で失敗したときは、下書きも入力も残す",
    async (_l, response) => {
      let posts = 0;
      server.use(
        http.post("/api/rooms/:roomId/messages", () => {
          posts += 1;
          return response();
        }),
      );
      const user = userEvent.setup();
      renderRoom(newClient());
      await user.type(box(), "[[E2E_TEST]失敗する本文");
      const send = screen.getByRole<HTMLButtonElement>("button", {
        name: "送信",
      });
      await user.click(send);
      await waitFor(() => expect(posts).toBe(1));
      await waitFor(() => expect(send.disabled).toBe(false));
      expect(box().value).toBe("[E2E_TEST]失敗する本文");
      expect(savedBody(USER_A.id)).toBe("[E2E_TEST]失敗する本文");
    },
  );
});

describe("#239 AC-6 複数のタブ・部品", () => {
  it("#239 AC-6: 同じ下書きを2つの入力欄で編集すると、最後に書いた方が保存され、先の入力欄の表示は変わらない。作り直すと最後の値", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const client = newClient();
    const view = render(
      <QueryClientProvider client={client}>
        <RoomMessages roomId={ROOM_ID} canPost joined />
        <RoomMessages roomId={ROOM_ID} canPost joined />
      </QueryClientProvider>,
    );
    const [first, second] = screen.getAllByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "メッセージ" },
    );
    if (first === undefined || second === undefined)
      throw new Error("入力欄が2つありません");
    await user.type(first, "[[E2E_TEST]先");
    await user.type(second, "[[E2E_TEST]後");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]後");
    expect(first.value).toBe("[E2E_TEST]先");
    view.unmount();

    renderRoom(newClient());
    expect(box().value).toBe("[E2E_TEST]後");
  });

  it("#239 AC-6: 他のタブの保存（storage イベント）を、開いている入力欄に反映しない", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]このタブ");
    const other = JSON.stringify({
      body: "[E2E_TEST]他のタブ",
      updatedAt: Date.now(),
    });
    window.localStorage.setItem(keyOf(USER_A.id), other);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: keyOf(USER_A.id),
          newValue: other,
          storageArea: window.localStorage,
        }),
      );
    });
    expect(box().value).toBe("[E2E_TEST]このタブ");
  });
});

describe("#239 AC-5 beforeunload（提供元なしでも働く）", () => {
  const fireBeforeUnload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event;
  };

  it("#239 AC-5: 変更があるときは beforeunload を止め、下書きは消さない", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]書きかけ");
    expect(fireBeforeUnload().defaultPrevented).toBe(true);
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]書きかけ");
  });

  it("#239 AC-5: 変更がない・空白だけ・復元しただけのときは止めない", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const blank = renderRoom(newClient());
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
    await user.type(box(), "  ");
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
    blank.unmount();

    window.localStorage.setItem(
      keyOf(USER_A.id),
      JSON.stringify({ body: "[E2E_TEST]復元", updatedAt: Date.now() }),
    );
    renderRoom(newClient());
    expect(box().value).toBe("[E2E_TEST]復元");
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });

  it("#239 AC-5: 入力欄がなくなると、beforeunload の購読も外れる", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const view = renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]書きかけ");
    view.unmount();
    expect(fireBeforeUnload().defaultPrevented).toBe(false);
  });
});

describe("#239 保存できない環境", () => {
  it("#239 AC-1: localStorage の参照が SecurityError のときは、入力欄の下に案内（role=status）を出し、送信はできる", async () => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("使えません", "SecurityError");
      },
    });
    const state = respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    const notice = await screen.findByText(NOTICE);
    expect(notice.closest('[role="status"]')).not.toBeNull();
    // 入力欄の下に出す
    expect(
      box().compareDocumentPosition(screen.getByText(NOTICE)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await user.type(box(), "[[E2E_TEST]保存できない環境");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() =>
      expect(state.posts).toEqual(["[E2E_TEST]保存できない環境"]),
    );
  });

  it("#239 AC-1: 書き込みが QuotaExceededError のときは、案内を出し、入力も送信も続けられる", async () => {
    const state = respondMessages([]);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("容量を超えました", "QuotaExceededError");
    });
    const user = userEvent.setup();
    renderRoom(newClient());
    expect(screen.queryByText(NOTICE)).toBeNull();
    await user.type(box(), "[[E2E_TEST]満杯");
    const notice = await screen.findByText(NOTICE);
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(box().value).toBe("[E2E_TEST]満杯");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() => expect(state.posts).toEqual(["[E2E_TEST]満杯"]));
  });

  it("#239 AC-4: 書き込みが QuotaExceededError になった後でも、送信に成功したら、前に保存できていた下書きが消える", async () => {
    const state = respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]先に保存");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]先に保存");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("容量を超えました", "QuotaExceededError");
    });
    await user.type(box(), "の続き");
    await screen.findByText(NOTICE);
    // 保存できなくなる前の下書きが、端末に残っている
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]先に保存");
    await user.click(screen.getByRole("button", { name: "送信" }));
    await waitFor(() =>
      expect(state.posts).toEqual(["[E2E_TEST]先に保存の続き"]),
    );
    await waitFor(() => expect(box().value).toBe(""));
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#239 AC-4: 書き込みが QuotaExceededError になった後に入力欄を空にしたら、前の下書きが消える", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]先に保存");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]先に保存");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("容量を超えました", "QuotaExceededError");
    });
    await user.type(box(), "あ");
    await screen.findByText(NOTICE);
    await user.clear(box());
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#239 AC-5: 保存できない環境でも、変更があるときは beforeunload を止める", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("容量を超えました", "QuotaExceededError");
    });
    respondMessages([]);
    const user = userEvent.setup();
    renderRoom(newClient());
    await user.type(box(), "[[E2E_TEST]満杯");
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

// #556（計画 第3版 第1節の D1・D3・D4・添付だけ、第2節の決まり1）：同じ欄を2つのタブで開いた時、片方の送信の成功・1回で空にする・破棄で、
// もう片方が後から保存した書きかけを端末から消さない。2つのタブは、同じ部屋の2つの入力欄（既存の #239 AC-6 と同じ見立て）か、
// 離脱の確認の提供元の外からの端末の値の直接の書き換え（破棄は提供元の中の見張りすべてに働くため）で見立てる。
// 期待は本人の決定（項目257）・計画・設計書から決め、今の動き（無条件に消す）には合わせない。データは架空。
const OTHER_TAB = "[E2E_TEST]556別のタブの書きかけ";
const putOtherTab = (body: string, roomId = ROOM_ID) =>
  window.localStorage.setItem(
    keyOf(USER_A.id, roomId),
    JSON.stringify({ body, updatedAt: Date.now() + 1 }),
  );

function renderTwoTabs(client = newClient()) {
  const view = render(
    <QueryClientProvider client={client}>
      <RoomMessages roomId={ROOM_ID} canPost joined />
      <RoomMessages roomId={ROOM_ID} canPost joined />
    </QueryClientProvider>,
  );
  const boxes = screen.getAllByRole<HTMLTextAreaElement>("textbox", {
    name: "メッセージ",
  });
  const sends = screen.getAllByRole<HTMLButtonElement>("button", {
    name: "送信",
  });
  const [first, second] = boxes;
  const [firstSend] = sends;
  if (first === undefined || second === undefined || firstSend === undefined)
    throw new Error("入力欄が2つありません");
  return { first, second, firstSend, unmount: view.unmount };
}

describe("#556 2つのタブ：送信・空にする・破棄で、別のタブの書きかけを消さない", () => {
  it("#556 D1: 先のタブで送信に成功しても、後から別のタブが保存した書きかけは端末に残り、開き直すと復元する", async () => {
    const state = respondMessages([]);
    const user = userEvent.setup();
    const { first, second, firstSend, unmount } = renderTwoTabs();
    await user.type(first, "[[E2E_TEST]556送るタブの本文");
    await user.type(second, "[[E2E_TEST]556別のタブの書きかけ");
    await user.click(firstSend);
    await waitFor(() =>
      expect(state.posts).toEqual(["[E2E_TEST]556送るタブの本文"]),
    );
    await waitFor(() => expect(first.value).toBe(""));
    expect(second.value).toBe(OTHER_TAB);
    expect(savedBody(USER_A.id)).toBe(OTHER_TAB);
    unmount();
    renderRoom(newClient());
    expect(box().value).toBe(OTHER_TAB);
  });

  it("#556 D1: 送ったタブだけが書いた値なら、送信の成功で消える（今と同じ。対照）", async () => {
    const state = respondMessages([]);
    const user = userEvent.setup();
    const { first, second, firstSend } = renderTwoTabs();
    await user.type(second, "[[E2E_TEST]556先に書いた別のタブ");
    await user.type(first, "[[E2E_TEST]556後に書いて送るタブ");
    await user.click(firstSend);
    await waitFor(() => expect(state.posts).toHaveLength(1));
    await waitFor(() => expect(first.value).toBe(""));
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#556 D3: 先のタブで入力欄を1回で空にしても、後から別のタブが保存した書きかけは端末に残る", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const { first, second } = renderTwoTabs();
    await user.type(first, "[[E2E_TEST]556空にするタブ");
    await user.type(second, "[[E2E_TEST]556別のタブの書きかけ");
    await user.clear(first);
    expect(first.value).toBe("");
    expect(savedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 D2（今のまま。対照）: 先のタブで1文字ずつ消す途中は、その値で上書きする（後の方だけが残る）", async () => {
    respondMessages([]);
    const user = userEvent.setup();
    const { first, second } = renderTwoTabs();
    await user.type(first, "[[E2E_TEST]556先のタブ");
    await user.type(second, "[[E2E_TEST]556別のタブ");
    await user.type(first, "{Backspace}");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]556先のタ");
  });

  it("#556 添付だけ: 先のタブで本文を空のまま添付だけを送って成功しても、後から別のタブが保存した書きかけは端末に残る", async () => {
    respondMessages([]);
    const api = respondAttachments();
    const user = userEvent.setup();
    const { second, firstSend } = renderTwoTabs();
    const [firstPicker] =
      screen.getAllByLabelText<HTMLInputElement>("ファイルを添付");
    if (firstPicker === undefined) throw new Error("添付の欄がありません");
    await user.upload(firstPicker, sizedFile("[E2E_TEST]556添付だけ.pdf", 10));
    await user.type(second, "[[E2E_TEST]556別のタブの書きかけ");
    await user.click(firstSend);
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    expect(api.messagePosts[0]?.body).toMatchObject({ body: "" });
    await waitFor(() =>
      expect(screen.queryByText("[E2E_TEST]556添付だけ.pdf")).toBeNull(),
    );
    expect(savedBody(USER_A.id)).toBe(OTHER_TAB);
  });
});

// 離脱の確認の提供元の中で、入力欄（MessageComposer）を直接描く。送信の応答は止めておき、待つ間に操作してから返す。
// ログアウトの確認は、確認の入口（useLeaveConfirmation）を押す小さな部品で始める（「ログアウトを確かめる」）。
function LogoutProbe() {
  const confirmation = useLeaveConfirmation();
  const [result, setResult] = useState("");
  return (
    <>
      <button
        type="button"
        onClick={() => {
          if (confirmation === null) throw new Error("提供元がありません");
          void confirmation
            .confirmLeave()
            .then((leave) => setResult(String(leave)));
        }}
      >
        ログアウトを確かめる
      </button>
      <output data-testid="logout-result">{result}</output>
    </>
  );
}

// 同じ表示名の別人（A・B）。宛先だけを替える試験で使う
const SAME_NAME_A = "01JTESTACCT000000000556A01";
const SAME_NAME_B = "01JTESTACCT000000000556B01";
const SAME_NAME_TEXT = "@testuser_same556";
const sameNameCandidates = () =>
  http.get("/api/rooms/:roomId/mention-candidates", () =>
    HttpResponse.json({
      items: [
        {
          id: SAME_NAME_A,
          displayName: "testuser_same556",
          departmentName: "テスト営業部",
        },
        {
          id: SAME_NAME_B,
          displayName: "testuser_same556",
          departmentName: "テスト開発部",
        },
      ],
      nextCursor: null,
    }),
  );
/** 宛先 A を付けた本文を、端末に置いておく（開くと復元する） */
const putMentionDraftA = () =>
  window.localStorage.setItem(
    keyOf(USER_A.id),
    JSON.stringify({
      body: SAME_NAME_TEXT,
      mentions: [{ userId: SAME_NAME_A, start: 0, end: SAME_NAME_TEXT.length }],
      updatedAt: Date.now(),
    }),
  );

function renderComposer() {
  respondMessages([]);
  const api = respondAttachments();
  const onPosted = vi.fn();
  const view = renderLeaveGuard(
    <>
      <MessageComposer
        roomId={ROOM_ID}
        userId={USER_A.id}
        onPosted={onPosted}
      />
      <LogoutProbe />
    </>,
  );
  return { ...view, api, onPosted };
}

const sendButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "送信" });
const blocksUnload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const logoutResult = () => screen.getByTestId("logout-result").textContent;

describe("#556 D4 破棄して離れる", () => {
  it("#556 D4: 「破棄して離れる」でも、開いた後に別のタブが保存した書きかけは端末に残る", async () => {
    const { user } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556破棄するタブ");
    putOtherTab(OTHER_TAB);
    await user.click(leaveLink());
    await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
    expect(savedBody(USER_A.id)).toBe(OTHER_TAB);
  });

  it("#556 D4: 別のタブの保存がなければ、「破棄して離れる」でこの欄の書きかけを消す（今と同じ。対照）", async () => {
    const { user } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556破棄するタブ");
    await user.click(leaveLink());
    await user.click(await discardAndLeave());
    await screen.findByRole("heading", { name: "別の画面です" });
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });
});

describe("#556 重大7 送信の応答を待つ間の書き足し（決まり2）", () => {
  it("#556 重大7: 待つ間に書き足して成功したら、入力欄にも端末にも送った部分と書き足しが残り、添付は外れ、onPosted は1回、離れる時に確認が出る", async () => {
    const { user, api, onPosted } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556送る本文");
    await user.upload(
      screen.getByLabelText<HTMLInputElement>("ファイルを添付"),
      sizedFile("[E2E_TEST]556添付.pdf", 10),
    );
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    await user.type(box(), "の書き足し");
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(api.messagePosts[0]?.body).toMatchObject({
      body: "[E2E_TEST]556送る本文",
    });
    expect(box().value).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(screen.queryByText("[E2E_TEST]556添付.pdf")).toBeNull();
    expect(onPosted).toHaveBeenCalledTimes(1);
    expect(blocksUnload()).toBe(true);
    await user.click(leaveLink());
    expect(
      await screen.findByRole("dialog", { name: leaveDialogName }),
    ).toBeTruthy();
  });

  it("#556 重大7: 待つ間に書き足しても、送った時の文に戻してから成功したら、今どおり空にして消す（対照）", async () => {
    const { user, api, onPosted } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556送る本文");
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    await user.type(box(), "あ{Backspace}");
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box().value).toBe(""));
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
    expect(blocksUnload()).toBe(false);
  });

  it("#556 重大7: 待つ間に入力欄を空にして成功したら、空のまま、端末にも残らない（対照）", async () => {
    const { user, api, onPosted } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556送る本文");
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    await user.clear(box());
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
    expect(blocksUnload()).toBe(false);
  });

  it("#556 重大7: 待つ間に書き足して送信が 500 で失敗したら、今どおり入力欄にも端末にも書き足しまで残る（対照）", async () => {
    const { user, onPosted } = renderComposer();
    const gate = holdResponse();
    let posts = 0;
    server.use(
      http.post("/api/rooms/:roomId/messages", async () => {
        posts += 1;
        await gate.promise;
        return apiErrorResponse(500, "INTERNAL");
      }),
    );
    await user.type(box(), "[[E2E_TEST]556送る本文");
    await user.click(sendButton());
    await waitFor(() => expect(posts).toBe(1));
    await user.type(box(), "の書き足し");
    gate.resolve();
    await screen.findByRole("alert");
    expect(box().value).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(onPosted).not.toHaveBeenCalled();
  });

  it("#556 重大7: 添付のアップロードを待つ間に書き足して「送信を取り消す」と、今どおり投稿せず、書き足しまで残る（対照）", async () => {
    const { user, api, onPosted } = renderComposer();
    api.holdNames.add("[E2E_TEST]556遅い添付.pdf");
    await user.type(box(), "[[E2E_TEST]556送る本文");
    await user.upload(
      screen.getByLabelText<HTMLInputElement>("ファイルを添付"),
      sizedFile("[E2E_TEST]556遅い添付.pdf", 10),
    );
    await user.click(sendButton());
    await waitFor(() => expect(api.uploads).toHaveLength(1));
    await user.type(box(), "の書き足し");
    await user.click(
      await screen.findByRole("button", { name: "送信を取り消す" }),
    );
    api.release();
    await screen.findByText("送信を取り消しました。");
    expect(api.messagePosts).toEqual([]);
    expect(box().value).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]556送る本文の書き足し");
    expect(onPosted).not.toHaveBeenCalled();
  });

  it("#556 軽微1: 待つ間に本文を変えず宛先だけ替えると、成功の前は復元した本文と同じなので確認を出さず、成功の後は本文と宛先を残して確認を出す。もう一度送ると B の宛先で送り、成功で空になる", async () => {
    server.use(sameNameCandidates());
    const SENT = SAME_NAME_TEXT;
    putMentionDraftA();
    const { user, api, onPosted } = renderComposer();
    expect(box().value).toBe(SENT);
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    expect(api.messagePosts[0]?.body).toMatchObject({
      body: SENT,
      mentions: [{ userId: SAME_NAME_A, start: 0, end: SENT.length }],
    });
    // 本文は同じまま、宛先だけを B に替える
    await user.clear(box());
    await user.type(box(), "@testuser");
    const options = await screen.findAllByRole("option");
    const optionB = options[1];
    if (optionB === undefined) throw new Error("候補が2つありません");
    await user.click(optionB);
    expect(box().value).toBe(SENT);
    // 成功の前：復元した本文との比較なので、確認は出ない（今と同じ）
    expect(blocksUnload()).toBe(false);
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    // 成功の後：本文と宛先が残り、空との比較で確認が出る
    expect(box().value).toBe(SENT);
    expect(savedOf(USER_A.id)).toMatchObject({
      body: SENT,
      mentions: [{ userId: SAME_NAME_B, start: 0, end: SENT.length }],
    });
    expect(blocksUnload()).toBe(true);
    // もう一度送ると、欄に残った宛先 B で送る。今度は送った時のままなので、成功で欄も端末も空になる
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(2));
    expect(api.messagePosts[1]?.body).toMatchObject({
      body: SENT,
      mentions: [{ userId: SAME_NAME_B, start: 0, end: SENT.length }],
    });
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(2));
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
    expect(blocksUnload()).toBe(false);
  });

  it("#556 軽微1（対）: 待つ間に本文を同じ文字に打ち直して宛先が1件から0件になったら、書き足しとして残し、もう一度送ると宛先なしで送る", async () => {
    server.use(sameNameCandidates());
    putMentionDraftA();
    const { user, api, onPosted } = renderComposer();
    expect(box().value).toBe(SAME_NAME_TEXT);
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    expect(api.messagePosts[0]?.body).toMatchObject({
      mentions: [{ userId: SAME_NAME_A, start: 0, end: SAME_NAME_TEXT.length }],
    });
    // 候補を選ばずに同じ文字を打ち直す。本文は同じで、宛先は無くなる
    await user.clear(box());
    await user.type(box(), SAME_NAME_TEXT);
    expect(box().value).toBe(SAME_NAME_TEXT);
    expect(savedOf(USER_A.id)).not.toHaveProperty("mentions");
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    // 宛先が変わったので、本文を残し、端末にも宛先なしで残す。空との比較で確認が出る
    expect(box().value).toBe(SAME_NAME_TEXT);
    expect(savedOf(USER_A.id)).toMatchObject({ body: SAME_NAME_TEXT });
    expect(savedOf(USER_A.id)).not.toHaveProperty("mentions");
    expect(blocksUnload()).toBe(true);
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(2));
    expect(api.messagePosts[1]?.body).toMatchObject({
      body: SAME_NAME_TEXT,
      mentions: [],
    });
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(2));
    expect(box().value).toBe("");
    expect(window.localStorage.getItem(keyOf(USER_A.id))).toBeNull();
  });

  it("#556 決まり2（対）: 何も書き足さずに成功したら見張りが外れ、待っていたログアウトの確認はそのまま進む（今と同じ。対照）", async () => {
    const { user, api } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556送る本文");
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    await user.click(
      screen.getByRole("button", { name: "ログアウトを確かめる" }),
    );
    await screen.findByRole("dialog", { name: leaveDialogName });
    expect(logoutResult()).toBe("");
    api.releaseMessagePosts();
    await waitFor(() => expect(logoutResult()).toBe("true"));
  });

  it("#556 決まり2（対）: 待つ間に書き足して成功したら見張りが続き、待っていたログアウトの確認は勝手に進まない", async () => {
    const { user, api, onPosted } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556送る本文");
    api.holdMessagePosts = true;
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    await user.type(box(), "の書き足し");
    await user.click(
      screen.getByRole("button", { name: "ログアウトを確かめる" }),
    );
    await screen.findByRole("dialog", { name: leaveDialogName });
    api.releaseMessagePosts();
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(logoutResult()).toBe("");
    expect(screen.getByRole("dialog", { name: leaveDialogName })).toBeTruthy();
    expect(savedBody(USER_A.id)).toBe("[E2E_TEST]556送る本文の書き足し");
  });
});

// 本文に触れずに添付だけを送る時の宛先（設計書 messages.md：本文が空の投稿は宛先なしでしか保存できない。送信に成功したら本文と宛先を空にする）
describe("#556 変異検査の後の追加 添付だけを送る時の宛先", () => {
  const picker = () =>
    screen.getByLabelText<HTMLInputElement>("ファイルを添付");

  it("#556 案2: 下書きの無い欄で、本文に触れずに添付だけを送ると、要求の宛先は空", async () => {
    const { user, api, onPosted } = renderComposer();
    expect(box().value).toBe("");
    await user.upload(picker(), sizedFile("[E2E_TEST]556添付だけ1.pdf", 10));
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(1));
    expect(api.messagePosts[0]?.body).toMatchObject({ body: "" });
    expect(api.messagePosts[0]?.body.mentions).toEqual([]);
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
  });

  it("#556 案3: 送信に成功した後、本文に触れずに添付だけをもう一度送ると、要求の宛先は空", async () => {
    const { user, api, onPosted } = renderComposer();
    await user.type(box(), "[[E2E_TEST]556先に送る本文");
    await user.click(sendButton());
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(1));
    expect(box().value).toBe("");
    await user.upload(picker(), sizedFile("[E2E_TEST]556添付だけ2.pdf", 10));
    await user.click(sendButton());
    await waitFor(() => expect(api.messagePosts).toHaveLength(2));
    expect(api.messagePosts[1]?.body).toMatchObject({ body: "" });
    expect(api.messagePosts[1]?.body.mentions).toEqual([]);
    await waitFor(() => expect(onPosted).toHaveBeenCalledTimes(2));
  });
});
