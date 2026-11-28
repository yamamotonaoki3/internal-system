// 復元の覆いの間（#391・C-212）だけ、通常の読み取りの失敗（通信の失敗・時間切れ・5xx。どれを渡すかは api-client が決める）を、画面に伝えずに待たせる方針。
// 覆いの間に通常の取得が失敗を画面に伝えると、隠れている中身がエラーの表示に入れ替わり、保存していない入力を失うため。
// 待たせたものは、必ず本当の結果で決着させる：覆いが外れたら（守りが idle）新しく1回送り、その結果を返す。
// 引き渡し（handedOff）・読み込み直しの開始（waiting・reloading）・方針の解除では、元の失敗で返す（読み込み直しが、この待ちで上限まで待たないため）。
// 信号が中断されたら、送らずに取り消しで返す。状態の取得・購読は、このファイルだけが持つ。
import {
  setReadFailurePolicy,
  type ReadFailureDecision,
  type ReadFailureRequest,
} from "../../services/api-client";
import {
  getPageRestoreState,
  subscribePageRestoreState,
} from "./page-restore-guard";
import {
  getAccessLossReloadState,
  subscribeAccessLossReloadState,
} from "./reload-after-access-loss";

export type PageRestoreReadPolicyOptions = {
  /** 真なら、その失敗を待たせない（答えを待つと、確かめが止まる要求。失敗を受け取った時点で呼ぶ） */
  isImmediateRequest: (request: { method: string; url: string }) => boolean;
};

type Phase = "hold" | "retry" | "rejectOriginal";

/** 読み込み直しが idle でないことを、復元の状態より優先する（守りの完了を待たない） */
function currentPhase(): Phase {
  if (getAccessLossReloadState() !== "idle") return "rejectOriginal";
  const state = getPageRestoreState();
  if (state === "idle") return "retry";
  if (state === "handedOff") return "rejectOriginal";
  return "hold";
}

let stopInstalled: (() => void) | null = null;

/**
 * 方針を登録する（main.tsx が、守りの後・描画の前に1回呼ぶ）。登録し直すと、前の登録を解除する。
 * 返り値は解除の関数（繰り返し呼べる）：待っている要求を元の失敗で返し、購読を外す。全体の後始末では、守りより先に解除する
 */
export function installPageRestoreReadPolicy(
  options: PageRestoreReadPolicyOptions,
): () => void {
  stopInstalled?.();
  const waiting = new Set<(decision: ReadFailureDecision) => void>();
  let retryCheckQueued = false;

  const withdrawers = new Set<() => void>();

  const settleAll = (decision: ReadFailureDecision) => {
    for (const settle of [...waiting]) settle(decision);
  };

  // 知らせの直後に、もう一度確かめる：idle の直後に、再び覆われたら待ち続け、読み込み直しが始まったら元の失敗で返す
  // （送り直すと決めた後の変化は、送る直前の beforeResend が確かめる）
  const checkRetry = () => {
    retryCheckQueued = false;
    const phase = currentPhase();
    if (phase !== "hold") settleAll(phase);
  };

  const onStateChange = () => {
    const phase = currentPhase();
    if (phase === "rejectOriginal") {
      settleAll(phase);
      for (const withdraw of [...withdrawers]) withdraw();
    } else if (phase === "retry" && !retryCheckQueued) {
      retryCheckQueued = true;
      void Promise.resolve().then(checkRetry);
    }
  };

  const hold = (signal: AbortSignal | undefined) =>
    new Promise<ReadFailureDecision>((resolve) => {
      const onAbort = () => settle("cancel");
      const settle = (decision: ReadFailureDecision) => {
        waiting.delete(settle);
        signal?.removeEventListener("abort", onAbort);
        resolve(decision);
      };
      waiting.add(settle);
      signal?.addEventListener("abort", onAbort);
    });

  const policy = ({ method, url, signal }: ReadFailureRequest) => {
    if (currentPhase() !== "hold" || signal?.aborted === true) return undefined;
    if (options.isImmediateRequest({ method, url })) return undefined;
    return hold(signal);
  };

  // 送り直しを決めた後、実際に送る直前の確かめ：まだ外れていれば送る。再び覆われていれば待ち、引き渡し・読み込み直しなら元の失敗
  const beforeResend = ({ signal }: ReadFailureRequest) => {
    const phase = currentPhase();
    if (phase === "retry") return undefined;
    if (phase === "rejectOriginal") return Promise.resolve(phase);
    return hold(signal);
  };

  // 送った後・応答の前の送り直し：引き渡し・読み込み直しになったら取りやめさせる（再び覆われただけなら、本当の結果を待つ）
  const watchResend = (_request: ReadFailureRequest, withdraw: () => void) => {
    if (currentPhase() === "rejectOriginal") {
      withdraw();
      return () => undefined;
    }
    withdrawers.add(withdraw);
    return () => {
      withdrawers.delete(withdraw);
    };
  };

  const unsubscribeRestore = subscribePageRestoreState(onStateChange);
  const unsubscribeReload = subscribeAccessLossReloadState(onStateChange);
  const unregister = setReadFailurePolicy(policy, {
    beforeResend,
    watchResend,
  });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (stopInstalled === stop) stopInstalled = null;
    unregister();
    unsubscribeRestore();
    unsubscribeReload();
    settleAll("rejectOriginal");
  };
  stopInstalled = stop;
  return stop;
}
