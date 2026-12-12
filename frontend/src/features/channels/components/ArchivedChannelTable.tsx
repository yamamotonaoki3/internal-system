// S-38（#143-b）の「アーカイブしたチャンネル」の表。パソコンは表、狭い画面はカード形式（CSS で切り替える）。
// 並びはサーバーの順。復元・削除のダイアログはページが持つ。
import { Link } from "react-router";
import { Button } from "../../../components/Button";
import type { ArchivedChannel } from "../api/channel-api";
import { departmentLabel, formatJstDateTime } from "../labels";
import { CELL, CellLabel, ROW, ResponsiveTable } from "./AdminChannelTable";

const COLUMNS = [
  "名前",
  "部署",
  "アーカイブした人",
  "日時",
  "理由",
  "操作",
] as const;

export function ArchivedChannelTable({
  items,
  onRestore,
  onPurge,
}: {
  items: readonly ArchivedChannel[];
  onRestore: (channel: ArchivedChannel) => void;
  onPurge: (channel: ArchivedChannel, opener: HTMLButtonElement) => void;
}) {
  return (
    <ResponsiveTable columns={COLUMNS}>
      {items.map((channel) => (
        <tr key={channel.id} className={ROW}>
          <td className={CELL}>
            <CellLabel>名前</CellLabel>
            {channel.canOpen ? (
              <Link
                className="inline-flex min-h-11 items-center text-primary underline md:min-h-10"
                to={`/channels/${channel.id}`}
              >
                {channel.name}
              </Link>
            ) : (
              channel.name
            )}
          </td>
          <td className={CELL}>
            <CellLabel>部署</CellLabel>
            {departmentLabel(channel.department)}
          </td>
          <td className={CELL}>
            <CellLabel>アーカイブした人</CellLabel>
            {channel.deletedBy.displayName}
          </td>
          <td className={CELL}>
            <CellLabel>日時</CellLabel>
            {formatJstDateTime(channel.deletedAt)}
          </td>
          <td className={CELL}>
            <CellLabel>理由</CellLabel>
            {channel.reasonVisible ? (channel.reason ?? "（なし）") : "―"}
          </td>
          <td className={CELL}>
            <div className="flex flex-wrap gap-2">
              {channel.canRestore && (
                <Button variant="secondary" onClick={() => onRestore(channel)}>
                  復元
                </Button>
              )}
              {channel.canPurge && (
                <Button
                  variant="danger"
                  aria-label={`チャンネル「${channel.name}」を削除`}
                  onClick={(event) => onPurge(channel, event.currentTarget)}
                >
                  削除
                </Button>
              )}
            </div>
          </td>
        </tr>
      ))}
    </ResponsiveTable>
  );
}
