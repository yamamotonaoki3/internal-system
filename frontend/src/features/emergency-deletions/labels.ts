import type { EmergencyDeletionStatus } from "../../../../shared/announcement-rules";

export const emergencyDeletionStatusLabels = {
  pending: "申請中",
  approved: "承認",
  rejected: "却下",
  cancelled: "取消",
  void: "無効",
} satisfies Record<EmergencyDeletionStatus, string>;
