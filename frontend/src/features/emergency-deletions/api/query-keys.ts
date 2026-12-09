import type {
  EmergencyDeletionScope,
  EmergencyDeletionStatus,
} from "../../../../../shared/announcement-rules";

export const emergencyDeletionKeys = {
  page: (
    userId: string,
    scope: EmergencyDeletionScope,
    status: EmergencyDeletionStatus,
    openId: string,
    cursor: string | null,
  ) =>
    [
      "emergency-deletions",
      userId,
      scope,
      status,
      openId,
      cursor ?? "start",
    ] as const,
};

export type EmergencyDeletionPageKey = ReturnType<
  typeof emergencyDeletionKeys.page
>;
