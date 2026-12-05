import { useMutation, useQueryClient } from "@tanstack/react-query";
import { unreadKeys } from "../api/query-keys";
import { markAllRoomsRead } from "../api/unread-api";

export function useMarkAllRoomsRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: markAllRoomsRead,
    onSuccess: () => client.invalidateQueries({ queryKey: unreadKeys.all }),
  });
}
