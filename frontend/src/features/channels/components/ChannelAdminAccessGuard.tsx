// S-39（チャンネル管理）の資格喪失の守り（C-240 の 5。#506）。
import type { ReactNode } from "react";
import { useSession } from "../../auth";
import {
  ManagementAccessGuard,
  type AccessForget,
} from "../../management-access";
import { channelKeys } from "../api/query-keys";
import { isChannelManageMutationOf } from "../hooks/useAdminChannelCheck";

// 管理の一覧・確かめの取得と、この画面から送った書き込みだけを捨てる（S-05・S-38 の分は残す）
const forget: AccessForget = (userId) => ({
  queries: [
    { queryKey: channelKeys.adminLists(userId) },
    { queryKey: channelKeys.adminChecks(userId) },
  ],
  mutations: { predicate: isChannelManageMutationOf(userId) },
});

export function ChannelAdminAccessGuard({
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
      permission="perm.channel.edit"
      kind="channelManage"
      forget={forget}
      fallback={fallback}
    >
      {children}
    </ManagementAccessGuard>
  );
}
