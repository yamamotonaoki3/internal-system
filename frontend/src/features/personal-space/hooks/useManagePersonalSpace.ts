import { useMutation, useQueryClient } from "@tanstack/react-query";
import { managePersonalSpace } from "../api/personal-space-api";
import { personalSpaceKeys } from "../api/query-keys";

export function useManagePersonalSpace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: managePersonalSpace,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: personalSpaceKeys.all }),
  });
}
