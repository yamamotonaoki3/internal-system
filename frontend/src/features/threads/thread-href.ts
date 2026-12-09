export function threadPostHref({
  roomId,
  parentMessageId,
  messageId,
}: {
  roomId: string;
  parentMessageId: string | null;
  messageId: string;
}): string {
  const query = new URLSearchParams({ thread: parentMessageId ?? messageId });
  if (parentMessageId !== null) query.set("reply", messageId);
  return `/channels/${encodeURIComponent(roomId)}?${query}`;
}
