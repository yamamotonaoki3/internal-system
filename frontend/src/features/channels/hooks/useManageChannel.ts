// チャンネルの管理（#143）：名前・説明の変更、アーカイブ・復元。アーカイブ・復元は再認証（S-26）を挟む。
// 成功したら、一覧・サイドバー・詳細を取り直す（channels の all）。取り直しが終わるまで送信中のままにして、二重に送らせない。
// アーカイブ・復元は、未読・スレッド・通知も取り直す（#143-b。復元したチャンネルが再読み込みなしでサイドバー・未読に戻る）。
import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type MutationMeta,
} from "@tanstack/react-query";
import { setQueryDataUnlessBlocked } from "../../../lib/query-write-guard";
import {
  throwIfWriteStopped,
  useWriteStopSignal,
} from "../../../lib/write-stop";
import { useReauth, useSignedInUserId } from "../../auth";
import { channelFolderKeys } from "../../channel-folders/keys";
import { sendWhenOnline, WAIT_IN_MUTATION_FN } from "../../management-access";
import { notificationKeys } from "../../notifications";
import { threadKeys } from "../../threads";
import { forgetUnreadRoomRow, unreadKeys } from "../../unread";
import {
  archiveChannel,
  fetchChannel,
  purgeChannel,
  restoreChannel,
  updateChannel,
  type ChannelUpdateInput,
  type ArchivedChannelPage,
} from "../api/channel-api";
import { channelKeys } from "../api/query-keys";

/** 再認証が中止・失敗し、要求は送っていない */
export class ReauthNotCompletedError extends Error {
  constructor(options?: { cause?: unknown }) {
    super("再認証が完了しなかったため、操作は実行していません", options);
    this.name = "ReauthNotCompletedError";
  }
}

function isDetailOf(queryKey: readonly unknown[], channelId: string): boolean {
  const detail = channelKeys.detail(channelId);
  return (
    queryKey.length === detail.length &&
    detail.every((part, index) => queryKey[index] === part)
  );
}

/** アーカイブ・復元で、チャンネルとともに中身が変わる、ほかの機能のキー */
const ROOM_EFFECT_KEYS = [
  unreadKeys.all,
  threadKeys.all,
  notificationKeys.all,
] as const;

type WithReauth = ReturnType<typeof useReauth>["withReauth"];

/** 再認証（必要なら）の後に送る。送る前に止まったものだけを ReauthNotCompletedError にし、送った後の失敗はそのまま投げる */
async function afterReauth<T>(
  withReauth: WithReauth,
  title: string,
  send: () => Promise<T>,
): Promise<T> {
  const state = { sent: false };
  try {
    return await withReauth(title, () => {
      state.sent = true;
      return send();
    });
  } catch (error) {
    if (state.sent) throw error;
    throw new ReauthNotCompletedError({ cause: error });
  }
}

/**
 * S-39 から送る書き込み（meta の印がある）は、復帰待ちを喪失の合図で取り消せるように mutationFn の中で待つ。
 * S-05・S-38 からの書き込みは、今までどおり TanStack Query の復帰待ちのまま
 */
const networkModeFor = (meta: MutationMeta | undefined) =>
  meta === undefined ? "online" : WAIT_IN_MUTATION_FN;

export function useUpdateChannel(
  channelId: string,
  meta?: MutationMeta,
  stop?: AbortSignal,
) {
  const queryClient = useQueryClient();
  return useMutation({
    meta,
    networkMode: networkModeFor(meta),
    // 通信の復帰を待った保存は、ここから始まる。その間に喪失が確定していれば送らない
    mutationFn: (input: ChannelUpdateInput) =>
      sendWhenOnline(queryClient, [stop], () =>
        stop?.aborted
          ? Promise.reject(new DOMException("中止しました", "AbortError"))
          : updateChannel(channelId, input),
      ),
    onSuccess: () =>
      Promise.all(
        [channelKeys.all, channelFolderKeys.all].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

export function archiveChannelMutationKey(channelId: string) {
  return [...channelKeys.detail(channelId), "archive"] as const;
}

export function useArchiveChannel(
  channelId: string,
  onArchived?: () => void,
  meta?: MutationMeta,
) {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  // 他の人のアーカイブで読むだけに切り替わったら、再認証を待つアーカイブを取りやめる
  const writeStop = useWriteStopSignal();
  return useMutation({
    meta,
    networkMode: networkModeFor(meta),
    mutationKey: archiveChannelMutationKey(channelId),
    mutationFn: ({
      reauthSignal,
      beforeSend,
      onSend,
      ...input
    }: {
      version: number;
      reason?: string;
      reauthSignal?: AbortSignal;
      /**
       * 再認証（省略を含む）の後、onSend の前に待つ（#501：送る直前に書き込み中の人数を取り直す）。
       * 失敗すると送らない。資格の拒否などは、そのエラーのまま呼び出し元の onError へ届く
       */
      beforeSend?: (signal: AbortSignal) => Promise<void>;
      /** 再認証を終えて要求を送り始める直前に呼ぶ。例外を投げると送らない（#501：失効した確定を送らないため） */
      onSend?: () => void;
    }) => {
      const stop = AbortSignal.any(
        [reauthSignal, writeStop].filter((s) => s !== undefined),
      );
      return sendWhenOnline(queryClient, [reauthSignal], () =>
        afterReauth(
          (title, send) => withReauth(title, send, stop),
          "チャンネルのアーカイブ",
          async () => {
            if (beforeSend !== undefined) {
              // 再認証の操作が始まった後は、再認証の中止の監視に頼れない。待つ間の中止・読むだけへの切り替えを、待った直後に確かめる
              try {
                await beforeSend(stop);
              } catch (error) {
                throwIfWriteStopped(writeStop);
                throw error;
              }
              throwIfWriteStopped(writeStop);
              stop.throwIfAborted();
            }
            // 確認の後、送るまでの間に別の待ちを入れない（次の人数の取得に枠を渡さない）
            onSend?.();
            return archiveChannel(channelId, input);
          },
        ),
      );
    },
    // アーカイブしたチャンネルの詳細は取り直さない（もう見られず 404 になる。画面は一覧へ移る）
    onSuccess: async () => {
      await forgetUnreadRoomRow(queryClient, channelId);
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: channelKeys.all,
          predicate: (query) => !isDetailOf(query.queryKey, channelId),
        }),
        queryClient.invalidateQueries({ queryKey: channelFolderKeys.all }),
        ...ROOM_EFFECT_KEYS.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ]);
      onArchived?.();
    },
  });
}

/** 呼び出し元が、送る前の再認証を中止し、送ったことを知るための手掛かり */
type RestoreControl = {
  reauthSignal: () => AbortSignal | undefined;
  onSend: () => void;
  /** サーバーが受け付けた（この後に一覧を取り直す） */
  onAccepted: () => void;
};

export function useRestoreChannel(
  channelId: string,
  control?: RestoreControl,
  meta?: MutationMeta,
) {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  return useMutation({
    meta,
    networkMode: networkModeFor(meta),
    mutationFn: (version: number) =>
      sendWhenOnline(queryClient, [control?.reauthSignal()], () =>
        afterReauth(
          (title, send) => withReauth(title, send, control?.reauthSignal()),
          "チャンネルの復元",
          async () => {
            control?.onSend();
            const restored = await restoreChannel(channelId, { version });
            control?.onAccepted();
            return restored;
          },
        ),
      ),
    onSuccess: () =>
      Promise.all(
        [channelKeys.all, channelFolderKeys.all, ...ROOM_EFFECT_KEYS].map(
          (queryKey) => queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}

export function usePurgeChannel(channelId: string) {
  const queryClient = useQueryClient();
  const userId = useSignedInUserId();
  const { withReauth } = useReauth();
  return async (
    input: { version: number; reason: string },
    signal: AbortSignal,
    control?: { onSend: () => void; onAccepted: () => void },
  ) => {
    await afterReauth(
      (title, send) => withReauth(title, send, signal),
      "チャンネルの削除",
      async () => {
        control?.onSend();
        const accepted = await purgeChannel(channelId, input, signal);
        control?.onAccepted();
        return accepted;
      },
    );
    const queryKey = channelKeys.archived(userId ?? "");
    // 失敗している一覧に書き込むと、失敗が解除されて旧い行が戻る（C-240）
    if (
      userId !== undefined &&
      queryClient.getQueryState(queryKey)?.status !== "error"
    ) {
      await queryClient.cancelQueries({ queryKey, exact: true });
      setQueryDataUnlessBlocked<InfiniteData<ArchivedChannelPage>>(
        queryClient,
        queryKey,
        (current) =>
          current === undefined
            ? undefined
            : {
                ...current,
                pages: current.pages.map((page) => ({
                  ...page,
                  items: page.items.filter(({ id }) => id !== channelId),
                })),
              },
        { blockWhileFetching: false },
      );
    }
    void queryClient.invalidateQueries({
      queryKey: channelKeys.all,
      predicate: (query) => !isDetailOf(query.queryKey, channelId),
    });
    void queryClient.invalidateQueries({ queryKey: channelFolderKeys.all });
  };
}

/** 409（ほかの操作が先に確定した）の後に、詳細を取り直す */
export function useRefetchChannelDetail(channelId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: channelKeys.detail(channelId) });
}

/** 詳細を取り直し、最新の内容を返す（版の 409 の後に、編集の基準を入れ替えるため） */
export function useLoadLatestChannel(channelId: string) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.fetchQuery({
      queryKey: channelKeys.detail(channelId),
      queryFn: () => fetchChannel(channelId),
      staleTime: 0,
    });
}
