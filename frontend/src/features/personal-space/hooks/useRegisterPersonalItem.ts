import { useMutation, useQueryClient } from "@tanstack/react-query";
import { registerPersonalItem } from "../api/personal-space-api";
import { personalSpaceKeys } from "../api/query-keys";

export function useRegisterPersonalItem() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: registerPersonalItem,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: personalSpaceKeys.all }),
  });
}
