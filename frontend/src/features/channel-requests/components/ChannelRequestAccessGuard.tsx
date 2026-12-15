// S-11（チャンネル作成の申請の承認）の資格喪失の守り（C-240 の 5。#506）。
import type { ReactNode } from "react";
import { useSession } from "../../auth";
import {
  ManagementAccessGuard,
  type AccessForget,
} from "../../management-access";
import { channelRequestKeys } from "../api/query-keys";

// 審査一覧と、この画面から送った決裁（理由）だけを捨てる。本人の申請の一覧は残す
const forget: AccessForget = (userId) => ({
  queries: [{ queryKey: channelRequestKeys.reviews }],
  mutations: { mutationKey: channelRequestKeys.write(userId) },
});

export function ChannelRequestAccessGuard({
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
      permission="perm.channel.request.approve.owner"
      kind="channelRequestReview"
      forget={forget}
      fallback={fallback}
    >
      {children}
    </ManagementAccessGuard>
  );
}
