import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useReauth } from "../../auth";
import { deleteMyAvatar } from "../api/profile-api";
import { profileKeys } from "../api/query-keys";

export function useDeleteMyAvatar() {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  return useMutation({
    mutationFn: () => withReauth("アバター画像の削除", deleteMyAvatar),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: profileKeys.all }),
  });
}
