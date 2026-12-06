// department.repository.ts の transferStatements と caseJoinStatements に合わせて、交代の影響を伝える。
import type { Department, OwnerCandidate } from "./department-api";

export type ConfirmedOwnerChange = {
  department: Pick<
    Department,
    | "id"
    | "name"
    | "version"
    | "ownerDisplayName"
    | "dedicatedChannelId"
    | "announcementChannelId"
  >;
  owner: OwnerCandidate;
  successor: OwnerCandidate | null;
};

export function describeOwnerChange({
  department,
  owner,
  successor,
}: ConfirmedOwnerChange): string[] {
  const name = department.name;
  const notes = [`${name}のオーナーが ${owner.displayName} さんに替わります`];
  if (department.ownerDisplayName !== null) {
    notes.push(
      `前のオーナー（${department.ownerDisplayName} さん）は、この部署のオーナーから外れます。所属は変わりません`,
    );
  }
  if (owner.isGlobalAdmin) {
    notes.push(`所属は変わらず、${name}のオーナーを兼ねます`);
  } else if (owner.departmentId !== department.id) {
    notes.push(`所属が${name}に移ります`);
    if (owner.departmentId !== null) {
      notes.push(
        "元の部署の自動参加のチャンネル（専用・お知らせ）に参加していれば、そこから外れます",
      );
    }
  }

  const channels = [];
  if (department.dedicatedChannelId !== null) channels.push("専用チャンネル");
  if (department.announcementChannelId !== null)
    channels.push("お知らせチャンネル");
  notes.push(
    channels.length === 0
      ? `${name}には自動参加のチャンネルがないため、チャンネルへの参加は増えません`
      : `${name}の${channels.join("と")}に自動で参加します`,
    `${name}が担当する案件（進行中・終了）にも自動で参加します（参加済みの案件は変わりません）`,
  );
  if (successor !== null) {
    notes.push(
      `${owner.displayName} さんがオーナーを務めていた部署では、${successor.displayName} さんが後任のオーナーになり、その部署が担当する案件に自動で参加します`,
    );
  }
  notes.push("この操作は監査ログに残ります");
  return notes;
}
