import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { isReadDenial } from "../../../lib/read-failure";
import { forgetRoomMessages, useRoomReadDenial } from "../../messages";
import { forgetThreadListRows } from "../../threads";
import { channelKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

export function useForgetDeletedChannel(
  roomId: string,
  openParentId: string | null,
): "lost" | "deleted" | null {
  const client = useQueryClient();
  const detailKey = useMemo(() => channelKeys.detail(roomId), [roomId]);
  const forgetSummaryRows = useCallback(
    () => forgetThreadListRows(client, { roomId }),
    [client, roomId],
  );
  const error = useRoomReadDenial(detailKey, roomId, forgetSummaryRows);
  const [denied, setDenied] = useState<"lost" | "deleted" | null>(null);
  // 購読者の描画を待たずに中身を外す。キャッシュを取り除いた後も拒否は維持する。
  if (denied === null && isReadDenial(error))
    setDenied(
      isApiError(error) && error.code === "CHANNEL_DELETED"
        ? "deleted"
        : "lost",
    );
  useLayoutEffect(() => {
    if (denied === null) return;
    const filter = { queryKey: detailKey, exact: true };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
    forgetRoomMessages(client, roomId, openParentId);
  }, [client, denied, detailKey, openParentId, roomId]);
  return denied;
}
