// 画面を離れる前の確認の機能の公開部分。ほかの機能は、ここだけを通して使う。
export { LeaveGuardProvider } from "./LeaveGuardProvider";
export { useLeaveConfirmation } from "./hooks/useLeaveConfirmation";
export { useLeaveGuard } from "./hooks/useLeaveGuard";
export { useGuardedClose } from "./hooks/useGuardedClose";
export {
  isBeforeUnloadSuppressed,
  restoreBeforeUnload,
  suppressBeforeUnload,
} from "./before-unload-suppression";
