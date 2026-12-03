import { useSyncExternalStore } from "react";

const DESKTOP_QUERY = "(min-width: 768px)";

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function isDesktop(): boolean {
  return window.matchMedia(DESKTOP_QUERY).matches;
}

export function useFolderDesktop(): boolean {
  return useSyncExternalStore(subscribe, isDesktop);
}
