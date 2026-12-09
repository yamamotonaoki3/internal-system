import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { fetchPendingEmergencyDeletion } from "../api/emergency-deletion-api";
import type {
  ChangeRequestDetailStore,
  DetailOpen,
} from "./change-request-detail-store";

export function useEmergencyDeletionRequestDetail(
  store: ChangeRequestDetailStore,
  open: DetailOpen,
) {
  useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const visible = store.isVisible(open.id);
  const query = useQuery({
    queryKey: open.key,
    queryFn: async ({ signal }) =>
      (await fetchPendingEmergencyDeletion(open.messageId, signal)) ?? null,
    enabled: visible,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return { query, visible };
}
