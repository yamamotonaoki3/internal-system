import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useReauth } from "../auth";
import { profileKeys } from "../profile";
import { updateAccountInfo, type AccountInfoRequest } from "./account-api";
import { sendWithReauth } from "./lifecycle-errors";
import { accountKeys } from "./query-keys";

export const ACCOUNT_INFO_TITLE = "社員情報の変更";

export function useUpdateAccountInfo() {
  const { withReauth } = useReauth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      changes,
    }: {
      id: string;
      changes: AccountInfoRequest;
    }) =>
      sendWithReauth(withReauth, ACCOUNT_INFO_TITLE, () =>
        updateAccountInfo(id, changes),
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: accountKeys.all }),
        queryClient.invalidateQueries({ queryKey: profileKeys.all }),
      ]);
    },
  });
}
