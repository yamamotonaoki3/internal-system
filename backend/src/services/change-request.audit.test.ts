import { describe, expect, it } from "vitest";
import type { AuditLogRow } from "../db/audit-log.repository";
import { toAuditLogItem } from "./audit-log.service";

const requestId = "01JTEST0000000000000000481";

function audit(action: string, detail: string): AuditLogRow {
  return {
    id: "01JTEST0000000000000000482",
    occurredAt: "2026-12-09T00:00:00.000Z",
    action,
    result: "success",
    actorId: null,
    actorName: null,
    actorIsActive: null,
    targetType: "message",
    targetId: "01JTEST0000000000000000483",
    targetName: null,
    targetIsActive: null,
    detail,
  };
}

describe("#481 7-2 AC-6: 監査で公開する依頼の ID", () => {
  it("#481 7-2 AC-6: 作成の記録では ULID だけを依頼の ID として返す", () => {
    const action = "message_change_request.edit_requested";
    expect(
      toAuditLogItem(audit(action, JSON.stringify({ requestId }))),
    ).toMatchObject({ changeRequestId: requestId });
    const invalid = toAuditLogItem(
      audit(action, JSON.stringify({ requestId: "不正な ID" })),
    );
    expect(invalid.action).toBe(action);
    expect(invalid).not.toHaveProperty("changeRequestId");
  });

  it("#481 7-2 AC-6: 依頼の監査に予期しない理由が混じっても監査の応答には出さない", () => {
    const detail = JSON.stringify({ requestId, reason: "依頼の理由" });
    for (const action of [
      "message_change_request.edit_requested",
      "message_change_request.delete_requested",
      "message.edit",
    ]) {
      expect(toAuditLogItem(audit(action, detail))).not.toHaveProperty(
        "reason",
      );
    }
  });

  it("#481 7-2 AC-6: 不正な detail が混じっていても監査の行と正しい ID を返す", () => {
    const action = "message.edit";
    const partial = toAuditLogItem(
      audit(
        action,
        JSON.stringify({ resolvedRequestIds: `${requestId},不正な ID` }),
      ),
    );
    expect(partial.resolvedChangeRequestIds).toEqual([requestId]);
    for (const detail of [
      "読めない JSON",
      '{"resolvedRequestIds": "不正な ID"}',
    ]) {
      const invalid = toAuditLogItem(audit(action, detail));
      expect(invalid.action).toBe(action);
      expect(invalid).not.toHaveProperty("resolvedChangeRequestIds");
      expect(invalid).not.toHaveProperty("detail");
    }
  });
});

it.each([
  "emergency_deletion_request.create",
  "emergency_deletion_request.cancel",
])("#482 AC-1: %s の公開応答から申請の ID と理由を外す", (action) => {
  const reason = "[UNIT_TEST_482] 公開範囲を確かめる理由";
  const entry = toAuditLogItem(
    audit(action, JSON.stringify({ requestId, reason })),
  );
  expect(entry).toMatchObject({ action, target: { type: "message" } });
  expect(JSON.stringify(entry)).not.toContain(requestId);
  expect(JSON.stringify(entry)).not.toContain(reason);
});

it("#482 AC-1: 記録に別形式の照合IDが混じっても緊急削除だけは公開しない", () => {
  const reason = "[UNIT_TEST_482] 監査の理由";
  const detail = JSON.stringify({
    requestId,
    resolvedRequestIds: requestId,
    reason,
  });
  for (const action of [
    "emergency_deletion_request.create",
    "emergency_deletion_request.cancel",
  ]) {
    const entry = toAuditLogItem(audit(action, detail));
    expect(entry).not.toHaveProperty("changeRequestId");
    expect(entry).not.toHaveProperty("resolvedChangeRequestIds");
    expect(entry).not.toHaveProperty("reason");
  }
  expect(
    toAuditLogItem(audit("announcement.message_delete", detail)),
  ).toMatchObject({
    reason: "理由あり",
    resolvedChangeRequestIds: [requestId],
  });
});

it.each([
  "emergency_deletion_request.approve",
  "emergency_deletion_request.reject",
])("#482 AC-2: %s の公開応答は申請の詳細を返さない", (action) => {
  const detail = JSON.stringify({
    requestId,
    resolvedRequestIds: requestId,
    reason: "[UNIT_TEST_482] 決裁の理由",
  });
  const entry = toAuditLogItem(audit(action, detail));
  expect(entry).toMatchObject({
    action,
    target: { type: "message" },
    result: "success",
  });
  expect(entry).not.toHaveProperty("detail");
  expect(entry).not.toHaveProperty("reason");
  expect(JSON.stringify(entry)).not.toContain(requestId);
});
