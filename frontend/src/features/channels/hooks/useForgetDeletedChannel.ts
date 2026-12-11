import { useQueryClient, type QueryFilters } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { isReadDenial } from "../../../lib/read-failure";
import {
  changeRequestKeys,
  emergencyDeletionDetailKeys,
  isChannelDeletedError,
  messageKeys,
  type RoomMessage,
  type ThreadRepliesData,
} from "../../messages";
import { notificationKeys } from "../../notifications";
import { personalSpaceKeys } from "../../personal-space";
import { searchKeys } from "../../search/keys";
import { threadKeys } from "../../threads";
import { unreadKeys } from "../../unread";
import { channelKeys } from "../api/query-keys";

type ChannelAccessLoss = "denied" | "deleted-on-open" | "deleted-while-open";

const relatedLists: readonly QueryFilters[] = [
  { queryKey: unreadKeys.all },
  { queryKey: threadKeys.all },
  { queryKey: notificationKeys.all },
  { queryKey: personalSpaceKeys.all },
  { queryKey: searchKeys.all },
  {
    queryKey: channelKeys.all,
    predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
      queryKey[1] !== channelKeys.detail("")[1],
  },
];

export function useForgetDeletedChannel(
  roomId: string,
  openParentId: string | null,
): ChannelAccessLoss | null {
  const client = useQueryClient();
  const cache = client.getQueryCache();
  const successCount = (queryKey: readonly unknown[]) =>
    client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  // 前に開いたときの詳細がキャッシュに残るので、データの有無では「開いている間に消えた」と判断できない。
  const [detailCountAtOpen] = useState(() =>
    successCount(channelKeys.detail(roomId)),
  );
  const [messagesCountAtOpen] = useState(() =>
    successCount(messageKeys.room(roomId)),
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (
          event.query ===
            cache.find({ queryKey: channelKeys.detail(roomId), exact: true }) ||
          event.query ===
            cache.find({ queryKey: messageKeys.room(roomId), exact: true })
        )
          notify();
      }),
    [cache, roomId],
  );
  const readLoss = useSyncExternalStore<ChannelAccessLoss | null>(
    subscribe,
    () => {
      const detail = client.getQueryState(channelKeys.detail(roomId));
      const messagesError = client.getQueryState(
        messageKeys.room(roomId),
      )?.error;
      if (
        isChannelDeletedError(detail?.error) ||
        isChannelDeletedError(messagesError)
      )
        return successCount(channelKeys.detail(roomId)) > detailCountAtOpen ||
          successCount(messageKeys.room(roomId)) > messagesCountAtOpen
          ? "deleted-while-open"
          : "deleted-on-open";
      // 初めて開いたときのエラーは、詳細を開けない理由としてその場に出す。
      return detail?.data !== undefined &&
        (isReadDenial(detail.error) || isReadDenial(messagesError))
        ? "denied"
        : null;
    },
  );
  const [loss, setLoss] = useState<ChannelAccessLoss | null>(null);
  // 購読者の描画を待たずに中身を外す。キャッシュを取り除いた後も拒否は維持する。
  if (readLoss !== null && loss === null) setLoss(readLoss);
  useLayoutEffect(() => {
    if (loss === null) return;
    const roomKey = messageKeys.room(roomId);
    const parentIds = new Set(
      client.getQueryData<RoomMessage[]>(roomKey)?.map(({ id }) => id),
    );
    if (openParentId !== null) {
      const thread = client.getQueryData<ThreadRepliesData>(
        messageKeys.thread(openParentId),
      );
      if (thread === undefined || thread.parent.roomId === roomId)
        parentIds.add(openParentId);
    }
    const keys = [
      channelKeys.detail(roomId),
      roomKey,
      messageKeys.roomMentionCandidates(roomId),
      changeRequestKeys.room(roomId),
      changeRequestKeys.details(roomId),
      emergencyDeletionDetailKeys.details(roomId),
      ...[...parentIds].map(messageKeys.thread),
    ];
    for (const queryKey of keys) {
      // 取得を中止してから破棄し、遅れて届いたデータを戻さない。
      void client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    }
    if (loss !== "denied") {
      for (const filters of relatedLists) {
        client.removeQueries({ ...filters, type: "inactive" });
        void client.invalidateQueries({ ...filters, type: "active" });
      }
    }
  }, [client, loss, openParentId, roomId]);
  return loss;
}
