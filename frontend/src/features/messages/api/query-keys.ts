// メッセージのサーバーの状態のキー。部屋ごと・スレッドごとに1つ（別の部屋・スレッドへ移ったときに混ざらない）。
const mentionCandidatesOfRoom = (roomId: string) =>
  ["message-mention-candidates", roomId] as const;

const allThreads = () => ["messages", "thread"] as const;

export const messageKeys = {
  room: (roomId: string) => ["messages", "room", roomId] as const,
  thread: (parentMessageId: string) =>
    [...allThreads(), parentMessageId] as const,
  /** すべてのスレッドの返信（前方一致で使う） */
  allThreads,
  /** メンションの候補（部屋の参加者の名前）。入力の文字ごとのキー */
  mentionCandidates: (roomId: string, query: string) =>
    [...mentionCandidatesOfRoom(roomId), query] as const,
  /** その部屋のすべてのメンションの候補（前方一致で使う） */
  roomMentionCandidates: (roomId: string) => mentionCandidatesOfRoom(roomId),
};

export const changeRequestKeys = {
  room: (roomId: string) => ["change-requests", roomId] as const,
  marks: (roomId: string) => ["change-requests", roomId, "marks"] as const,
  details: (roomId: string) => ["change-request-detail", roomId] as const,
  detailOpen: (roomId: string, messageId: string, openId: number) =>
    ["change-request-detail", roomId, messageId, openId] as const,
};

export const emergencyDeletionDetailKeys = {
  details: (roomId: string) => ["emergency-deletion-detail", roomId] as const,
  detailOpen: (roomId: string, messageId: string, openId: number) =>
    ["emergency-deletion-detail", roomId, messageId, openId] as const,
};
