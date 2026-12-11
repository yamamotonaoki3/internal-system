import { useQueryClient, type QueryFilters } from "@tanstack/react-query";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { isReadDenial } from "../../../lib/read-failure";
import {
  forgetRoomMessages,
  isChannelDeletedError,
  messageKeys,
  useRoomReadDenial,
} from "../../messages";
import { notificationKeys } from "../../notifications";
import { personalSpaceKeys } from "../../personal-space";
import { searchKeys } from "../../search/keys";
import { forgetThreadListRows, threadKeys } from "../../threads";
import { unreadKeys } from "../../unread";
import { channelKeys } from "../api/query-keys";

type ChannelDeletion = "deleted-on-open" | "deleted-while-open";
type ChannelAccessLoss = "lost" | ChannelDeletion;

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
  const detailKey = useMemo(() => channelKeys.detail(roomId), [roomId]);
  const forgetSummaryRows = useCallback(
    () => forgetThreadListRows(client, { roomId }),
    [client, roomId],
  );
  const denial = useRoomReadDenial(detailKey, roomId, forgetSummaryRows);

  const successCount = (queryKey: readonly unknown[]) =>
    client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
  // 前に開いたときの詳細がキャッシュに残るので、データの有無では「開いている間に消えた」と判断できない。
  const [detailCountAtOpen] = useState(() => successCount(detailKey));
  const [messagesCountAtOpen] = useState(() =>
    successCount(messageKeys.room(roomId)),
  );
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (
          event.query === cache.find({ queryKey: detailKey, exact: true }) ||
          event.query ===
            cache.find({ queryKey: messageKeys.room(roomId), exact: true })
        )
          notify();
      }),
    [cache, detailKey, roomId],
  );
  // useRoomReadDenial は中身を一度も持たない拒否を返さないので、開いた時点の削除はここで受ける。
  const deletion = useSyncExternalStore<ChannelDeletion | null>(
    subscribe,
    () => {
      if (
        !isChannelDeletedError(client.getQueryState(detailKey)?.error) &&
        !isChannelDeletedError(
          client.getQueryState(messageKeys.room(roomId))?.error,
        )
      )
        return null;
      return successCount(detailKey) > detailCountAtOpen ||
        successCount(messageKeys.room(roomId)) > messagesCountAtOpen
        ? "deleted-while-open"
        : "deleted-on-open";
    },
  );

  const [loss, setLoss] = useState<ChannelAccessLoss | null>(null);
  const found = deletion ?? (isReadDenial(denial) ? "lost" : null);
  // 購読者の描画を待たずに中身を外す。キャッシュを取り除いた後も拒否は維持する。
  if (loss === null && found !== null) setLoss(found);
  useLayoutEffect(() => {
    if (loss === null) return;
    const filter = { queryKey: detailKey, exact: true };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
    forgetRoomMessages(client, roomId, openParentId);
    if (loss === "lost") return;
    for (const filters of relatedLists) {
      client.removeQueries({ ...filters, type: "inactive" });
      void client.invalidateQueries({ ...filters, type: "active" });
    }
  }, [client, loss, detailKey, openParentId, roomId]);
  return loss;
}
