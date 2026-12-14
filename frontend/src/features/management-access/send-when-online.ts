// 書き込みの通信の復帰待ちを、取り消せる処理にする（#506）。
// TanStack Query の復帰待ちは外から終わらせられず、MutationCache から除いても決着せず、変数を持つ待ちが残るため、
// `networkMode: "always"` の mutationFn の中で、この関数を使って待つ。
import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { captureSession, isSameSession } from "../auth";

const cancelled = () => new DOMException("中止しました", "AbortError");

function waitForOnline(stops: readonly AbortSignal[]) {
  return new Promise<void>((resolve, reject) => {
    if (stops.some((stop) => stop.aborted)) {
      reject(cancelled());
      return;
    }
    const finish = () => {
      unsubscribe();
      for (const stop of stops) stop.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      finish();
      reject(cancelled());
    };
    const unsubscribe = onlineManager.subscribe((online) => {
      if (!online) return;
      finish();
      resolve();
    });
    for (const stop of stops) stop.addEventListener("abort", cancel);
  });
}

/**
 * オンラインならそのまま送る。オフラインなら復帰を待ち、待つ間に合図が止まれば取り消しで決着する。
 * 待つ間にセッションが替わった（ログアウトを含む）ら送らない
 */
export function sendWhenOnline<T>(
  queryClient: QueryClient,
  stops: readonly (AbortSignal | undefined)[],
  send: () => Promise<T>,
): Promise<T> {
  if (onlineManager.isOnline()) return send();
  const session = captureSession(queryClient);
  return waitForOnline(stops.filter((stop) => stop !== undefined)).then(() => {
    if (!isSameSession(queryClient, session)) throw cancelled();
    return send();
  });
}
