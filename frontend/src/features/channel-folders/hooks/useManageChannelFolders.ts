import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sendWhenOnline, WAIT_IN_MUTATION_FN } from "../../management-access";
import {
  createChannelFolder,
  deleteChannelFolder,
  moveChannelFolder,
  putFolderChannel,
  removeFolderChannel,
  renameChannelFolder,
  type MoveDirection,
} from "../api/channel-folder-api";
import { channelFolderKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

type Access = {
  userId: string;
  /** 403 の書き込みの拒否の後に、資格と範囲を確かめる */
  onDenied: () => Promise<void>;
  /** 操作を始めた時点の、画面全体と範囲の喪失の合図 */
  stops: () => AbortSignal[];
};

function useFolderMutation<T, R>(
  { userId, onDenied, stops }: Access,
  scope: string,
  send: (input: T) => Promise<R>,
) {
  const client = useQueryClient();
  const mutation = useMutation({
    mutationKey: channelFolderKeys.writeIn(userId, scope),
    // 通信の復帰待ちは、喪失の合図で取り消せるように mutationFn の中で待つ
    networkMode: WAIT_IN_MUTATION_FN,
    mutationFn: ({ input, stop }: { input: T; stop: AbortSignal[] }) =>
      sendWhenOnline(client, stop, () =>
        stop.some((signal) => signal.aborted)
          ? Promise.reject(new DOMException("中止しました", "AbortError"))
          : send(input),
      ),
    onError: async (error) => {
      // 確かめの失敗で、元の拒否と後の取り直しを失わせない
      if (isApiError(error) && error.code === "FORBIDDEN")
        await onDenied().catch(reportError);
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: channelFolderKeys.all }),
  });
  return {
    isPending: mutation.isPending,
    mutateAsync: (input: T) => mutation.mutateAsync({ input, stop: stops() }),
  };
}
export function useManageChannelFolders(scope: string, access: Access) {
  const create = useFolderMutation(access, scope, (input: { name: string }) =>
    createChannelFolder(scope, input),
  );
  const rename = useFolderMutation(
    access,
    scope,
    (input: { folderId: string; name: string; version: number }) =>
      renameChannelFolder(input.folderId, {
        name: input.name,
        version: input.version,
      }),
  );
  const remove = useFolderMutation(access, scope, deleteChannelFolder);
  const put = useFolderMutation(
    access,
    scope,
    (input: { folderId: string; channelId: string }) =>
      putFolderChannel(input.folderId, input.channelId),
  );
  const removeChannel = useFolderMutation(
    access,
    scope,
    (input: { folderId: string; channelId: string }) =>
      removeFolderChannel(input.folderId, input.channelId),
  );
  const move = useFolderMutation(
    access,
    scope,
    (input: { folderId: string; direction: MoveDirection; version: number }) =>
      moveChannelFolder(input.folderId, {
        direction: input.direction,
        version: input.version,
      }),
  );
  return { create, rename, remove, put, removeChannel, move };
}
