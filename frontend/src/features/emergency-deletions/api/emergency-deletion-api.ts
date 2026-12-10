import { z } from "zod";
import {
  EMERGENCY_DELETION_SCOPES,
  EMERGENCY_DELETION_STATUSES,
  type EmergencyDeletionScope,
  type EmergencyDeletionStatus,
} from "../../../../../shared/announcement-rules";
import { apiClient } from "../../../services/api-client";

const endpoint = "/emergency-deletion-requests";
const person = z.object({ id: z.string(), displayName: z.string() });
const dateTime = z.iso.datetime();
const item = z.object({
  id: z.string(),
  status: z.enum(EMERGENCY_DELETION_STATUSES),
  reason: z.string(),
  rejectReason: z.string().nullable(),
  requestedBy: person,
  decidedBy: person.nullable(),
  decidedAt: dateTime.nullable(),
  createdAt: dateTime,
  message: z.object({
    id: z.string(),
    channelId: z.string(),
    channelName: z.string(),
    parentMessageId: z.string().nullable(),
    author: person,
    body: z.string().nullable(),
    deleted: z.boolean(),
  }),
});
const pageSchema = z.object({
  scope: z.enum(EMERGENCY_DELETION_SCOPES),
  items: z.array(item),
  nextCursor: z.string().nullable(),
});
const decisionSchema = z.object({
  id: z.string(),
  status: z.enum(["approved", "rejected"]),
  decidedBy: z.string(),
  decidedAt: dateTime,
});

export type EmergencyDeletionItemData = z.infer<typeof item>;

export async function fetchEmergencyDeletionPage(
  scope: EmergencyDeletionScope,
  status: EmergencyDeletionStatus,
  cursor: string | null,
  signal: AbortSignal,
) {
  const { data } = await apiClient.get<unknown>(endpoint, {
    params: { scope, status, cursor, limit: 20 },
    signal,
    readFailureMode: "immediate",
  });
  const page = pageSchema.parse(data);
  if (page.scope !== scope) throw new Error("申請一覧の表示範囲が一致しません");
  return page;
}

export async function decideEmergencyDeletion(
  id: string,
  action: "approve" | "reject",
  reason: string | null,
  signal: AbortSignal,
): Promise<void> {
  const { data } = await apiClient.post<unknown>(
    `${endpoint}/${encodeURIComponent(id)}/${action}`,
    action === "approve" ? undefined : reason === null ? {} : { reason },
    { signal },
  );
  const result = decisionSchema.parse(data);
  if (
    result.id !== id ||
    result.status !== (action === "approve" ? "approved" : "rejected")
  )
    throw new Error("申請の決裁結果が一致しません");
}
