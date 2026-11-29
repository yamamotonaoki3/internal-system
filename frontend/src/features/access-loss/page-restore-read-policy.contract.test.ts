// #391 変異 T2〜T5（絞ったミューテーションの判定 reports/mutation-runs/2026-11-29-pr391/judgement.md の表。AC-4・AC-7・AC-8）：
// 読み取りの失敗の方針（installPageRestoreReadPolicy）が、共通の API の層の口（setReadFailurePolicy）に渡す3つの関数
// （方針・送る前の確かめ beforeResend・送った後の見張り watchResend）の約束を、口の受け取り側から直接確かめる。
// 約束の出どころ：設計書 docs/design/access-loss.md の「覆いの間の通常の読み取りの失敗」の「ファイルと役割」（ReadResendWatch の返り値は見張りの解除）・
// 「待たせるものと、待たせないもの」（方針は、呼び出し元の信号が中断されていないときだけ待たせる）・「状態 × 出来事」（送った後の見張りは、
// handedOff・読み込み直しの waiting・reloading で取りやめ）、C-213 の細部 (4)、AC-8（解除の後に待機・購読を残さない）。
// setReadFailurePolicy だけを、渡された関数を受け取る差し替えにする（本物の api-client との接続は page-restore-read-policy.test.ts で確かめる）。
// 復元の状態と読み込み直しの状態は、手で切り替えられる差し替え（page-restore-read-policy.test.ts と同じ形）。データはすべて架空（[UNIT_TEST]）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ReadFailurePolicy,
  ReadResendCheck,
  ReadResendWatch,
} from "../../services/api-client";
import { trackAbortListeners } from "../../test/read-policy-harness";
import { installPageRestoreReadPolicy } from "./page-restore-read-policy";

const stores = vi.hoisted(() => {
  function store<T extends string>(initial: T) {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set(next: T) {
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  }
  return {
    restore: store<"idle" | "prepared" | "verifying" | "failed" | "handedOff">(
      "idle",
    ),
    reload: store<"idle" | "waiting" | "reloading">("idle"),
  };
});

/** 方針が口に渡した関数（登録のたびに書き換わる） */
const passed = vi.hoisted(() => ({
  current: undefined as
    | undefined
    | {
        policy: ReadFailurePolicy;
        beforeResend?: ReadResendCheck;
        watchResend?: ReadResendWatch;
      },
}));

vi.mock("../../services/api-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  setReadFailurePolicy: (
    policy: ReadFailurePolicy,
    options: { beforeResend?: ReadResendCheck; watchResend?: ReadResendWatch },
  ) => {
    passed.current = { policy, ...options };
    return () => undefined;
  },
}));
vi.mock("./page-restore-guard", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getPageRestoreState: stores.restore.get,
  subscribePageRestoreState: stores.restore.subscribe,
}));
vi.mock("./reload-after-access-loss", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
  requestUserSwitchReload: vi.fn(),
  getAccessLossReloadState: stores.reload.get,
  subscribeAccessLossReloadState: stores.reload.subscribe,
}));

const PATH = "/test-391/contract-read";
const stops: (() => void)[] = [];

/** 方針を登録し、口に渡された3つの関数を返す */
function install() {
  const stop = installPageRestoreReadPolicy({
    isImmediateRequest: () => false,
  });
  stops.push(stop);
  const given = passed.current;
  if (given?.beforeResend === undefined || given.watchResend === undefined)
    throw new Error(
      "[UNIT_TEST]391 準備の誤り：方針が送る前の確かめ・送った後の見張りを渡していません",
    );
  return {
    stop,
    policy: given.policy,
    watchResend: given.watchResend,
  };
}

beforeEach(() => {
  stores.restore.set("idle");
  stores.reload.set("idle");
  passed.current = undefined;
});
afterEach(() => {
  // 方針を先に解除し、その後に状態を戻す（read-policy-harness と同じ順）
  for (const stop of stops.splice(0).reverse()) stop();
  stores.restore.set("idle");
  stores.reload.set("idle");
});

describe("#391 変異 T2 AC-8：待たせた要求が終わったら、その待ちを残さない", () => {
  it.each([
    [
      "送り直し（復元が idle に戻った）",
      "retry",
      () => stores.restore.set("idle"),
    ],
    [
      "元の失敗（復元が handedOff になった）",
      "rejectOriginal",
      () => stores.restore.set("handedOff"),
    ],
    [
      "取り消し（呼び出し元の信号の中断）",
      "cancel",
      (controller: AbortController) => controller.abort(),
    ],
  ] as const)(
    "#391 変異 T2 AC-8: 覆いの間に待たせた要求が%sで終わったら、その信号の abort の聞き手を外し、後の知らせ・方針の解除で、終わった待ちを処理し直さない（信号に触れない）",
    async (_label, expected, end) => {
      const { policy, stop } = install();
      stores.restore.set("verifying");
      const controller = new AbortController();
      const tracked = trackAbortListeners(controller.signal);
      const decision = policy({
        method: "get",
        url: PATH,
        signal: controller.signal,
      });
      if (decision === undefined)
        throw new Error(
          "[UNIT_TEST]391 準備の誤り：覆いの間に待たせていません",
        );
      end(controller);
      await expect(decision).resolves.toBe(expected);
      expect(tracked.active()).toBe(0);
      const touched = tracked.touches();
      // 後の知らせ（覆い直し・引き渡し・読み込み直しの開始）と、方針の解除
      stores.restore.set("verifying");
      stores.restore.set("handedOff");
      stores.reload.set("waiting");
      stop();
      expect(tracked.touches()).toBe(touched);
    },
  );
});

describe("#391 変異 T3 AC-4：方針が受け取った時点で中断済みの信号の要求は待たせない", () => {
  it("#391 変異 T3 AC-4: 覆いの間でも、方針が受け取った時点で呼び出し元の信号が中断済みなら、待たせない（undefined を返し、聞き手を付けない）", () => {
    const { policy } = install();
    stores.restore.set("verifying");
    const controller = new AbortController();
    const tracked = trackAbortListeners(controller.signal);
    controller.abort();
    expect(
      policy({ method: "get", url: PATH, signal: controller.signal }),
    ).toBeUndefined();
    expect(tracked.active()).toBe(0);
  });
});

describe("#391 変異 T4 AC-7：見張りを付ける時点で、もう取りやめるべきなら、その場で取りやめさせる", () => {
  it.each([
    ["復元が handedOff", () => stores.restore.set("handedOff")],
    [
      "読み込み直しが waiting（復元は idle）",
      () => stores.reload.set("waiting"),
    ],
    [
      "読み込み直しが reloading（復元は verifying）",
      () => {
        stores.restore.set("verifying");
        stores.reload.set("reloading");
      },
    ],
  ])(
    "#391 変異 T4 AC-7: 送った後の見張りを付ける時点で既に%sなら、見張りを付ける呼び出しの中で（同期で）取りやめを1回呼ぶ。返り値は呼べる解除",
    (_label, arrange) => {
      const { watchResend } = install();
      arrange();
      const withdraw = vi.fn();
      const unwatch = watchResend({ method: "get", url: PATH }, withdraw);
      expect(withdraw).toHaveBeenCalledTimes(1);
      expect(() => unwatch()).not.toThrow();
    },
  );
});

describe("#391 変異 T5 AC-7・AC-8：返された見張りの解除を呼んだら、その見張りを呼ばない", () => {
  it.each([
    ["覆いの間（verifying）", "verifying"],
    ["覆いが外れた後（idle）", "idle"],
  ] as const)(
    "#391 変異 T5 AC-7・AC-8: %sに付けた見張りは、返された解除を呼んだ後は、読み込み直しの開始で呼ばれない（解除していない見張りは1回呼ばれる）",
    (_label, state) => {
      const { watchResend } = install();
      stores.restore.set(state);
      const removed = vi.fn();
      const kept = vi.fn();
      const unwatchRemoved = watchResend({ method: "get", url: PATH }, removed);
      watchResend({ method: "get", url: PATH }, kept);
      expect(removed).not.toHaveBeenCalled();
      expect(kept).not.toHaveBeenCalled();
      unwatchRemoved();
      stores.reload.set("waiting");
      expect(removed).not.toHaveBeenCalled();
      expect(kept).toHaveBeenCalledTimes(1);
    },
  );
});
