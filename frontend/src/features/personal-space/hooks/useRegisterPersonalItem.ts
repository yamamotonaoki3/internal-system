import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  throwIfWriteStopped,
  useWriteStopSignal,
} from "../../../lib/write-stop";
import { registerPersonalItem } from "../api/personal-space-api";
import { personalSpaceKeys } from "../api/query-keys";

export function useRegisterPersonalItem() {
  const client = useQueryClient();
  // アーカイブ中のチャンネルは登録の操作を出さない。通信の復帰を待っていた登録も送らない
  const writeStop = useWriteStopSignal();
  return useMutation({
    mutationFn: async (input: Parameters<typeof registerPersonalItem>[0]) => {
      throwIfWriteStopped(writeStop);
      return registerPersonalItem(input);
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: personalSpaceKeys.all }),
  });
}
