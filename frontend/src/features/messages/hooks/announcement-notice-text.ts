import type { ChangeRequestKind } from "../../../../../shared/announcement-rules";

export const requestKindText = {
  edit: "編集",
  delete: "削除",
} satisfies Record<ChangeRequestKind, string>;
export const directDeleteNotice = {
  done: "削除しました",
  checking: "今の状態を確かめています",
  deleted: "この投稿は削除されています",
  present: "この投稿は削除されていません。必要ならもう一度操作してください",
  failed:
    "今の状態を確かめられませんでした。画面を読み込み直して確かめてください",
};

export function changeRequestNoticeText(
  kind: ChangeRequestKind,
  status: "done" | "checking" | "present" | "absent" | "failed",
): string {
  const label = requestKindText[kind];
  switch (status) {
    case "done":
      return `${label}を依頼しました`;
    case "present":
      return `この投稿には、未処理の${label}の依頼があります`;
    case "absent":
      return `未処理の${label}の依頼は見つかりませんでした。投稿が削除されたか、対応済みの可能性があります。必要ならもう一度依頼してください`;
    case "checking":
    case "failed":
      return directDeleteNotice[status];
  }
}
