// 添付の選択（#140）。選んだ直後に shared/attachment-rules の規則で確かめ、受け付けたものだけを onAdd に渡す。
// 受け付けなかったファイルは、名前と理由を出す（一覧には入れない）。画面の確認はサーバーの検査の代わりではない。
// 項目285：見出しのように見えて押せると気づきにくかったため、見えるのはボタン（クリップの絵＋文字）にし、
// ファイルの選択欄は隠してボタンから開く。本物の button なので、フォーカスの輪郭・Enter・Space・読み上げは標準のまま。
// FileInput はアバターの設定も使うため変えず、選んだ後に値を空に戻す動きをここに写す。
import { useRef, useState, type ChangeEvent } from "react";
import {
  validateAttachmentCandidate,
  type AttachmentRejection,
} from "../../../../../shared/attachment-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";

const REJECTION_TEXT = {
  type: "この形式のファイルは添付できません",
  name: "このファイル名は添付できません",
  size: "サイズの上限を超えています",
  count: "添付は10ファイルまでです",
  total: "添付の合計は200MBまでです",
} as const satisfies Record<AttachmentRejection, string>;

type AttachmentPickerProps = {
  /** 送信前の一覧（選んだ順） */
  files: readonly File[];
  disabled?: boolean;
  onAdd: (files: File[]) => void;
};

export function AttachmentPicker({
  files,
  disabled,
  onAdd,
}: AttachmentPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<
    { name: string; reason: AttachmentRejection }[]
  >([]);

  const select = (selected: File[]) => {
    const accepted: File[] = [];
    const nextRejected: typeof rejected = [];
    for (const file of selected) {
      const reason = validateAttachmentCandidate([...files, ...accepted], file);
      if (reason === null) accepted.push(file);
      else nextRejected.push({ name: file.name, reason });
    }
    setRejected(nextRejected);
    if (accepted.length > 0) onAdd(accepted);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.target.files ?? []);
    // 同じファイルを続けて選び直せるようにする
    event.target.value = "";
    if (selected.length > 0) select(selected);
  };

  return (
    <>
      {rejected.length > 0 && (
        <Alert tone="error" role="alert">
          <ul>
            {rejected.map((item, index) => (
              <li key={`${index}:${item.name}`}>
                {item.name}：{REJECTION_TEXT[item.reason]}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      <div className="mb-2">
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => inputRef.current?.click()}
        >
          <span className="inline-flex items-center gap-2">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M15 7v9a4 4 0 0 1-8 0V6a3 3 0 0 1 6 0v10a1.5 1.5 0 0 1-3 0V8" />
            </svg>
            ファイルを添付
          </span>
        </Button>
        {/* 名前はボタンと同じにする（既存の試験と通し試験が、この名前で選択欄を探して選ぶ） */}
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          aria-label="ファイルを添付"
          disabled={disabled}
          onChange={handleChange}
        />
      </div>
    </>
  );
}
