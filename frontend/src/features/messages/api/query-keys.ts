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

/**
 * メッセージの操作（mutation）のキー。部屋への投稿・スレッドの返信・決定事項の共有（どれも usePostMessage）は、部屋ごとに1つ。
 * 案件の閲覧の資格を失った・アーカイブされたら、その部屋の完了した記録を MutationCache から取り除く（変数に本文を含むため。#551）
 */
export const messageMutationKeys = {
  post: (roomId: string) => ["messagePost", roomId] as const,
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
