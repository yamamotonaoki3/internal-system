// S-32 の専用の確かめの結果を、必要な間だけキャッシュに持つ（C-240 の 5。#506）。
// 入れるのは所属と通常の取得の世代だけで、氏名・メールは入れない。
import type { QueryClient, QueryState } from "@tanstack/react-query";
import { authKeys, type SessionInfo } from "../../auth";
import { profileKeys, type readMyProfile } from "../../profile";
import { channelFolderKeys } from "../api/query-keys";

export type CheckedRange = {
  department: Awaited<ReturnType<typeof readMyProfile>>["department"];
  count: number;
  updatedAt: number;
};

/** 確かめた後に、通常の取得が確定していないか */
export function isStillCurrent(
  checked: CheckedRange,
  profile: QueryState | undefined,
): boolean {
  return (
    checked.count === profile?.dataUpdateCount &&
    checked.updatedAt === profile.dataUpdatedAt
  );
}

/**
 * 確かめた所属を持つ。通常の取得が新しく確定するか、この画面の資格を失ったら捨てる。
 * 画面を離れた後も捨てるため、画面の寿命ではなくキャッシュの通知で見る
 */
export function keepCheckedRange(
  queryClient: QueryClient,
  userId: string,
  department: CheckedRange["department"],
): void {
  const state = queryClient.getQueryState(profileKeys.me);
  if (state === undefined) return;
  const key = channelFolderKeys.checkedRange(userId);
  const mark = {
    department,
    count: state.dataUpdateCount,
    updatedAt: state.dataUpdatedAt,
  };
  const saved = queryClient.setQueryData<CheckedRange>(key, mark);
  const unsubscribe = queryClient.getQueryCache().subscribe(() => {
    // 別の結果に置き換わったか、消されたら、この結果の見張りは終わる
    if (queryClient.getQueryData(key) !== saved) {
      unsubscribe();
      return;
    }
    const session = queryClient.getQueryData<SessionInfo>(authKeys.session);
    const denied =
      session?.user.id === userId &&
      session.permissions?.includes("perm.channel.folder.manage") !== true;
    if (
      !denied &&
      isStillCurrent(mark, queryClient.getQueryState(profileKeys.me))
    )
      return;
    unsubscribe();
    queryClient.setQueryData(key, null);
  });
}
