import type { QueryClient } from "@tanstack/react-query";
import { changeRequestKeys } from "../api/query-keys";

export async function refreshChangeRequestMarks(
  client: QueryClient,
  roomId: string,
): Promise<void> {
  const filter = { queryKey: changeRequestKeys.marks(roomId), exact: true };
  await client.cancelQueries(filter);
  await client.invalidateQueries(filter);
}
