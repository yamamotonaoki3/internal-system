import { z } from "zod";
import {
  CHANGE_REQUEST_KINDS,
  type ChangeRequestKind,
} from "../../../../../shared/announcement-rules";
import { apiClient } from "../../../services/api-client";

const requestedChange = z.object({
  id: z.string(),
  kind: z.enum(CHANGE_REQUEST_KINDS),
  createdAt: z.iso.datetime(),
});
const createdSchema = requestedChange.extend({
  messageId: z.string(),
  status: z.literal("pending"),
});
const detailSchema = requestedChange.extend({
  reason: z.string().nullable(),
  requestedBy: z.object({ id: z.string(), displayName: z.string() }),
});
const detailListSchema = z.object({ items: z.array(detailSchema) });
const marksSchema = z.object({
  items: z.array(
    z.object({ messageId: z.string(), kind: z.enum(CHANGE_REQUEST_KINDS) }),
  ),
  nextCursor: z.string().nullable(),
});

const messagePath = (id: string) =>
  `/messages/${encodeURIComponent(id)}/change-requests`;

export async function createChangeRequest(
  messageId: string,
  kind: ChangeRequestKind,
  reason: string | null,
): Promise<void> {
  const response = await apiClient.post<unknown>(
    messagePath(messageId),
    reason === null ? { kind } : { kind, reason },
  );
  createdSchema.parse(response.data);
}

export async function fetchChangeRequests(
  messageId: string,
  { signal }: { signal: AbortSignal },
): Promise<z.infer<typeof detailSchema>[]> {
  const response = await apiClient.get<unknown>(messagePath(messageId), {
    signal,
  });
  return detailListSchema.parse(response.data).items;
}

export async function fetchRoomChangeRequestMarks(
  roomId: string,
  cursor: string | null,
  { signal }: { signal: AbortSignal },
): Promise<z.infer<typeof marksSchema>> {
  const response = await apiClient.get<unknown>(
    `/rooms/${encodeURIComponent(roomId)}/change-request-marks`,
    {
      signal,
      params: cursor === null ? undefined : { cursor },
    },
  );
  return marksSchema.parse(response.data);
}
