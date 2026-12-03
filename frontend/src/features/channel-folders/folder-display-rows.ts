import type { ChannelFolderPage } from "./api/channel-folder-api";

export function folderDisplayRows(pages: readonly ChannelFolderPage[]) {
  return {
    folders: pages.flatMap((page) => page.items),
    // API はフォルダなしの行を最初のページにだけ含める。
    unfiled: pages[0].unfiledChannels,
  };
}
