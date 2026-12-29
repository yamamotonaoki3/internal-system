// #551（151-b）変異検査で残った変異を捉える：案件のアーカイブの通知（case.archived）の文言（notification-views.ts の対応表）。
// 期待値は notifications.case-archive.test.tsx の冒頭（「参加している案件がアーカイブされました（理由：…）」）と、チャンネルのアーカイブの通知（D-5）と同じ形から決める：
//   理由が無い（null）ときは「（理由：…）」を付けない。移動先は無い（開いたときの表示は NotificationList が出す）。データは架空（ID は ULID の形）。
import { describe, expect, it } from "vitest";
import { describeNotification } from "./notification-views";

const item = (reason: string | null) => ({
  id: "01JTESTCASEARCHNTF00000001",
  kind: "case.archived",
  roomId: "01JTESTCASEARCHRM000000001",
  messageId: null,
  targetId: "01JTESTCASEARCHEVT00000001",
  createdAt: "2026-12-29T00:00:00.000Z",
  readAt: null,
  reason,
  roomArchived: true,
  roomDeleted: false,
});

describe("#551 案件のアーカイブの通知の文言", () => {
  it("#551 B-19: 理由の無い（null）アーカイブの通知は「参加している案件がアーカイブされました」だけで、理由を付けない", () => {
    const view = describeNotification(item(null));
    expect(view.label).toBe("参加している案件がアーカイブされました");
    expect(view.to).toBeNull();
  });

  it("#551 B-19: 理由があれば「（理由：…）」を付ける", () => {
    expect(describeNotification(item("[UNIT_TEST]551統合")).label).toBe(
      "参加している案件がアーカイブされました（理由：[UNIT_TEST]551統合）",
    );
  });
});
