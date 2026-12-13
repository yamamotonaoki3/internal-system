import { describe, expect, it } from "vitest";
import {
  isNotificationKind,
  roomContentKinds,
} from "../../../shared/notification-kinds";
import { AUDIT_ACTIONS } from "./audit-actions";

describe("#154 AC-1 担当部署の付け替えの通知と監査", () => {
  it.each(["case_request.reviewer_changed", "case_request.review_assigned"])(
    "5-3 AC-9 の通知 %s があり、部屋の内容を含まない",
    (kind) => {
      expect(isNotificationKind(kind)).toBe(true);
      expect(roomContentKinds()).not.toContain(kind);
    },
  );

  it("部署の操作に監査の名前がある", () => {
    expect(AUDIT_ACTIONS).toContain("department.reassign");
  });
});
