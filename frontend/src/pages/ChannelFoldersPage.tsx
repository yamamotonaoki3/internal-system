import { ChannelFolderManager } from "../features/channel-folders";

export function ChannelFoldersPage() {
  return (
    <section className="mx-auto min-w-0 max-w-5xl rounded-lg bg-surface p-4 wrap-anywhere md:p-6">
      <h1 className="mb-4 text-2xl font-bold">共通フォルダ</h1>
      <ChannelFolderManager />
    </section>
  );
}
