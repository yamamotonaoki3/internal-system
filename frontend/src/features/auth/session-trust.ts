import type { QueryCacheNotifyEvent, QueryClient } from "@tanstack/react-query";
import type { SessionInfo } from "./api/auth-api";
import { authKeys } from "./api/query-keys";
import { isSessionKey } from "./user-switch-guard";

export function isTransientSessionFailure(error: unknown): boolean {
  if (
    typeof error !== "object" ||
    error === null ||
    !("status" in error) ||
    typeof error.status !== "number" ||
    !("code" in error) ||
    typeof error.code !== "string"
  )
    return false;
  return (
    (error.status === 0 && error.code === "NETWORK_ERROR") ||
    (error.status >= 500 && error.status <= 599)
  );
}

export type SessionGate =
  | { kind: "checking" }
  | { kind: "unauthenticated" }
  | { kind: "unconfirmed" }
  | { kind: "ready"; session: SessionInfo };

export function sessionGateOf(view: {
  isError: boolean;
  error: unknown;
  data: SessionInfo | undefined;
  trusted: boolean;
}): SessionGate {
  const { isError, error, data, trusted } = view;
  if (!isError)
    return data === undefined
      ? { kind: "checking" }
      : { kind: "ready", session: data };
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "UNAUTHENTICATED"
  )
    return { kind: "unauthenticated" };
  if (data !== undefined && trusted && isTransientSessionFailure(error))
    return { kind: "ready", session: data };
  return { kind: "unconfirmed" };
}

type Trust = "untracked" | "trusted" | "blocked";
type Confirmation = "none" | "active" | "draining";
type Registration = { queryClient: QueryClient; dispose: () => void };

let trust: Trust = "untracked";
let confirmation: Confirmation = "none";
let confirmationToken: object | undefined;
let registration: Registration | undefined;
const listeners = new Set<() => void>();

function setTrust(next: Trust): void {
  if (trust === next) return;
  trust = next;
  listeners.forEach((listener) => listener());
}

function clearConfirmation(): void {
  confirmation = "none";
  confirmationToken = undefined;
}

function observeSession(
  queryClient: QueryClient,
  event: QueryCacheNotifyEvent,
): void {
  if (!isSessionKey(event.query.queryKey)) return;
  if (event.type === "removed") {
    if (confirmation === "draining") clearConfirmation();
    setTrust("trusted");
    return;
  }
  if (
    event.type !== "updated" ||
    event.query !==
      queryClient.getQueryCache().find({
        queryKey: authKeys.session,
        exact: true,
      })
  )
    return;
  const { state } = event.query;
  if (event.action.type === "success") setTrust("trusted");
  else if (event.action.type === "error" && confirmation !== "none")
    setTrust("blocked");
  else if (state.status === "error" && !isTransientSessionFailure(state.error))
    setTrust("blocked");
  // active の idle は、確かめの取得を始める前の取り消しでも届くため、追跡を外さない。
  if (confirmation === "draining" && state.fetchStatus === "idle")
    clearConfirmation();
}

export function installSessionTrust(queryClient: QueryClient): () => void {
  registration?.dispose();
  clearConfirmation();
  const cache = queryClient.getQueryCache();
  const state = cache.find({ queryKey: authKeys.session, exact: true })?.state;
  // 登録より前に始まった取得の由来は分からないため、決着まで確かめ由来として追う。
  if (state !== undefined && state.fetchStatus !== "idle")
    confirmation = "draining";
  const unsubscribe = cache.subscribe((event) =>
    observeSession(queryClient, event),
  );
  const registered: Registration = {
    queryClient,
    dispose: () => {
      if (registration !== registered) return;
      unsubscribe();
      registration = undefined;
      clearConfirmation();
      setTrust("untracked");
    },
  };
  registration = registered;
  setTrust(state?.status === "error" ? "blocked" : "trusted");
  return registered.dispose;
}

export function isSessionTrusted(): boolean {
  return trust === "trusted";
}

export function subscribeSessionTrust(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function beginSessionConfirmation(): () => void {
  if (registration === undefined) return () => undefined;
  const { queryClient } = registration;
  const token = {};
  confirmationToken = token;
  confirmation = "active";
  let ended = false;
  return () => {
    if (ended || confirmationToken !== token) return;
    ended = true;
    const query = queryClient.getQueryCache().find({
      queryKey: authKeys.session,
      exact: true,
    });
    if (query === undefined || query.state.fetchStatus === "idle")
      clearConfirmation();
    else confirmation = "draining";
  };
}
