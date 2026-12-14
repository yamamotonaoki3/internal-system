// S-32 の管理できる範囲を見張り、範囲を失ったときの片付けを持つ（C-240 の 5、C-220。#506）。
// 403 の後の確かめでも、セッション・プロフィールの更新で分かった場合でも、同じ片付けを通す。
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { setQueryDataUnlessBlocked } from "../../../lib/query-write-guard";
import { authKeys, type SessionInfo } from "../../auth";
import {
  discardMutations,
  linkAbort,
  useManagementAccess,
} from "../../management-access";
import { profileKeys, readMyProfile } from "../../profile";
import { channelFolderKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

type MyProfile = Awaited<ReturnType<typeof readMyProfile>>;

/** 共有のプロフィールに書けなかった確かめの結果と、その時点の通常の取得の世代 */
type CheckedRange = { profile: MyProfile; count: number; updatedAt: number };

export function useManageRange(userId: string) {
  const queryClient = useQueryClient();
  const { recheck, signal } = useManagementAccess();
  const [rangeLost, setRangeLost] = useState(false);
  // 共有のプロフィールに書けなかった確かめの結果。画面は、後で通常の取得が成功するまでこれに従う。
  // 画面を開き直しても古い範囲に戻らないよう、利用者ごとのキャッシュに持つ（ログアウトで消える）
  const checkedKey = useMemo(
    () => ["channel-folder-range", userId] as const,
    [userId],
  );
  const { data: checked } = useQuery<CheckedRange | null>({
    queryKey: checkedKey,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  /** 画面が使う所属。確かめの後に通常の取得が成功していれば、そちらに従う */
  const currentProfile = useCallback(
    (profile: MyProfile | undefined) => {
      const state = queryClient.getQueryState(profileKeys.me);
      return checked &&
        checked.count === state?.dataUpdateCount &&
        checked.updatedAt === state.dataUpdatedAt
        ? checked.profile
        : profile;
    },
    [checked, queryClient],
  );
  // 管理できると分かっている唯一の範囲（null はどこも不可、undefined は絞らない）
  const allowedRange = useRef<string | null>(undefined);
  const running = useRef(new Map<string, Promise<void>>());
  // いま開いている範囲と、範囲ごとの「その範囲で始めた処理」を止める合図
  const activeScope = useRef<string>(undefined);
  const stops = useRef(new Map<string, AbortController>());
  // 画面を離れた（利用者の切り替えを含む）ら、確かめの取得を止めて、遅い答えを使わない
  const mounted = useRef(true);
  const checks = useRef(new Set<AbortController>());
  useLayoutEffect(() => {
    mounted.current = true;
    const running = checks.current;
    return () => {
      mounted.current = false;
      for (const check of running) check.abort();
    };
  }, []);

  const openScope = useCallback((scope: string) => {
    activeScope.current = scope;
  }, []);
  const scopeSignal = useCallback((scope: string) => {
    // 失った範囲の画面が残っていても、そこから後で始める処理は送らない
    const allowed = allowedRange.current;
    if (allowed !== undefined && allowed !== scope) return AbortSignal.abort();
    let stop = stops.current.get(scope);
    if (stop === undefined || stop.signal.aborted) {
      stop = new AbortController();
      stops.current.set(scope, stop);
    }
    return stop.signal;
  }, []);
  const clearNotice = useCallback(() => setRangeLost(false), []);
  /** 全体管理者になったら、すべての範囲を管理できる */
  const restoreRanges = useCallback(() => {
    allowedRange.current = undefined;
    queryClient.setQueryData(checkedKey, null);
  }, [checkedKey, queryClient]);

  /** 管理できるのが allowed だけ（null はどこも不可）と分かったら、それ以外の範囲を捨てる */
  const loseRanges = useCallback(
    (allowed: string | null) => {
      allowedRange.current = allowed;
      const stale = {
        queryKey: channelFolderKeys.all,
        predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
          queryKey[1] === userId &&
          queryKey[3] === "manage" &&
          queryKey[2] !== allowed,
      };
      const [prefix] = channelFolderKeys.write(userId);
      // 失った範囲の書き込み（名前などの変数）と、そこで始めて待っている処理だけを捨てる
      discardMutations(queryClient, {
        predicate: ({ options: { mutationKey: key } }) =>
          key?.[0] === prefix &&
          key[1] === userId &&
          typeof key[2] === "string" &&
          key[2] !== allowed,
      });
      for (const [scope, stop] of stops.current) {
        if (scope !== allowed) stop.abort();
      }
      if (
        activeScope.current !== undefined &&
        activeScope.current !== allowed
      ) {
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
      // 全体管理者は、すべての範囲を管理できる
      const isAdmin = () =>
        queryClient
          .getQueryData<SessionInfo>(authKeys.session)
          ?.permissions?.includes("perm.workspace.create") === true;
      const confirmedProfile = () =>
        queryClient.getQueryState(profileKeys.me)?.dataUpdateCount;
      /** 専用の取得で自部署を確かめ、範囲が変わっていれば片付ける */
      async function confirmRange(signal: AbortSignal) {
        const before = confirmedProfile();
        const profile = await readMyProfile(signal);
        if (
          signal.aborted ||
          profile.id !== userId ||
          profile.department?.id === scope
        )
          return;
        // 確かめの間に、通常の取得が新しい所属を確定した（または全体管理者になった）なら、古い答えは使わない
        if (confirmedProfile() !== before || isAdmin()) return;
        await queryClient.cancelQueries({
          queryKey: profileKeys.me,
          exact: true,
        });
        // 取り消しを待つ間に通常の取得が確定していれば、そちらが新しい
        if (signal.aborted || confirmedProfile() !== before) return;
        // 取得に失敗しているキャッシュは成功に変えない（#431）。画面と操作は確かめの結果で絞る
        const blocked = setQueryDataUnlessBlocked(
          queryClient,
          profileKeys.me,
          () => profile,
          { blockWhileFetching: false },
        );
        const state = queryClient.getQueryState(profileKeys.me);
        if (blocked !== null && state !== undefined)
          queryClient.setQueryData<CheckedRange>(checkedKey, {
            profile,
            count: state.dataUpdateCount,
            updatedAt: state.dataUpdatedAt,
          });
        loseRanges(profile.department?.id ?? null);
      }
      async function check() {
        // 画面全体の資格を失っていれば、守りが片付ける
        if ((await recheck()).kind !== "kept") return;
        if (!mounted.current || isAdmin()) return;
        const controller = linkAbort(signal);
        checks.current.add(controller);
        try {
          await confirmRange(controller.signal);
        } catch (error) {
          // 確かめられなければ、今の表示と文のままにする。形の合わない応答などは記録する
          if (!controller.signal.aborted && !isApiError(error))
            reportError(error);
        } finally {
          controller.abort();
          checks.current.delete(controller);
        }
      }
      let current = running.current.get(scope);
      if (current === undefined) {
        current = check().finally(() => running.current.delete(scope));
        running.current.set(scope, current);
      }
      return current;
    },
    [checkedKey, loseRanges, queryClient, recheck, signal, userId],
  );

  return {
    currentProfile,
    rangeLost,
    clearNotice,
    deny,
    loseRanges,
    openScope,
    restoreRanges,
    scopeSignal,
  };
}
