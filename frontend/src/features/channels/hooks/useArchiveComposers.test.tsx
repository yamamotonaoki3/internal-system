// #501 C1-確認（PR-C 計画 4.3・T12・T13・T17 の取得の部分・T20 の取得の部分。重大3）：アーカイブの確認画面のための、書き込み中の人数の取得
// （features/channels/hooks/useArchiveComposers.ts）。API は MSW、時間は vi の偽の時計で進め、応答の順は手で解く保留で決める（固定秒数の待ちを合否に使わない）。
// 契約（実装前の仮置き。handoff の claude-501-C1確認の試験-20261227.md の「渡す形」に同じ）：
//   useArchiveComposers(channelId: string, options?: { onDenied?: (error: ApiError) => void }) →
//     { composers: ArchiveComposerCount; subscribe: ArchiveComposerSubscribe; retry: () => void; beforeSend: (signal?: AbortSignal) => Promise<void> }
//   - 描画した時（確認画面を開いた時）に1回、以後2秒ごとに GET /api/channels/:channelId/composers。前の要求が決着していなければ、その周期は飛ばす。
//     遅れた分をまとめて送らない。同時に送る要求は1件まで。外したら（閉じたら）取得をやめる。
//   - 要求の番号は、実際に送る直前に1から振る。送るときは購読へ { status: "loading", issuedSeq } を、結果は { status: "success" | "error", seq, issuedSeq, fetchedAt }
//     （success は count も）を、描画を待たずに同期で知らせる。購読を始めた時点でも、その時の状態（発行済みの番号）を1回知らせる。
//   - 閉じた回の遅い応答は、開き直した回に混ぜない（同じ QueryClient でも、前の回の結果を使わない）。
//   - retry：失敗の後のやり直し。決着していない要求があれば何もしない（並行させない）。
//   - beforeSend：再認証の後、送る直前の確認。決着していない要求があれば先に決着させ、その後に新しい GET を必ず1件送る（前の結果を流用しない）。
//     その結果を購読へ知らせてから決着する。待つ間は定期の取得を割り込ませない。一時的な失敗（通信・5xx）なら成功で決着（送ってよい）。
//     403・404・409 は ApiError のまま失敗で決着。渡した中止の合図が中止されたら失敗で決着。
//   - 定期の取得の 403 FORBIDDEN・404・409 CONFLICT では、取得をやめ、onDenied に ApiError を1回渡す。形の違う応答は 0人にせず error にする。
// データはすべて架空（[UNIT_TEST_501]・testuser_001）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { ZodError } from "zod";
import { authKeys } from "../../auth";
import { SHELL_USER } from "../../../test/app-shell-harness";
import { server } from "../../../test/server";
import type { ArchiveComposerCount } from "../components/ChannelArchiveDialog";
import { composerPresenceKeys } from "../../composer-presence";
import { useArchiveComposers } from "./useArchiveComposers";

const CHANNEL_ID = "01JTEST501C1CHAN0000000001";

type Answer =
  | { count: number }
  | { status: number; code: string }
  | { body: Record<string, unknown> | unknown[] }
  | "network";

type Call = {
  channelId: string;
  signal: AbortSignal;
  answer: (answer: Answer) => void;
};

function toResponse(answer: Answer): Response {
  if (answer === "network") return HttpResponse.error();
  if ("count" in answer) return HttpResponse.json({ count: answer.count });
  if ("body" in answer) return HttpResponse.json(answer.body);
  return HttpResponse.json(
    { code: answer.code, message: "[UNIT_TEST_501]失敗" },
    { status: answer.status },
  );
}

/**
 * 人数の取得の応答。auto を渡せば、届いた順（1から）に決めた応答をすぐ返す。渡さなければ、answer で手で解くまで保留する。
 * 試験が途中で失敗しても、保留を次の試験に残さない
 */
function respondCounts(auto?: (call: number) => Answer) {
  const calls: Call[] = [];
  const pending = new Set<() => void>();
  server.use(
    http.get(
      "/api/channels/:channelId/composers",
      async ({ params, request }) => {
        let answer!: (value: Answer) => void;
        const settled = new Promise<Answer>((resolve) => {
          answer = resolve;
        });
        const release = () => answer("network");
        pending.add(release);
        calls.push({
          channelId: String(params.channelId),
          signal: request.signal,
          answer,
        });
        const decided = auto === undefined ? await settled : auto(calls.length);
        pending.delete(release);
        return toResponse(decided);
      },
    ),
  );
  onTestFinished(() => {
    for (const release of [...pending]) release();
  });
  return calls;
}

function newClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: SHELL_USER,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
  });
  return client;
}

function setup(
  client = newClient(),
  options?: Parameters<typeof useArchiveComposers>[1],
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(() => useArchiveComposers(CHANNEL_ID, options), {
    wrapper,
  });
  return { ...rendered, client };
}

/** 購読へ届いたものを順に記録する。解除の関数も返す */
function listen(
  subscribe: ReturnType<typeof setup>["result"]["current"]["subscribe"],
) {
  const received: ArchiveComposerCount[] = [];
  let stop!: () => void;
  act(() => {
    stop = subscribe((event) => received.push(event));
  });
  return { received, stop: () => act(() => stop()) };
}

const results = (events: ArchiveComposerCount[]) =>
  events.filter((event) => event.status !== "loading");

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("#501 C1-確認 T12 開いた時と2秒ごとの取得", () => {
  it("#501 AC-2（T12）: 開いた時に1回だけ取り、最初の描画から取得中（loading）を渡す。成功すると要求の番号と人数を渡す", async () => {
    const calls = respondCounts();
    const { result } = setup();
    expect(result.current.composers).toMatchObject({
      channelId: CHANNEL_ID,
      status: "loading",
    });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0].channelId).toBe(CHANNEL_ID);
    await advance(10);
    expect(calls).toHaveLength(1);
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    const composers = result.current.composers;
    if (composers.status !== "success") throw new Error("成功ではありません");
    expect(composers.channelId).toBe(CHANNEL_ID);
    expect(composers.count).toBe(0);
    expect(composers.seq).toBe(1);
    expect(composers.issuedSeq).toBe(1);
  });

  it("#501 AC-2（T12）: 以後は2秒ごとに取る（2秒より前には取らない）", async () => {
    const calls = respondCounts(() => ({ count: 0 }));
    const { result } = setup();
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    expect(calls).toHaveLength(1);
    await advance(1500);
    expect(calls).toHaveLength(1);
    await advance(600);
    await waitFor(() => expect(calls).toHaveLength(2));
    await advance(2000);
    await waitFor(() => expect(calls).toHaveLength(3));
  });

  it("#501 重大3（T12）: 応答が周期より遅いときは、その周期を飛ばして1件ずつ進む。遅れた分をまとめて送らない", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    await advance(5000);
    expect(calls).toHaveLength(1);
    act(() => calls[0].answer({ count: 2 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    await advance(100);
    expect(calls).toHaveLength(1);
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer({ count: 1 }));
    await advance(100);
    expect(calls).toHaveLength(2);
  });

  it("#501 AC-2（T12）: 失敗の後も次の周期で取り直し、成功で戻る。失敗は0人として渡さない", async () => {
    const calls = respondCounts((n) =>
      n === 1 ? { status: 500, code: "INTERNAL_ERROR" } : { count: 0 },
    );
    const { result } = setup();
    await waitFor(() => expect(result.current.composers.status).toBe("error"));
    expect(result.current.composers).not.toHaveProperty("count");
    await advance(2100);
    await waitFor(() =>
      expect(result.current.composers).toMatchObject({
        status: "success",
        count: 0,
        seq: 2,
      }),
    );
    expect(calls).toHaveLength(2);
  });

  it("#501 PR #568 指摘5（T12・T14）: retry は、決着していない要求があれば送らない。決着の後は周期を待たずに1件だけ送る（続けて呼んでも1件）", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => result.current.retry());
    await advance(10);
    expect(calls).toHaveLength(1);
    act(() => calls[0].answer({ status: 503, code: "UNAVAILABLE" }));
    await waitFor(() => expect(result.current.composers.status).toBe("error"));
    act(() => {
      result.current.retry();
      result.current.retry();
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    await advance(10);
    expect(calls).toHaveLength(2);
    act(() => calls[1].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers).toMatchObject({
        status: "success",
        seq: 2,
      }),
    );
  });

  it("#501 AC-2（T12）: 閉じたら（外したら）取得をやめる", async () => {
    const calls = respondCounts(() => ({ count: 1 }));
    const { result, unmount } = setup();
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    unmount();
    await advance(10_000);
    expect(calls).toHaveLength(1);
  });

  it("#501 重大3（T12）: 開き直した回は取得中から始め、閉じた回の0人を使わない", async () => {
    const calls = respondCounts();
    const client = newClient();
    const first = setup(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(first.result.current.composers.status).toBe("success"),
    );
    first.unmount();
    const second = setup(client);
    expect(second.result.current.composers.status).toBe("loading");
    await waitFor(() => expect(calls).toHaveLength(2));
    await advance(10);
    expect(second.result.current.composers.status).toBe("loading");
  });

  it("#501 重大3（T12）: 閉じた回の遅い成功・失敗は、開き直した回の結果にも購読にも混ざらない", async () => {
    const calls = respondCounts();
    const client = newClient();
    const first = setup(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    first.unmount();
    const second = setup(client);
    const feed = listen(second.result.current.subscribe);
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[0].answer({ count: 5 }));
    await advance(10);
    expect(second.result.current.composers.status).toBe("loading");
    act(() => calls[1].answer({ count: 0 }));
    await waitFor(() =>
      expect(second.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
      }),
    );
    expect(
      feed.received.some(
        (event) => event.status === "success" && event.count === 5,
      ),
    ).toBe(false);
    expect(
      results(feed.received).map((event) =>
        event.status === "success" ? event.count : event.status,
      ),
    ).toEqual([0]);
  });
});

describe("#501 C1-確認 T13 購読への同期の知らせ（発行と反映の区別）", () => {
  it("#501 T13: 購読を始めた時点で、それより前に発行した要求の番号を知らせる", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    const feed = listen(result.current.subscribe);
    expect(feed.received.length).toBeGreaterThanOrEqual(1);
    expect(feed.received[0]).toMatchObject({
      channelId: CHANNEL_ID,
      issuedSeq: 1,
    });
  });

  it("#501 T13: 発行は loading と番号で、結果はその番号で、それぞれ1回ずつ知らせる。番号は発行の順に増える", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    const feed = listen(result.current.subscribe);
    act(() => calls[0].answer({ count: 1 }));
    await waitFor(() => expect(results(feed.received)).toHaveLength(1));
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(feed.received.at(-1)).toMatchObject({
      channelId: CHANNEL_ID,
      status: "loading",
      issuedSeq: 2,
    });
    act(() => calls[1].answer({ status: 500, code: "INTERNAL_ERROR" }));
    await waitFor(() => expect(results(feed.received)).toHaveLength(2));
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
    act(() => calls[2].answer({ count: 0 }));
    await waitFor(() => expect(results(feed.received)).toHaveLength(3));
    const settled = results(feed.received);
    expect(
      settled.map((event) =>
        event.status === "success"
          ? { seq: event.seq, count: event.count }
          : { seq: event.seq, status: event.status },
      ),
    ).toEqual([
      { seq: 1, count: 1 },
      { seq: 2, status: "error" },
      { seq: 3, count: 0 },
    ]);
    for (const event of settled) {
      expect(event.channelId).toBe(CHANNEL_ID);
      expect(event.issuedSeq).toBeGreaterThanOrEqual(event.seq);
    }
  });

  it("#501 T13: 結果は、描画に反映する前に購読へ知らせる", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    const renderedAtNotice: string[] = [];
    act(() => {
      result.current.subscribe((event) => {
        if (event.status === "success")
          renderedAtNotice.push(result.current.composers.status);
      });
    });
    act(() => calls[0].answer({ count: 3 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    expect(renderedAtNotice).toEqual(["loading"]);
  });

  it("#501 T13: 解除した購読には、その後の発行も結果も知らせない", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    const feed = listen(result.current.subscribe);
    const before = feed.received.length;
    feed.stop();
    act(() => calls[0].answer({ count: 1 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(feed.received).toHaveLength(before);
  });
});

describe("#501 C1-確認 T17 送る直前の確認（beforeSend）", () => {
  it("#501 重大3（T17）: 決着していない定期の要求を先に終え、その後に新しい GET を1件送る。その結果を購読へ知らせてから決着する。待つ間は定期の取得を割り込ませない", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    const order: string[] = [];
    act(() => {
      result.current.subscribe((event) => {
        if (event.status === "success" && event.seq === 2)
          order.push(`知らせ:${event.count}`);
      });
    });
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend();
    });
    void checking.then(
      () => order.push("決着:成功"),
      () => order.push("決着:失敗"),
    );
    await advance(10);
    expect(calls).toHaveLength(1);
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() => expect(calls).toHaveLength(2));
    await advance(5000);
    expect(calls).toHaveLength(2);
    expect(order).toEqual([]);
    act(() => calls[1].answer({ count: 1 }));
    await act(async () => {
      await checking;
    });
    expect(order).toEqual(["知らせ:1", "決着:成功"]);
  });

  it("#501 重大3（T17）: 直前に0人を受けていても、その結果を流用せず、周期を待たずに新しい GET を送る", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend();
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer({ count: 0 }));
    await act(async () => {
      await expect(checking).resolves.toBeUndefined();
    });
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["通信の失敗", "network" as const],
    ["500", { status: 500, code: "INTERNAL_ERROR" }],
    ["503", { status: 503, code: "UNAVAILABLE" }],
  ])(
    "#501 本人回答⑤（T18）: 直前の確認が一時的な失敗（%s）なら、送ってよいとして成功で決着する。失敗は購読へ error で知らせる",
    async (_label, failure) => {
      const calls = respondCounts();
      const { result } = setup();
      await waitFor(() => expect(calls).toHaveLength(1));
      act(() => calls[0].answer({ count: 0 }));
      await waitFor(() =>
        expect(result.current.composers.status).toBe("success"),
      );
      const feed = listen(result.current.subscribe);
      let checking!: Promise<void>;
      act(() => {
        checking = result.current.beforeSend();
      });
      await waitFor(() => expect(calls).toHaveLength(2));
      act(() => calls[1].answer(failure));
      await act(async () => {
        await expect(checking).resolves.toBeUndefined();
      });
      expect(results(feed.received).at(-1)).toMatchObject({
        status: "error",
        seq: 2,
      });
    },
  );

  it.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
  ])(
    "#501 T20（判断の軽微1）: 直前の確認が %i %s なら、ApiError のまま失敗で決着する（送らない）",
    async (status, code) => {
      const calls = respondCounts();
      const { result } = setup();
      await waitFor(() => expect(calls).toHaveLength(1));
      act(() => calls[0].answer({ count: 0 }));
      await waitFor(() =>
        expect(result.current.composers.status).toBe("success"),
      );
      let checking!: Promise<void>;
      act(() => {
        checking = result.current.beforeSend();
      });
      await waitFor(() => expect(calls).toHaveLength(2));
      act(() => calls[1].answer({ status, code }));
      await act(async () => {
        await expect(checking).rejects.toMatchObject({ status, code });
      });
    },
  );

  it("#501 T19: 渡した中止の合図が中止されたら、失敗で決着する（送らない）", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    const controller = new AbortController();
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend(controller.signal);
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => controller.abort());
    await act(async () => {
      await expect(checking).rejects.toBeDefined();
    });
  });
});

describe("#501 C1-確認 T20 取得の拒否と規定外の応答", () => {
  it.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
  ])(
    "#501 T20: 定期の取得が %i %s なら、取得をやめ、onDenied に ApiError を1回渡す。0人にはしない",
    async (status, code) => {
      const calls = respondCounts(() => ({ status, code }));
      const onDenied = vi.fn();
      const { result } = setup(newClient(), { onDenied });
      await waitFor(() => expect(onDenied).toHaveBeenCalledTimes(1));
      expect(onDenied).toHaveBeenCalledWith(
        expect.objectContaining({ status, code }),
      );
      expect(result.current.composers.status).not.toBe("success");
      await advance(10_000);
      expect(calls).toHaveLength(1);
      expect(onDenied).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["負の数", { count: -1 }],
    ["小数", { count: 0.5 }],
    ["文字", { count: "0" }],
    ["余計な項目", { count: 0, names: ["testuser_501_a"] }],
  ])(
    "#501 T20（AC-4）: 形の違う応答（%s）は 0人にせず error として渡す",
    async (_label, body) => {
      // 続き1回目：形の違う応答は reportError に渡す（計画書 88行）。試験の実行環境で未処理の誤りにならないよう、この試験の中だけ差し替える
      const report = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      onTestFinished(() => report.mockRestore());
      respondCounts(() => ({ body }));
      const { result } = setup();
      await waitFor(() =>
        expect(result.current.composers.status).toBe("error"),
      );
    },
  );
});

/**
 * タブを裏・表にする（visibilitychange を出す）。その試験で初めて呼んだ時に document の visibilityState・hidden の
 * 元の定義を控え、試験の終わりに元へ戻す（元が document 自身になければ、足した定義だけを外す）。戻す時は通知を出さない
 */
let visibilityKept = false;
function setVisibility(state: "visible" | "hidden") {
  if (!visibilityKept) {
    visibilityKept = true;
    const kept = (["visibilityState", "hidden"] as const).map(
      (name) =>
        [name, Object.getOwnPropertyDescriptor(document, name)] as const,
    );
    onTestFinished(() => {
      for (const [name, descriptor] of kept) {
        if (descriptor) Object.defineProperty(document, name, descriptor);
        else Reflect.deleteProperty(document, name);
      }
      visibilityKept = false;
    });
  }
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state === "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

// #501 C1-確認 補い1回目（統括の答え 2026-12-27）：計画書 76行の「押し直しと再表示も同じ入口を通し、同時に1件」の再表示。
// タブが裏から表に戻った時は、周期を待たずに1件取る。走っている1件・送る直前の確認とは重ねない。閉じた後は取らない
describe("#501 C1-確認 T12 再表示（裏から表に戻った時の取り直し）", () => {
  const showAgain = () => {
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));
  };

  it("#501 T12（再表示）: 表に戻ったら、周期を待たずに1件取り、その結果を渡す", async () => {
    const calls = respondCounts((n) => ({ count: n === 1 ? 1 : 4 }));
    const { result } = setup();
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    expect(calls).toHaveLength(1);
    showAgain();
    await waitFor(() => expect(calls).toHaveLength(2), { timeout: 500 });
    await waitFor(() =>
      expect(result.current.composers).toMatchObject({
        status: "success",
        count: 4,
        seq: 2,
      }),
    );
    await advance(10);
    expect(calls).toHaveLength(2);
  });

  it("#501 T12（再表示）: 走っている1件があれば、表に戻っても重ねて送らない", async () => {
    const calls = respondCounts();
    setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    showAgain();
    await advance(50);
    expect(calls).toHaveLength(1);
  });

  it("#501 T12（再表示）: 閉じた後は、表に戻っても取らない", async () => {
    const calls = respondCounts(() => ({ count: 0 }));
    const { result, unmount } = setup();
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    unmount();
    showAgain();
    await advance(50);
    expect(calls).toHaveLength(1);
  });

  it("#501 T12・T17（再表示）: 送る直前の確認の間（走っている定期の1件を待つ間も、直前の GET を待つ間も）は、表に戻っても割り込ませない", async () => {
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend();
    });
    showAgain();
    await advance(50);
    expect(calls).toHaveLength(1);
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() => expect(calls).toHaveLength(2));
    showAgain();
    await advance(50);
    expect(calls).toHaveLength(2);
    act(() => calls[1].answer({ count: 0 }));
    await act(async () => {
      await expect(checking).resolves.toBeUndefined();
    });
  });
});

// #501 C1-確認 補い2回目（統括の採用 2026-12-27）：計画書 88行「人数の不正な形も契約違反として記録、人数不明・自動再試行停止」。
// 形の違う応答（ZodError）は、ブラウザの標準の reportError に1回の応答につき1回だけ渡す（先例 features/access-loss/access-loss-broadcast.ts）。
// その後は周期でも再表示でも取り直さず、retry の時だけ取り直す。送る直前の確認で形が違う時も1回記録し、送ってよいとして決着する。
// 通信の失敗・5xx・拒否・中止は記録しない。通信の失敗と 5xx は、今までどおり周期で取り直す
describe("#501 C1-確認 補い2回目 規定外の応答の記録と自動の取り直しの停止（計画書 88行）", () => {
  /** reportError は試験の実行環境で未処理の誤りとして扱われるため、この試験の中だけ差し替える（先例 #506 channel-folders.access-loss.test.tsx） */
  function spyReport() {
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    onTestFinished(() => report.mockRestore());
    return report;
  }
  const showAgain = () => {
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));
  };

  it.each([
    ["負の数", { count: -1 }],
    ["文字", { count: "0" }],
    ["余計な項目", { count: 0, names: ["testuser_501_a"] }],
  ])(
    "#501 計画書88行: 定期の取得の形の違う応答（%s）は、ZodError を reportError に1回だけ渡し、以後は周期で取り直さない",
    async (_label, body) => {
      const report = spyReport();
      const calls = respondCounts(() => ({ body }));
      const { result } = setup();
      await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      expect(report.mock.calls[0][0]).toBeInstanceOf(ZodError);
      expect(result.current.composers.status).toBe("error");
      await advance(10_000);
      expect(calls).toHaveLength(1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(result.current.composers.status).toBe("error");
    },
  );

  it("#501 計画書88行: 形の違う応答の後は、表に戻っても取り直さない", async () => {
    const report = spyReport();
    const calls = respondCounts(() => ({ body: { count: -1 } }));
    setup();
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    showAgain();
    await advance(50);
    expect(calls).toHaveLength(1);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("#501 計画書88行・T14: 形の違う応答の後は retry の時だけ取り直す。正しい応答なら、2秒ごとの取得に戻る", async () => {
    const report = spyReport();
    const calls = respondCounts((n) =>
      n === 1 ? { body: { count: -1 } } : { count: 0 },
    );
    const { result } = setup();
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    await advance(10_000);
    expect(calls).toHaveLength(1);
    act(() => result.current.retry());
    await waitFor(() =>
      expect(result.current.composers).toMatchObject({
        status: "success",
        count: 0,
        seq: 2,
      }),
    );
    expect(calls).toHaveLength(2);
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("#501 計画書88行・T14: retry の応答も形が違えば、その応答でも1回だけ記録し、また周期では取り直さない", async () => {
    const report = spyReport();
    const calls = respondCounts(() => ({ body: { count: 0.5 } }));
    const { result } = setup();
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    act(() => result.current.retry());
    await waitFor(() => expect(calls).toHaveLength(2));
    await waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    expect(report.mock.calls[1][0]).toBeInstanceOf(ZodError);
    await advance(10_000);
    expect(calls).toHaveLength(2);
    expect(report).toHaveBeenCalledTimes(2);
    expect(result.current.composers.status).toBe("error");
  });

  it("#501 計画書88行・本人回答⑤（T18）: 送る直前の確認の応答の形が違う時も1回だけ記録し、送ってよいとして成功で決着する", async () => {
    const report = spyReport();
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend();
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer({ body: { count: -1 } }));
    await act(async () => {
      await expect(checking).resolves.toBeUndefined();
    });
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    expect(report.mock.calls[0][0]).toBeInstanceOf(ZodError);
    await advance(50);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["通信の失敗", "network" as const],
    ["500", { status: 500, code: "INTERNAL_ERROR" }],
    ["503", { status: 503, code: "UNAVAILABLE" }],
  ])(
    "#501 計画書88行: 定期の取得の一時的な失敗（%s）は記録せず、今までどおり次の周期で取り直す",
    async (_label, failure) => {
      const report = spyReport();
      const calls = respondCounts((n) => (n === 1 ? failure : { count: 0 }));
      const { result } = setup();
      await waitFor(() =>
        expect(result.current.composers.status).toBe("error"),
      );
      await advance(2100);
      await waitFor(() =>
        expect(result.current.composers).toMatchObject({
          status: "success",
          seq: 2,
        }),
      );
      expect(calls).toHaveLength(2);
      expect(report).not.toHaveBeenCalled();
    },
  );

  it.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
  ])(
    "#501 計画書88行: 定期の取得の拒否（%i %s）は記録しない（onDenied に渡すだけ）",
    async (status, code) => {
      const report = spyReport();
      respondCounts(() => ({ status, code }));
      const onDenied = vi.fn();
      setup(newClient(), { onDenied });
      await waitFor(() => expect(onDenied).toHaveBeenCalledTimes(1));
      await advance(50);
      expect(report).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["通信の失敗", "network" as const],
    ["503", { status: 503, code: "UNAVAILABLE" }],
    ["409 CONFLICT", { status: 409, code: "CONFLICT" }],
  ])(
    "#501 計画書88行: 送る直前の確認の失敗（%s）は記録しない",
    async (_label, failure) => {
      const report = spyReport();
      const calls = respondCounts();
      const { result } = setup();
      await waitFor(() => expect(calls).toHaveLength(1));
      act(() => calls[0].answer({ count: 0 }));
      await waitFor(() =>
        expect(result.current.composers.status).toBe("success"),
      );
      let checking!: Promise<void>;
      act(() => {
        checking = result.current.beforeSend();
      });
      await waitFor(() => expect(calls).toHaveLength(2));
      act(() => calls[1].answer(failure));
      await act(async () => {
        await checking.catch(() => undefined);
      });
      await advance(50);
      expect(report).not.toHaveBeenCalled();
    },
  );

  it("#501 計画書88行・T19: 送る直前の確認を中止しても記録しない", async () => {
    const report = spyReport();
    const calls = respondCounts();
    const { result } = setup();
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(result.current.composers.status).toBe("success"),
    );
    const controller = new AbortController();
    let checking!: Promise<void>;
    act(() => {
      checking = result.current.beforeSend(controller.signal);
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => controller.abort());
    await act(async () => {
      await expect(checking).rejects.toBeDefined();
    });
    await advance(50);
    expect(report).not.toHaveBeenCalled();
  });
});

// #501 C1-確認 補い3回目（コードレビュー1回目の統括判断 2026-12-27）：重大1（フックの側）・軽微2・軽微3・参考（古い要求の拒否）。
// 渡す形は変えない（beforeSend の決着・onDenied・取得の要求の件数・reportError の回数だけで確かめる）
describe("#501 C1-確認 補い3回目 コードレビュー1回目の指摘", () => {
  function spyReport() {
    // reportError は試験の実行環境で未処理の誤りとして扱われるため、この試験の中だけ差し替える（先例 #506）
    const report = vi
      .spyOn(globalThis, "reportError")
      .mockImplementation(() => undefined);
    onTestFinished(() => report.mockRestore());
    return report;
  }

  it.each([
    ["403 FORBIDDEN", { status: 403, code: "FORBIDDEN" }],
    ["404", { status: 404, code: "NOT_FOUND" }],
    ["409 CONFLICT", { status: 409, code: "CONFLICT" }],
    ["401", { status: 401, code: "UNAUTHENTICATED" }],
    [
      "409 SESSION_USER_MISMATCH",
      { status: 409, code: "SESSION_USER_MISMATCH" },
    ],
  ])(
    "#501 重大1: 送る直前の確認が待っていた先の要求が %s で決着したら、新しい要求を出さず、その失敗で決着する（送らない）",
    async (_label, failure) => {
      const calls = respondCounts();
      const { result } = setup();
      await waitFor(() => expect(calls).toHaveLength(1));
      act(() => calls[0].answer({ count: 0 }));
      await waitFor(() =>
        expect(result.current.composers.status).toBe("success"),
      );
      act(() => result.current.retry());
      await waitFor(() => expect(calls).toHaveLength(2));
      let checking!: Promise<void>;
      act(() => {
        checking = result.current.beforeSend();
      });
      checking.catch(() => undefined);
      await advance(10);
      act(() => calls[1].answer(failure));
      await advance(50);
      expect(calls).toHaveLength(2);
      await act(async () => {
        await expect(checking).rejects.toMatchObject({
          status: failure.status,
          code: failure.code,
        });
      });
    },
  );

  it.each([
    ["403 FORBIDDEN_ORIGIN", { status: 403, code: "FORBIDDEN_ORIGIN" }],
    ["422", { status: 422, code: "VALIDATION_ERROR" }],
  ])(
    "#501 軽微2: 定期の取得が %s なら1回だけ記録し、onDenied（資格の確かめ）には渡さず、周期でも取り直さない",
    async (_label, failure) => {
      const report = spyReport();
      const calls = respondCounts(() => failure);
      const onDenied = vi.fn();
      const { result } = setup(newClient(), { onDenied });
      await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      await advance(10_000);
      expect(calls).toHaveLength(1);
      expect(report).toHaveBeenCalledTimes(1);
      expect(onDenied).not.toHaveBeenCalled();
      expect(result.current.composers.status).toBe("error");
    },
  );

  it("#501 軽微3: StrictMode（効果の登録 → 解除 → 再登録）で開いても、最初の取得は周期を待たずに1件だけ届き、重ならない", async () => {
    const calls = respondCounts(() => ({ count: 0 }));
    const client = newClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useArchiveComposers(CHANNEL_ID), {
      wrapper,
      reactStrictMode: true,
    });
    await waitFor(() => expect(calls).toHaveLength(1), { timeout: 500 });
    await waitFor(
      () =>
        expect(result.current.composers).toMatchObject({
          status: "success",
          count: 0,
        }),
      { timeout: 500 },
    );
    await advance(50);
    expect(calls).toHaveLength(1);
  });

  it("#501 参考: 閉じた回の要求が遅れて 403 で決着しても、開き直した回に拒否を知らせず、開き直した回の取得を止めない", async () => {
    const calls = respondCounts();
    const client = newClient();
    const closedDenied = vi.fn();
    const openDenied = vi.fn();
    const first = setup(client, { onDenied: closedDenied });
    await waitFor(() => expect(calls).toHaveLength(1));
    first.unmount();
    const second = setup(client, { onDenied: openDenied });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[0].answer({ status: 403, code: "FORBIDDEN" }));
    await advance(10);
    expect(openDenied).not.toHaveBeenCalled();
    expect(closedDenied).not.toHaveBeenCalled();
    act(() => calls[1].answer({ count: 0 }));
    await waitFor(() =>
      expect(second.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
      }),
    );
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(openDenied).not.toHaveBeenCalled();
  });
});

// 補い6回目：人数のキー（composerPresenceKeys.count）に入れる「開いた回」と「利用者」を、見える動きで確かめる。
// 期待は設計書 docs/design/channels.md「アーカイブの確認の書き込み中の人数」の「キーに利用者・チャンネル・開いた回の番号を入れ、
// 同じ QueryClient でも閉じた回の結果を開き直した回に使わない」と、presence-api.ts の注記（利用者が替わったときに前の利用者の人数を使わない）。
// 描画のたびの取得状態を記録し、一瞬でも他の回・他の利用者の人数を渡したら落とす
const OTHER_USER = {
  id: "01JTESTUSER000000000000502",
  displayName: "testuser_502",
  loginId: "testuser_502",
} as const;

function sessionOf(user: { id: string; displayName: string; loginId: string }) {
  return {
    user,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
  };
}

/** 描画のたびに渡した取得状態を記録する */
function setupRecorded(client: QueryClient) {
  const seen: ArchiveComposerCount[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    () => {
      const hook = useArchiveComposers(CHANNEL_ID);
      seen.push(hook.composers);
      return hook;
    },
    { wrapper },
  );
  return { ...rendered, seen };
}

const countsOf = (events: ArchiveComposerCount[]) =>
  events.flatMap((event) => (event.status === "success" ? [event.count] : []));

describe("#501 C1-確認 補い6回目 人数のキー（開いた回・利用者）", () => {
  it("#501 人数のキー（T12）: 同じ QueryClient で1回目を開いたまま2回目を開くと、2回目は自分の要求を送り、1回目の人数が届いても自分の応答まで取得中のまま", async () => {
    const calls = respondCounts();
    const client = newClient();
    const first = setupRecorded(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    const second = setupRecorded(client);
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[0].answer({ count: 3 }));
    await waitFor(() =>
      expect(first.result.current.composers).toMatchObject({
        status: "success",
        count: 3,
      }),
    );
    await advance(10);
    expect(second.result.current.composers.status).toBe("loading");
    expect(countsOf(second.seen)).toEqual([]);
    act(() => calls[1].answer({ count: 1 }));
    await waitFor(() =>
      expect(second.result.current.composers).toMatchObject({
        status: "success",
        count: 1,
      }),
    );
    expect(new Set(countsOf(second.seen))).toEqual(new Set([1]));
    // 2回目の応答も、1回目には混ざらない
    expect(new Set(countsOf(first.seen))).toEqual(new Set([3]));
  });

  it("#501 人数のキー（T12）: 利用者Aで人数を取った後、同じ QueryClient のまま利用者Bで同じチャンネルを開くと、Aの人数は出ず、Bの応答だけが出る", async () => {
    const calls = respondCounts();
    const client = newClient();
    const userA = setupRecorded(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 3 }));
    await waitFor(() =>
      expect(userA.result.current.composers).toMatchObject({
        status: "success",
        count: 3,
      }),
    );
    userA.unmount();
    act(() => {
      client.setQueryData(authKeys.session, sessionOf(OTHER_USER));
    });
    const userB = setupRecorded(client);
    expect(countsOf(userB.seen)).toEqual([]);
    await waitFor(() => expect(calls).toHaveLength(2));
    await advance(10);
    expect(userB.result.current.composers.status).toBe("loading");
    act(() => calls[1].answer({ count: 1 }));
    await waitFor(() =>
      expect(userB.result.current.composers).toMatchObject({
        status: "success",
        count: 1,
      }),
    );
    expect(new Set(countsOf(userB.seen))).toEqual(new Set([1]));
  });

  it("#501 人数のキー（T12）: 開いたまま利用者がAからBに替わると、替わった後の描画にAの人数を一度も渡さず、Bの応答だけを渡す", async () => {
    const calls = respondCounts();
    const client = newClient();
    const opened = setupRecorded(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 3 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 3,
      }),
    );
    const before = opened.seen.length;
    act(() => {
      client.setQueryData(authKeys.session, sessionOf(OTHER_USER));
    });
    expect(opened.seen.length).toBeGreaterThan(before);
    expect(countsOf(opened.seen.slice(before))).toEqual([]);
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer({ count: 1 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 1,
      }),
    );
    expect(new Set(countsOf(opened.seen.slice(before)))).toEqual(new Set([1]));
  });
});

// 補い8回目：重い検査の3回目で残った見逃し（案1・案3・案4の新しいセッションの側）。期待は設計書 docs/design/channels.md
// 「取得の進み方」の「保護中・セッションが替わった後に届いた応答は、結果として反映しない（購読にも描画にも渡さない）」
// 「開発時の二重の登録で、前の登録の要求が取り消されて残っていれば、その決着の後に、まだ何も得ていない場合だけすぐ取る」
// 「閉じた・外から取り消した要求は結果として扱わない」と、「403 FORBIDDEN・404・409 CONFLICT は取得をやめ、入口へ1回渡す」から決める

/** 同じ利用者 ID のまま、セッションのキャッシュを新しく作り直す（同じ利用者の再ログイン） */
function renewSameSession(client: QueryClient) {
  act(() => {
    const same = client.getQueryData(authKeys.session);
    client.removeQueries({ queryKey: authKeys.session, exact: true });
    client.setQueryData(authKeys.session, same);
  });
}

/** 描画のたびの取得状態と、購読へ届いたものを記録する */
function setupWatched(
  client: QueryClient,
  options?: Parameters<typeof useArchiveComposers>[1],
  renderOptions: { reactStrictMode?: boolean } = {},
) {
  const seen: ArchiveComposerCount[] = [];
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = renderHook(
    () => {
      const hook = useArchiveComposers(CHANNEL_ID, options);
      seen.push(hook.composers);
      return hook;
    },
    { wrapper, ...renderOptions },
  );
  const feed = listen(rendered.result.current.subscribe);
  return { ...rendered, seen, feed };
}

const statusesOf = (events: ArchiveComposerCount[]) =>
  events.map((event) => event.status);

describe("#501 C1-確認 補い8回目 反映しない応答（新しいセッション・取り消した要求）", () => {
  it("#501 案1: 人数の要求を待つ間に同じ利用者 ID の新しいセッションに替わると、遅れて届いた3人は描画にも購読にも渡さず、次の要求の応答だけを渡す", async () => {
    const calls = respondCounts();
    const client = newClient();
    const opened = setupWatched(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    renewSameSession(client);
    act(() => calls[0].answer({ count: 3 }));
    await advance(10);
    expect(countsOf(opened.seen)).toEqual([]);
    expect(countsOf(opened.feed.received)).toEqual([]);
    expect(opened.result.current.composers.status).toBe("loading");
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => calls[1].answer({ count: 1 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 1,
        seq: 2,
      }),
    );
    expect(new Set(countsOf(opened.seen))).toEqual(new Set([1]));
    expect(countsOf(opened.feed.received)).toEqual([1]);
  });

  it("#501 案4（新しいセッション）: 人数の要求を待つ間に同じ利用者 ID の新しいセッションに替わると、遅れて届いた 403 FORBIDDEN は結果にせず、入口の確かめ（onDenied）も呼ばず、取得も止めない", async () => {
    const calls = respondCounts();
    const client = newClient();
    const onDenied = vi.fn();
    const opened = setupWatched(client, { onDenied });
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
      }),
    );
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    renewSameSession(client);
    act(() => calls[1].answer({ status: 403, code: "FORBIDDEN" }));
    await advance(10);
    expect(onDenied).not.toHaveBeenCalled();
    expect(statusesOf(opened.seen)).not.toContain("error");
    expect(statusesOf(opened.feed.received)).not.toContain("error");
    // 描画には、その要求の前に反映した最後の結果（0人）を渡す
    expect(opened.result.current.composers).toMatchObject({
      status: "success",
      count: 0,
      seq: 1,
    });
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
    act(() => calls[2].answer({ count: 1 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 1,
        seq: 3,
      }),
    );
    expect(onDenied).not.toHaveBeenCalled();
  });

  it("#501 案3: StrictMode の二重の登録で取り消した要求は、失敗として購読にも描画にも渡さず、周期を待たずに次の1件を取り、その応答を渡す", async () => {
    const calls = respondCounts();
    const client = newClient();
    const startedAt = Date.now();
    const opened = setupWatched(client, undefined, { reactStrictMode: true });
    // 取り消した1件目は送る前に止まって通信に現れないことがあるため、通信の件数ではなく、発行番号2と生きた要求1件を併せて待つ
    await waitFor(() => {
      expect(
        maxIssued([...opened.seen, ...opened.feed.received]),
      ).toBeGreaterThanOrEqual(2);
      expect(calls.filter((call) => !call.signal.aborted)).toHaveLength(1);
    });
    // 周期（2秒）を待たずに出した（偽の時計の経過で見る）
    expect(Date.now() - startedAt).toBeLessThan(2000);
    const live = calls.filter((call) => !call.signal.aborted);
    act(() => live[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
        seq: 2,
      }),
    );
    expect(statusesOf(opened.seen)).not.toContain("error");
    expect(statusesOf(opened.feed.received)).not.toContain("error");
    await advance(50);
    expect(calls.filter((call) => !call.signal.aborted)).toHaveLength(1);
  });
});

// 補い9回目：独立確認（codex-501-同値の変異の証明-20261228.md）で「違いがある」とされた見逃しのうち、試験の案①・⑤・③。
// 確かめるのは、フックの公開の結果（composers）・購読・通信の件数・送る直前の確認の成否だけ。応答の先後は保留した応答と偽の時計で作る。
// 「外から取り消す」は、公開の QueryClient の cancelQueries で人数の取得だけを取り消す（本人・文書・押した合図は変えない）。
// 期待は設計書 docs/design/channels.md から決める：
//   ① 797行「同時に1件まで。前の要求が決着していなければその回は飛ばし」、ChannelArchiveDialog の「やり直し……決着していない要求があれば何もしない（並行させない）」
//      （取り消した要求も、その決着（後始末）までは決着していない要求として数える）
//   ⑤ 810行「中止の合図……なら失効させ、その理由を投げる」、813行「ほかは中止で beforeSend が失敗する。次の人数の要求は出さない」、
//      814行「控えを外すのは……beforeSend がその確定で失敗した時」（失敗の後は通常の取得が止まらない）
//   ③ 816行「前の結果を流用せずに新しい要求を必ず1件送り、その結果を……知らせてから決着する」（自分の要求の結果がなければ送らない）と 813行
const maxIssued = (events: ArchiveComposerCount[]) =>
  Math.max(0, ...events.map((event) => event.issuedSeq));

/** 約束の決着を、成功なら "成功"、失敗ならその理由として受け取る（決着するまでは "未決着"） */
function track(promise: Promise<void>) {
  const state: { value: unknown } = { value: "未決着" };
  void promise.then(
    () => {
      state.value = "成功";
    },
    (error: unknown) => {
      state.value = error;
    },
  );
  return state;
}

const isAbortError = (value: unknown) =>
  value instanceof DOMException && value.name === "AbortError";

/**
 * 開いた時（openedAt）から数えた次の周期（2秒ごと）の100ミリ秒後まで時計を進める。要求が決着していない間に呼べば、その周期の取得は
 * 重ねずに飛ばされ、続く確かめは次の周期まで約1.9秒の間に収まる（自動でも進む時計が周期をまたいで、件数が変わるのを避ける）
 */
async function passCycle(openedAt: number) {
  const elapsed = Date.now() - openedAt;
  await advance(2000 - (elapsed % 2000) + 100);
}

describe("#501 C1-確認 補い9回目 取り消しと中止の合図", () => {
  it("#501 案①: やり直しの要求を外から取り消した直後（同じ処理の中）は、やり直しも裏から表への戻りも新しい要求を出さない。決着の後のやり直しは1件だけ出す", async () => {
    const calls = respondCounts();
    const client = newClient();
    const openedAt = Date.now();
    const opened = setupWatched(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ status: 500, code: "INTERNAL" }));
    await waitFor(() =>
      expect(opened.result.current.composers.status).toBe("error"),
    );
    act(() => opened.result.current.retry());
    await waitFor(() => expect(calls).toHaveLength(2));
    await passCycle(openedAt);
    expect(calls).toHaveLength(2);
    expect(maxIssued(opened.feed.received)).toBe(2);
    act(() => {
      void client.cancelQueries({ queryKey: composerPresenceKeys.all });
      opened.result.current.retry();
      setVisibility("hidden");
      setVisibility("visible");
    });
    expect(maxIssued(opened.feed.received)).toBe(2);
    await advance(10);
    expect(calls[1].signal.aborted).toBe(true);
    expect(calls).toHaveLength(2);
    expect(maxIssued(opened.feed.received)).toBe(2);
    act(() => opened.result.current.retry());
    await waitFor(() => expect(calls).toHaveLength(3));
    act(() => opened.result.current.retry());
    await advance(10);
    expect(calls).toHaveLength(3);
    act(() => calls[2].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
        seq: 3,
      }),
    );
  });

  it("#501 案⑤: 取得が済んだ後に、中止済みの合図で送る直前の確認を呼ぶと、新しい要求を出さずに中止（AbortError）で失敗し、次の周期の取得は止まらない", async () => {
    const calls = respondCounts();
    const openedAt = Date.now();
    const opened = setupWatched(newClient());
    await waitFor(() => expect(calls).toHaveLength(1));
    await passCycle(openedAt);
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers.status).toBe("success"),
    );
    expect(calls).toHaveLength(1);
    let outcome!: ReturnType<typeof track>;
    act(() => {
      outcome = track(opened.result.current.beforeSend(AbortSignal.abort()));
    });
    await advance(10);
    expect(isAbortError(outcome.value)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(maxIssued(opened.feed.received)).toBe(1);
    // resume を呼ばなくても、送る直前の確認の失敗で予約は外れ、通常の取得に戻る
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("#501 案⑤: 定期の取得を待つ間に、中止済みの合図で送る直前の確認を呼ぶと、その応答を待たずに中止（AbortError）で失敗する", async () => {
    const calls = respondCounts();
    const opened = setupWatched(newClient());
    await waitFor(() => expect(calls).toHaveLength(1));
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers.status).toBe("success"),
    );
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(2));
    let outcome!: ReturnType<typeof track>;
    act(() => {
      outcome = track(opened.result.current.beforeSend(AbortSignal.abort()));
    });
    await advance(10);
    expect(isAbortError(outcome.value)).toBe(true);
    expect(calls).toHaveLength(2);
    act(() => calls[1].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        seq: 2,
      }),
    );
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
  });

  it("#501 案③: 前の成功があるとき、送る直前の確認の要求だけを外から取り消すと、前の結果を流用せずに中止（AbortError）で失敗する。押した合図はそのままで、次の周期の取得に戻る", async () => {
    const calls = respondCounts();
    const client = newClient();
    const openedAt = Date.now();
    const opened = setupWatched(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    await passCycle(openedAt);
    act(() => calls[0].answer({ count: 0 }));
    await waitFor(() =>
      expect(opened.result.current.composers).toMatchObject({
        status: "success",
        count: 0,
        seq: 1,
      }),
    );
    const pressed = new AbortController();
    let outcome!: ReturnType<typeof track>;
    act(() => {
      outcome = track(opened.result.current.beforeSend(pressed.signal));
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => {
      void client.cancelQueries({ queryKey: composerPresenceKeys.all });
    });
    await advance(10);
    expect(calls[1].signal.aborted).toBe(true);
    expect(pressed.signal.aborted).toBe(false);
    expect(isAbortError(outcome.value)).toBe(true);
    expect(calls).toHaveLength(2);
    await advance(2100);
    await waitFor(() => expect(calls).toHaveLength(3));
  });

  it("#501 案③: まだ結果がない（最初の要求も取り消した）とき、送る直前の確認の要求も外から取り消すと、中止（AbortError）で失敗する（ほかの種類の失敗に変わらない）", async () => {
    const calls = respondCounts();
    const client = newClient();
    const openedAt = Date.now();
    const opened = setupWatched(client);
    await waitFor(() => expect(calls).toHaveLength(1));
    await passCycle(openedAt);
    act(() => {
      void client.cancelQueries({ queryKey: composerPresenceKeys.all });
    });
    await advance(10);
    expect(calls[0].signal.aborted).toBe(true);
    expect(opened.result.current.composers.status).toBe("loading");
    let outcome!: ReturnType<typeof track>;
    act(() => {
      outcome = track(
        opened.result.current.beforeSend(new AbortController().signal),
      );
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    act(() => {
      void client.cancelQueries({ queryKey: composerPresenceKeys.all });
    });
    await advance(10);
    expect(calls[1].signal.aborted).toBe(true);
    expect(isAbortError(outcome.value)).toBe(true);
    expect(calls).toHaveLength(2);
  });
});
