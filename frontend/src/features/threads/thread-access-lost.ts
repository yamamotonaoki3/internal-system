export const THREAD_ACCESS_LOST_STATE = { roomAccessLost: "thread" } as const;

export function cameFromThreadAccessLoss(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "roomAccessLost" in state &&
    state.roomAccessLost === THREAD_ACCESS_LOST_STATE.roomAccessLost
  );
}
