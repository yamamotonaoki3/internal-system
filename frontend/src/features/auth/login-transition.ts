import type { BlockerFunction } from "react-router";

// 認証が失効したときやログアウトを完了したときだけ、遷移元が付ける。
export const authLoginState = { authLoginTransition: true } as const;

export function isAuthLoginTransition({
  historyAction,
  nextLocation,
}: Parameters<BlockerFunction>[0]): boolean {
  if (historyAction === "POP" || nextLocation.pathname !== "/login")
    return false;
  const state: unknown = nextLocation.state;
  return (
    typeof state === "object" &&
    state !== null &&
    "authLoginTransition" in state &&
    state.authLoginTransition === true
  );
}
