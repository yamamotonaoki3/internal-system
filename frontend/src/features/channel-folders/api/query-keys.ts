import type { FolderView } from "./channel-folder-api";

export const channelFolderKeys = {
  all: ["channel-folders"] as const,
  list: (userId: string, scope: string, mode: FolderView) =>
    ["channel-folders", userId, scope, mode] as const,
};
