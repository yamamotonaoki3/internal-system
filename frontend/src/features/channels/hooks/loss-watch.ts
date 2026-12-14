// 操作を送った後に、一覧の失敗と対象の消失を確かめる（S-38・C-240）。

export type LossWatch = { failed: () => boolean; rowLost: () => boolean };

/** 送った後に一覧が失敗したか、対象が消えたか（画面に届く前でもキャッシュから分かる） */
export function hasLost(watch: LossWatch | undefined) {
  return watch !== undefined && (watch.failed() || watch.rowLost());
}
