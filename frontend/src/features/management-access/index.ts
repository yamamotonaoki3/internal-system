// 管理画面の資格喪失の共通の守り（#506）の入口。ほかの機能はここから使う。
export { reviewTargetLostText } from "./access-kinds";
export { discardMutations } from "./discard-mutations";
export { linkAbort } from "./link-abort";
export {
  announceLostTarget,
  useLostTargetListener,
  useOperationStop,
} from "./lost-target";
export { sendWhenOnline, WAIT_IN_MUTATION_FN } from "./send-when-online";
export {
  ManagementAccessGuard,
  useManagementAccess,
  reportForbiddenRead,
  type AccessAnswer,
  type AccessForget,
  type ManagementAccess,
  type ManagementGuardProps,
} from "./ManagementAccessGuard";
export { ManagementAccessLostNotice } from "./ManagementAccessLostNotice";
