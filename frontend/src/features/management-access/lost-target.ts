// 審査の画面で送った決裁が断られたときの伝達と、操作ごとの中止の合図（#506）。
// 決裁を送った後に画面を離れ、開き直すことがあるため、送った画面ではなく、いま開いている画面に伝える。
// 画面の寿命で中止するのは、まだ送っていない操作だけ。送った決裁の 404・403 は、離れた後でも伝える。
// 伝えるのは、送ったときと同じセッションの応答だけ（呼び出し側で確かめる）。
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef } from "react";
import { linkAbort } from "./link-abort";

/** 404 は申請 1 件を失った。403 は、今の守りで画面全体の資格を確かめる */
export type DecisionDenial =
  { code: "NOT_FOUND"; targetId: string } | { code: "FORBIDDEN" };

type Listener = (topic: string, denial: DecisionDenial) => void;

const listeners = new WeakMap<QueryClient, Set<Listener>>();

function listenersOf(client: QueryClient) {
  const found = listeners.get(client) ?? new Set<Listener>();
  listeners.set(client, found);
  return found;
}

/** topic は利用者と画面の種類を分けるキー（書き込みの mutationKey） */
export function announceDenial(
  client: QueryClient,
  topic: QueryKey,
  denial: DecisionDenial,
) {
  for (const listener of listenersOf(client))
    listener(JSON.stringify(topic), denial);
}

export function useDenialListener(
  topic: QueryKey | undefined,
  onDenied: (denial: DecisionDenial) => void,
) {
  const client = useQueryClient();
  const key = JSON.stringify(topic);
  const latest = useRef(onDenied);
  useLayoutEffect(() => {
    latest.current = onDenied;
  });
  useEffect(() => {
    const listener: Listener = (announced, denial) => {
      if (announced === key) latest.current(denial);
    };
    const registered = listenersOf(client);
    registered.add(listener);
    return () => void registered.delete(listener);
  }, [client, key]);
}

/** 画面の操作 1 回分の合図。守りの合図か、画面の終了か、対象の喪失で止まる */
export function useOperationStop(parent: AbortSignal | undefined) {
  const current = useRef<{ targetId: string; stop: AbortController } | null>(
    null,
  );
  useEffect(() => () => current.current?.stop.abort(), []);
  return {
    start(targetId: string) {
      current.current = { targetId, stop: linkAbort(parent) };
      return current.current.stop.signal;
    },
    /** 直近の操作が同じ対象なら中止して true を返す */
    stopTarget(targetId: string) {
      if (current.current?.targetId !== targetId) return false;
      current.current.stop.abort();
      return true;
    },
  };
}
