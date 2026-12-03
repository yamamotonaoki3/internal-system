import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { fetchPages } from "../../../utils/fetch-pages";
import { fetchPersonalItems } from "../api/personal-space-api";
import { personalSpaceKeys } from "../api/query-keys";

export function usePersonalItems(userId: string, folder: string) {
  const client = useQueryClient();
  const [pageCount, setPageCount] = useState(1);
  useEffect(
    () => () => {
      const filter = {
        queryKey: personalSpaceKeys.folderItems(userId, folder),
      };
      void client.cancelQueries(filter);
      client.removeQueries(filter);
    },
    [client, userId, folder],
  );

  const query = useQuery({
    queryKey: personalSpaceKeys.items(userId, folder, pageCount),
    queryFn: ({ signal }) =>
      fetchPages(
        (cursor) => fetchPersonalItems(folder, cursor, signal),
        pageCount,
        signal,
      ),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return { query, showMore: () => setPageCount((count) => count + 1) };
}
