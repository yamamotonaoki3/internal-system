import { useMutation, useQueryClient } from "@tanstack/react-query";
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
};

function useFolderMutation<T, R>(
  { userId, onDenied }: Access,
  mutationFn: (input: T) => Promise<R>,
) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: channelFolderKeys.write(userId),
    mutationFn,
    onError: async (error) => {
      // 確かめの失敗で、元の拒否と後の取り直しを失わせない
      if (isApiError(error) && error.code === "FORBIDDEN")
        await onDenied().catch(reportError);
    },
    onSettled: () =>
      client.invalidateQueries({ queryKey: channelFolderKeys.all }),
  });
}
export function useManageChannelFolders(scope: string, access: Access) {
  const create = useFolderMutation(access, (input: { name: string }) =>
    createChannelFolder(scope, input),
  );
  const rename = useFolderMutation(
    access,
    (input: { folderId: string; name: string; version: number }) =>
      renameChannelFolder(input.folderId, {
        name: input.name,
        version: input.version,
      }),
  );
  const remove = useFolderMutation(access, deleteChannelFolder);
  const put = useFolderMutation(
    access,
    (input: { folderId: string; channelId: string }) =>
      putFolderChannel(input.folderId, input.channelId),
  );
  const removeChannel = useFolderMutation(
    access,
    (input: { folderId: string; channelId: string }) =>
      removeFolderChannel(input.folderId, input.channelId),
  );
  const move = useFolderMutation(
    access,
    (input: { folderId: string; direction: MoveDirection; version: number }) =>
      moveChannelFolder(input.folderId, {
        direction: input.direction,
        version: input.version,
      }),
  );
  return { create, rename, remove, put, removeChannel, move };
}
