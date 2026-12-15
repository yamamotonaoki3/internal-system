// S-32（共通フォルダ）の資格喪失の守り（C-240 の 5。#506）。
import type { ReactNode } from "react";
import { useSession } from "../../auth";
import {
  ManagementAccessGuard,
  type AccessForget,
} from "../../management-access";
import { channelFolderKeys } from "../api/query-keys";

// 管理の一覧と書き込みだけを捨てる。左のメニューが使う通常の一覧は残す
const forget: AccessForget = (userId) => ({
  queries: [
    {
      queryKey: channelFolderKeys.all,
      predicate: ({ queryKey }) =>
        queryKey[1] === userId && queryKey[3] === "manage",
    },
    { queryKey: channelFolderKeys.checkedRange(userId), exact: true },
  ],
  // 範囲ごとの書き込みを、まとめて捨てる
  mutations: { mutationKey: channelFolderKeys.write(userId) },
});

export function ChannelFolderAccessGuard({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  // 守りは利用者の ID をキャッシュから読むため、ここでセッションを取得する。
  // アプリではログイン済みの確認（RequireAuth）の内側にあるため、取得の失敗はそちらが扱う
  if (useSession().data === undefined) return <p role="status">確認中です</p>;
  return (
    <ManagementAccessGuard
      permission="perm.channel.folder.manage"
      kind="channelFolder"
      forget={forget}
      fallback={fallback}
    >
      {children}
    </ManagementAccessGuard>
  );
}
