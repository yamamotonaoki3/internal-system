// S-17 のヘッダーの下の「⋯」（案件の操作）。「内容を編集」（進行中の案件）と「アーカイブ」（管理の資格がある人。進行中・終了のどちらでも）を出す。
// 表示の制御であり、認可はサーバー。出す項目がなければ、メニュー自体を出さない。
import { RowActionsMenu } from "../../../components/RowActionsMenu";
import type { CaseSummary } from "../api/case-api";
import { CASE_EDIT_TEXTS } from "../labels";
import type { CaseEditBasis } from "./CaseEditDialog";

export function CaseManageMenu({
  item,
  editBasis,
  editable,
  onEdit,
  onArchive,
}: {
  item: CaseSummary;
  /** 編集の基準（参加者は詳細が取れるまで null。管理の資格だけの人は概要から作る） */
  editBasis: CaseEditBasis | null;
  /** 「内容を編集」を出すか（進行中で、有効な参加者か管理の資格のある人） */
  editable: boolean;
  onEdit: (basis: CaseEditBasis) => void;
  onArchive: () => void;
}) {
  const actions = [
    ...(editable
      ? [
          {
            label: CASE_EDIT_TEXTS.button,
            disabled: editBasis === null,
            onSelect: () => {
              if (editBasis !== null) onEdit(editBasis);
            },
          },
        ]
      : []),
    ...(item.canManage ? [{ label: "アーカイブ", onSelect: onArchive }] : []),
  ];
  if (actions.length === 0) return null;
  return <RowActionsMenu label="案件の操作" actions={actions} />;
}
