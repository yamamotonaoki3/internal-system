// 親の合図が止まると一緒に止まる AbortController を作る。
// AbortSignal.any は jsdom で使えるか確かめていないため、使わない（#506）。
export function linkAbort(parent?: AbortSignal): AbortController {
  const child = new AbortController();
  if (parent === undefined) return child;
  if (parent.aborted) child.abort();
  else {
    const stop = () => child.abort();
    parent.addEventListener("abort", stop, { once: true });
    // 子が先に止まったら、親に登録した処理を外す
    child.signal.addEventListener(
      "abort",
      () => parent.removeEventListener("abort", stop),
      { once: true },
    );
  }
  return child;
}
