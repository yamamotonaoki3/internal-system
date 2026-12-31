// 下書きの端末への一時保存の機能の公開部分。ほかの機能は、ここだけを通して使う。
export {
  caseRequestDraftScope,
  isBlankDraft,
  roomDraftScope,
  threadDraftScope,
} from "./draft-policy";
export {
  DraftStorageUnavailableError,
  openDraftStorage,
  purgeExpiredDraftsOnStartup,
  hasRoomDraftsWrittenAfter,
  removeRoomDrafts,
  removeUserDrafts,
  setBeforeDraftWrite,
} from "./draft-storage";
export { useDraft } from "./hooks/useDraft";
