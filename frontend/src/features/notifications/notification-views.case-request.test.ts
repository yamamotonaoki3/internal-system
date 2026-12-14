// #146（146-A・146-B）3-4 AC-1・計画 A-7・B-2：案件の作成申請が届いた通知の文言と移動先（notification-views.ts の対応表）。
// 146-A では審査の画面がなかったため自分の申請の画面（/case-requests）にしていた。146-B で審査の画面（S-29。/case-approvals）に変える。
// #147（147-A）で、承認の通知の移動先を案件一覧（S-16。/cases）に変える（C-179(3)・case-requests.md の約束）。データは架空。
import { describe, expect, it } from "vitest";
import { describeNotification } from "./notification-views";

describe("#146 3-4 AC-1 通知の文言と移動先", () => {
  it.each([
    [
      "case_request.reviewer_changed",
      "案件の作成の申請の担当部署が付け替えられ、審査する人が変わりました",
      "/case-requests",
    ],
    [
      "case_request.review_assigned",
      "担当部署の付け替えで、審査する案件の作成の申請が届きました",
      "/case-approvals",
    ],
  ])(
    "#154 5-3 AC-9: %s を表示し、申請の一覧へ移動できる",
    (kind, label, to) => {
      expect(
        describeNotification({
          id: "01JTE2E00000000000154C0001",
          kind,
          roomId: null,
          messageId: null,
          targetId: "01JTE2E00000000000154C0002",
          createdAt: "2026-12-12T03:00:00.000Z",
          readAt: null,
          reason: null,
          roomArchived: false,
          roomDeleted: false,
        }),
      ).toEqual({ label, to });
    },
  );

  it("#146 3-4 AC-1（146-B で移動先を変更）: 申請が届いた通知は「案件の作成の申請が届きました」で、審査の画面 /case-approvals へ移る", () => {
    expect(
      describeNotification({
        id: "01JTESTCASEREQNOTIFITEM01",
        kind: "case_request.submitted",
        roomId: null,
        messageId: null,
        targetId: "01JTESTCASEREQNOTIF000001",
        createdAt: "2026-11-17T03:00:00.000Z",
        readAt: null,
        reason: null,
        roomArchived: false,
        roomDeleted: false,
      }),
    ).toEqual({
      label: "案件の作成の申請が届きました",
      to: "/case-approvals",
    });
  });

  it("#147 C-179(3)（147-A で移動先を変更）: 承認の通知は「案件の作成の申請が承認されました」で、案件一覧 /cases へ移る", () => {
    expect(
      describeNotification({
        id: "01JTESTCASEREQNOTIFITEM02",
        kind: "case_request.approved",
        roomId: null,
        messageId: null,
        targetId: "01JTESTCASEREQNOTIF000002",
        createdAt: "2026-11-17T03:00:00.000Z",
        readAt: null,
        reason: null,
        roomArchived: false,
        roomDeleted: false,
      }),
    ).toEqual({ label: "案件の作成の申請が承認されました", to: "/cases" });
  });

  it("#146 3-4 AC-2（146-B）: 却下の通知は「案件の作成の申請が却下されました」で、自分の申請の画面 /case-requests へ移る", () => {
    expect(
      describeNotification({
        id: "01JTESTCASEREQNOTIFITEM03",
        kind: "case_request.rejected",
        roomId: null,
        messageId: null,
        targetId: "01JTESTCASEREQNOTIF000003",
        createdAt: "2026-11-17T03:00:00.000Z",
        readAt: null,
        reason: null,
        roomArchived: false,
        roomDeleted: false,
      }),
    ).toEqual({
      label: "案件の作成の申請が却下されました",
      to: "/case-requests",
    });
  });
});
