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

function useFolderMutation<T, R>(mutationFn: (input: T) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () =>
      client.invalidateQueries({ queryKey: channelFolderKeys.all }),
  });
}
export function useManageChannelFolders(scope: string) {
  const create = useFolderMutation((input: { name: string }) =>
    createChannelFolder(scope, input),
  );
  const rename = useFolderMutation(
    (input: { folderId: string; name: string; version: number }) =>
      renameChannelFolder(input.folderId, {
        name: input.name,
        version: input.version,
      }),
  );
  const remove = useFolderMutation(deleteChannelFolder);
  const put = useFolderMutation(
    (input: { folderId: string; channelId: string }) =>
      putFolderChannel(input.folderId, input.channelId),
  );
  const removeChannel = useFolderMutation(
    (input: { folderId: string; channelId: string }) =>
      removeFolderChannel(input.folderId, input.channelId),
  );
  const move = useFolderMutation(
    (input: { folderId: string; direction: MoveDirection; version: number }) =>
      moveChannelFolder(input.folderId, {
        direction: input.direction,
        version: input.version,
      }),
  );
  return { create, rename, remove, put, removeChannel, move };
}
