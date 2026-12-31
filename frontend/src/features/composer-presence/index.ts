// 書き込み中の人数・報告（#501）の公開部分。ほかの機能は、ここだけを通して使う。
// この機能はチャンネル・投稿・スレッドの機能に依存しない（依存の向きは、それらの機能 → ここ）。
export { composerPresenceKeys, fetchComposerCount } from "./api/presence-api";
