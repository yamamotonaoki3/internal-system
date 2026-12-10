import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useLayoutEffect } from "react";
import { readPostError } from "../../../services/api-client";
import { fetchEmergencyDeletionPage } from "../api/emergency-deletion-api";
import type { EmergencyDeletionPageKey } from "../api/query-keys";

export function discardEmergencyDeletionPage(
  client: QueryClient,
  queryKey: EmergencyDeletionPageKey,
) {
  const filter = { queryKey, exact: true };
  void client.cancelQueries(filter);
  client.removeQueries(filter);
}

export function useEmergencyDeletionPage(
  key: EmergencyDeletionPageKey,
  cursor: string | null,
  onError: (failure: "forbidden" | "error") => void,
) {
  const client = useQueryClient();
  const [, , scope, status] = key;
  useLayoutEffect(() => {
    const cache = client.getQueryCache();
    const stop = cache.subscribe((event) => {
      if (
        event.type !== "updated" ||
        event.action.type !== "error" ||
        event.query !== cache.find({ queryKey: key, exact: true })
      )
        return;
      discardEmergencyDeletionPage(client, key);
      const failure = readPostError(event.action.error);
      onError(
        failure?.status === 403 && failure.code === "FORBIDDEN"
          ? "forbidden"
          : "error",
      );
    });
    return stop;
  }, [client, key, onError]);
  useLayoutEffect(
    () => () => discardEmergencyDeletionPage(client, key),
    [client, key],
  );

  return useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      fetchEmergencyDeletionPage(scope, status, cursor, signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
