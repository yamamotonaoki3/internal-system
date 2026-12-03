import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { fetchPersonalFolders } from "../api/personal-space-api";
import { personalSpaceKeys } from "../api/query-keys";

export function usePersonalFolders(userId: string) {
  const [shownPages, setShownPages] = useState(1);
  const query = useInfiniteQuery({
    queryKey: personalSpaceKeys.folders(userId),
    queryFn: ({ pageParam, signal }) =>
      fetchPersonalFolders(pageParam || undefined, signal),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const pages = query.data?.pages ?? [];
  const hasCachedPage = pages.length > shownPages;
  async function showMore() {
    if (!hasCachedPage) {
      const result = await query.fetchNextPage();
      if (result.isError) return;
    }
    setShownPages((count) => count + 1);
  }
  return {
    query,
    items: pages.slice(0, shownPages).flatMap((page) => page.items),
    unfiledItemCount: pages[0]?.unfiledItemCount ?? 0,
    hasMore: hasCachedPage || query.hasNextPage,
    showMore,
  };
}
