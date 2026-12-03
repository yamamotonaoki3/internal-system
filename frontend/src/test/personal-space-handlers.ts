import { http, HttpResponse } from "msw";
import { server } from "./server";

export const PERSONAL_TITLE = "自分専用の整理スペース";
export const PERSONAL_ITEMS = "/api/me/personal-items";
export const PERSONAL_FOLDERS = "/api/me/personal-folders";
export function personalId(n: number) {
  return `01JTEST420${String(n).padStart(16, "0")}`;
}

export function channelPersonalItem(
  name = "[UNIT_TEST] 個人のチャンネル",
  folderId: string | null = null,
) {
  return {
    itemId: personalId(1),
    targetId: personalId(2),
    targetType: "channel",
    folderId,
    registeredAt: "2026-12-03T00:00:00.000Z",
    sourceStatus: "available",
    display: { name, visibility: "public" },
    destination: { channelId: personalId(2) },
  };
}

export function mockPersonalLists(
  options: {
    folders?: (url: URL) => Response | Promise<Response>;
    items?: (url: URL, signal: AbortSignal) => Response | Promise<Response>;
  } = {},
) {
  server.use(
    http.get(
      PERSONAL_FOLDERS,
      ({ request }) => options.folders?.(new URL(request.url)) ?? folderList(),
    ),
    http.get(
      PERSONAL_ITEMS,
      ({ request }) =>
        options.items?.(new URL(request.url), request.signal) ?? itemList(),
    ),
  );
}

export function folderList(
  items: { id: string; name: string; itemCount: number }[] = [],
  unfiledItemCount: number | null = 0,
  nextCursor: string | null = null,
) {
  return HttpResponse.json({ items, nextCursor, unfiledItemCount });
}

export function itemList(
  items: unknown[] = [],
  nextCursor: string | null = null,
) {
  return HttpResponse.json({ items, nextCursor });
}

export function deferredPersonalResponse() {
  let release!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
