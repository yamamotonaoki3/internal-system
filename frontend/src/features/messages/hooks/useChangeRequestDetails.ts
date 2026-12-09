import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { fetchChangeRequests } from "../api/change-request-api";
import type {
  ChangeRequestDetailStore,
  DetailOpen,
} from "./change-request-detail-store";

export function useChangeRequestDetails(
  store: ChangeRequestDetailStore,
  open: DetailOpen,
) {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const visible = store.isVisible(open.id);
  const query = useQuery({
    queryKey: open.key,
    queryFn: ({ signal }) => fetchChangeRequests(open.messageId, { signal }),
    enabled: visible,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return { visible, query };
}
