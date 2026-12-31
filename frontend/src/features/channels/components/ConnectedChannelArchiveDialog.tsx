// #501 C1-確認（PR-C 計画 4.3・4.4）：アーカイブの確認画面を、書き込み中の人数の取得（hooks/useArchiveComposers.ts）につないで開く。
// S-05 の「⋯」（ChannelManageMenu）と S-39 の行の「⋯」（ChannelManagePage）が使う。ChannelArchiveDialog はそのまま直接も使える。
// 取得は利用者・チャンネル・開いた回ごとに分ける（前の利用者・閉じた回の人数を使わない）。最初の描画から取得中を渡す。
import type { ComponentProps } from "react";
import { isConflictError, type ApiError } from "../../../services/api-client";
import { useSignedInUserId } from "../../auth";
import { useArchiveComposers } from "../hooks/useArchiveComposers";
import { ChannelArchiveDialog } from "./ChannelArchiveDialog";

/** 人数の取得の拒否の種類。forbidden は資格・対象（403 FORBIDDEN・404）、conflict は状態の変化（409 CONFLICT） */
export type ArchiveComposersDenial = "forbidden" | "conflict";

type Props = Omit<
  ComponentProps<typeof ChannelArchiveDialog>,
  | "composers"
  | "subscribeComposers"
  | "onRetryComposers"
  | "onConfirmStart"
  | "beforeSend"
  | "commitSend"
  | "onSendFailed"
> & {
  /**
   * 人数の取得が拒否された（取得はやめている）。開いた直後・送る直前のどちらでも、拒否1回につき1回だけ呼ぶ。
   * 各画面の確かめ（S-05 は詳細の取り直し、S-39 は資格と対象、競合なら閉じて一覧の読み直し）へ渡す
   */
  onComposersDenied: (denial: ArchiveComposersDenial) => void;
};

export function ConnectedChannelArchiveDialog(props: Props) {
  const userId = useSignedInUserId();
  return (
    <ConnectedDialogBody
      key={`${userId ?? ""}:${props.channelId}`}
      {...props}
    />
  );
}

function ConnectedDialogBody({ onComposersDenied, ...dialog }: Props) {
  const composers = useArchiveComposers(dialog.channelId, {
    onDenied: (error: ApiError) =>
      onComposersDenied(isConflictError(error) ? "conflict" : "forbidden"),
  });
  return (
    <ChannelArchiveDialog
      {...dialog}
      composers={composers.composers}
      subscribeComposers={composers.subscribe}
      onRetryComposers={composers.retry}
      onConfirmStart={composers.begin}
      beforeSend={composers.beforeSend}
      commitSend={composers.commit}
      onSendFailed={composers.resume}
    />
  );
}
