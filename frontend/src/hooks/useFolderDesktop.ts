import { useSyncExternalStore } from "react";

const DESKTOP_QUERY = "(min-width: 768px)";

function subscribe(onChange: () => void): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isDesktop(): boolean {
  return window.matchMedia?.(DESKTOP_QUERY).matches ?? true;
}

export function useFolderDesktop(): boolean {
  return useSyncExternalStore(subscribe, isDesktop);
}
