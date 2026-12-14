// S-32 の管理できる範囲を見張り、範囲を失ったときの片付けを持つ（C-240 の 5、C-220。#506）。
// 403 の後の確かめでも、セッション・プロフィールの更新で分かった場合でも、同じ片付けを通す。
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { authKeys, type SessionInfo } from "../../auth";
import {
  discardMutations,
  linkAbort,
  useManagementAccess,
} from "../../management-access";
import { profileKeys, readMyProfile } from "../../profile";
import { channelFolderKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

export function useManageRange(userId: string) {
  const queryClient = useQueryClient();
  const { recheck, signal } = useManagementAccess();
  const [rangeLost, setRangeLost] = useState(false);
  const running = useRef(new Map<string, Promise<void>>());
  // いま開いている範囲と、その範囲で始めた処理を止める合図
  const activeScope = useRef<string>(undefined);
  const range = useRef(new AbortController());

  const openScope = useCallback((scope: string) => {
    activeScope.current = scope;
  }, []);
  const rangeSignal = useCallback(() => range.current.signal, []);
  const clearNotice = useCallback(() => setRangeLost(false), []);

  /** 管理できるのが allowed だけ（null はどこも不可）と分かったら、それ以外の範囲を捨てる */
  const loseRanges = useCallback(
    (allowed: string | null) => {
      const stale = {
        queryKey: channelFolderKeys.all,
        predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
          queryKey[1] === userId &&
          queryKey[3] === "manage" &&
          queryKey[2] !== allowed,
      };
      const lostActive =
        activeScope.current !== undefined && activeScope.current !== allowed;
      if (
        !lostActive &&
        queryClient.getQueryCache().findAll(stale).length === 0
      )
        return;
      discardMutations(queryClient, {
        mutationKey: channelFolderKeys.write(userId),
        exact: true,
      });
      if (lostActive) {
        range.current.abort();
        range.current = new AbortController();
        activeScope.current = undefined;
        setRangeLost(true);
      }
      void queryClient.cancelQueries(stale);
      queryClient.removeQueries(stale);
    },
    [queryClient, userId],
  );

  /** 管理の一覧・書き込みの 403 の後に、資格と範囲を確かめる（同じ範囲の確かめは重ねない） */
  const deny = useCallback(
    (scope: string) => {
      async function check() {
        // 画面全体の資格を失っていれば、守りが片付ける
        if ((await recheck()).kind !== "kept") return;
        const session = queryClient.getQueryData<SessionInfo>(authKeys.session);
        // 全体管理者は、すべての範囲を管理できる
        if (session?.permissions?.includes("perm.workspace.create")) return;
        const controller = linkAbort(signal);
        try {
          const profile = await readMyProfile(controller.signal);
          if (
            controller.signal.aborted ||
            profile.id !== userId ||
            profile.department?.id === scope
          )
            return;
          await queryClient.cancelQueries({
            queryKey: profileKeys.me,
            exact: true,
          });
          if (controller.signal.aborted) return;
          queryClient.setQueryData(profileKeys.me, profile);
          loseRanges(profile.department?.id ?? null);
        } catch (error) {
          // 確かめられなければ、今の表示と文のままにする。形の合わない応答などは記録する
          if (!controller.signal.aborted && !isApiError(error))
            reportError(error);
        } finally {
          controller.abort();
        }
      }
      let current = running.current.get(scope);
      if (current === undefined) {
        current = check().finally(() => running.current.delete(scope));
        running.current.set(scope, current);
      }
      return current;
    },
    [loseRanges, queryClient, recheck, signal, userId],
  );

  return { rangeLost, clearNotice, deny, loseRanges, openScope, rangeSignal };
}
