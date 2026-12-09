import { z } from "zod";
import { apiClient } from "../../../services/api-client";

const requests = "/emergency-deletion-requests";
const pendingSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      status: z.literal("pending"),
      reason: z.string(),
      requestedBy: z.object({ id: z.string(), displayName: z.string() }),
      createdAt: z.iso.datetime(),
    }),
  ),
});

export async function fetchPendingEmergencyDeletion(
  messageId: string,
  signal: AbortSignal,
) {
  const response = await apiClient.get<unknown>(requests, {
    params: { status: "pending", messageId },
    signal,
  });
  return pendingSchema.parse(response.data).items[0];
}

export async function createEmergencyDeletion(
  messageId: string,
  reason: string,
) {
  await apiClient.post(
    `/messages/${encodeURIComponent(messageId)}${requests}`,
    { reason },
  );
}

export async function cancelEmergencyDeletion(requestId: string) {
  await apiClient.post(`${requests}/${encodeURIComponent(requestId)}/cancel`);
}
