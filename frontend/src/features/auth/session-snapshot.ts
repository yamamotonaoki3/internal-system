// 待ちや通信の前後で、同じセッションのままかを確かめる
// （ログアウト・別の利用者への切り替え・同じ ID の再ログイン・clear() の後は、同じとみなさない）。
import type { QueryClient } from "@tanstack/react-query";
import type { SessionInfo } from "./api/auth-api";
import { authKeys } from "./api/query-keys";

const findSessionQuery = (queryClient: QueryClient) =>
  queryClient.getQueryCache().find({ queryKey: authKeys.session, exact: true });
const sessionUserId = (queryClient: QueryClient) =>
  queryClient.getQueryData<SessionInfo>(authKeys.session)?.user.id;

export type SessionSnapshot = {
  query: ReturnType<typeof findSessionQuery>;
  userId: string | undefined;
};

/** 操作を始めたときに、セッションの Query 本体と利用者 ID を覚える */
export function captureSession(queryClient: QueryClient): SessionSnapshot {
  return {
    query: findSessionQuery(queryClient),
    userId: sessionUserId(queryClient),
  };
}

export function isSameSession(
  queryClient: QueryClient,
  snapshot: SessionSnapshot,
) {
  const userId = sessionUserId(queryClient);
  return (
    snapshot.query !== undefined &&
    snapshot.userId !== undefined &&
    findSessionQuery(queryClient) === snapshot.query &&
    userId === snapshot.userId
  );
}
