import { useMutation, useQueryClient } from "@tanstack/react-query";
import { uploadMyAvatar } from "../api/profile-api";
import { profileKeys } from "../api/query-keys";

export function useUploadMyAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: uploadMyAvatar,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: profileKeys.all }),
  });
}
