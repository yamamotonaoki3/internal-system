// S-39 で、操作の対象・完了の文と、対象だけ管理できなくなったときの片付けを持つ（C-240 の 5、C-220。#506）。
// 喪失が確定した対象は、操作の合図をその場で止め、一覧のキャッシュ（すべての絞り込み）からも除く。
// その後に取得した一覧が届くまで行を出さず、先に送っていた操作の結果も使わない。
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { setQueryDataUnlessBlocked } from "../../../lib/query-write-guard";
import { discardMutations, linkAbort } from "../../management-access";
import type { AdminChannel, AdminChannelPage } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import type { ChannelManageAction } from "../components/ChannelManageMenu";
import {
  isChannelManageMutationOf,
  useAdminChannelCheck,
  useMissingChannelWatch,
} from "./useAdminChannelCheck";
import type { useAdminChannels } from "./useAdminChannels";

const TARGET_LOST = "このチャンネルを管理できなくなったため、閉じました";

export type ChannelManageTarget = {
  action: ChannelManageAction;
  channel: AdminChannel;
  /** 画面で始めた順の番号（喪失より前に始めた操作の結果を見分ける） */
  operation: number;
  /** この対象の操作の中断の合図（対象または画面全体の喪失で止まる） */
  signal: AbortSignal;
};

export function useChannelManageTargets(
  list: ReturnType<typeof useAdminChannels>,
) {
  const check = useAdminChannelCheck();
  const [target, setTarget] = useState<ChannelManageTarget | null>(null);
  // channelId があるのは、名前を含む完了の文だけ
  const [notice, setNotice] = useState<{
    text: string;
    channelId?: string;
  } | null>(null);
  // 喪失が確定した時刻（チャンネルごと）
  const [lostAt, setLostAt] = useState<ReadonlyMap<string, number>>(new Map());
  const operations = useRef(0);
  const lostOperations = useRef(new Map<string, number>());
  const stops = useRef(new Map<string, AbortController>());
  const queryClient = useQueryClient();

  /** 対象ごとの操作の合図。止まった後に開く操作には、新しい合図を作る */
  function signalFor(channelId: string): AbortSignal {
    let stop = stops.current.get(channelId);
    if (stop === undefined || stop.signal.aborted) {
      stop = linkAbort(check.signal);
      stops.current.set(channelId, stop);
    }
    return stop.signal;
  }

  /** 喪失した対象の名前・理由を、この利用者の管理の一覧のどの絞り込みにも残さない */
  async function forgetRows(channelId: string) {
    const filters = { queryKey: channelKeys.adminLists(check.userId) };
    // 喪失より前に始めた取得が、後から古い行を書き戻さないようにする
    await queryClient.cancelQueries(filters);
    for (const { queryKey } of queryClient.getQueryCache().findAll(filters)) {
      const block = setQueryDataUnlessBlocked<InfiniteData<AdminChannelPage>>(
        queryClient,
        queryKey,
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              items: page.items.filter(({ id }) => id !== channelId),
            })),
          },
        { blockWhileFetching: false },
      );
      // 失敗している問い合わせは書き換えず（成功に変わるため）、丸ごと捨てる
      if (block?.reason === "error")
        queryClient.removeQueries({ queryKey, exact: true });
    }
    await list.refetch();
  }

  /** 対象だけ管理できなくなった：その対象を閉じ、名前の無い文に替えて、一覧を取り直す */
  function loseTarget(channelId: string) {
    // 画面の描画を待たずに、この対象の操作（再認証・通信の復帰を待つもの）を止める
    stops.current.get(channelId)?.abort();
    // 待っている確かめは捨てる（喪失が確定したので、遅い応答は使わない）
    void queryClient.cancelQueries({
      queryKey: channelKeys.adminCheck(check.userId, channelId),
      exact: true,
    });
    // 喪失した対象への書き込みの変数（名前・説明・理由）も残さない
    const fromScreen = isChannelManageMutationOf(check.userId);
    discardMutations(queryClient, {
      predicate: (mutation) =>
        fromScreen(mutation) && mutation.options.meta?.channelId === channelId,
    });
    lostOperations.current.set(channelId, operations.current);
    setLostAt((current) => new Map(current).set(channelId, Date.now()));
    setTarget((current) =>
      current?.channel.id === channelId ? null : current,
    );
    setNotice({ text: TARGET_LOST });
    void forgetRows(channelId);
  }

  /** 取り直しが届くまで、喪失した対象の古い行を出さない */
  function visible(items: readonly AdminChannel[]) {
    // 前の条件の一覧を仮に見せている間は dataUpdatedAt が 0 になるので、喪失した対象だけを比べる
    return items.filter(({ id }) => {
      const at = lostAt.get(id);
      return at === undefined || list.dataUpdatedAt > at;
    });
  }

  useMissingChannelWatch({
    list,
    rowIds:
      list.data?.pages.flatMap((page) => page.items.map(({ id }) => id)) ?? [],
    watchedIds: [target?.channel.id, notice?.channelId],
    inspect: check.inspect,
    onGone: loseTarget,
  });

  function select(channel: AdminChannel, action: ChannelManageAction) {
    operations.current += 1;
    setNotice(null);
    setTarget({
      action,
      channel,
      operation: operations.current,
      signal: signalFor(channel.id),
    });
  }

  /** 完了せずに閉じた（409 などの後を含む）：最新の一覧を取り直す */
  function close() {
    setTarget(null);
    void list.refetch();
  }

  function done({ channel, operation }: ChannelManageTarget, result: string) {
    // 送った後に対象を失っていれば、結果の文（名前を含む）は出さない
    if (operation <= (lostOperations.current.get(channel.id) ?? 0)) return;
    setNotice({
      text: `チャンネル「${channel.name}」を${result}しました`,
      channelId: channel.id,
    });
    setTarget(null);
  }

  /** 書き込みの拒否の後に、資格と対象を確かめる */
  async function forbidden(channelId: string) {
    // 画面全体の資格を失った後は、守りが片付ける
    if (check.signal.aborted) return;
    if (await check.isTargetLost(channelId)) loseTarget(channelId);
  }

  return {
    target,
    notice,
    signalFor,
    /** 書き込みの印。対象を失ったときに、その対象の分を見分ける */
    metaFor: (channelId: string) => ({ ...check.meta, channelId }),
    select,
    close,
    visible,
    archived: (operated: ChannelManageTarget) => done(operated, "アーカイブ"),
    restored: (operated: ChannelManageTarget) => done(operated, "復元"),
    forbidden: (channelId: string) => void forbidden(channelId),
    loadLatest: (channelId: string) => check.readLatest(channelId, loseTarget),
  };
}
