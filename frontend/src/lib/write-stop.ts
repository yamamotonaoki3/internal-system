// 開いている画面が読むだけに切り替わったことを、書き込みの送り手に伝える合図（#500）。
// 切り替えの時点で待っている要求（再認証・通信の復帰・前の操作の完了・添付の完了）は、部品が外れた後も動くため、
// 送る直前にこの合図を確かめる。送った後の要求には使わない（結果は今どおり受ける）。
// 合図を出さない画面（案件・DM・スレッド一覧）では何も止まらない。
import { createContext, useContext } from "react";

export const WriteStopContext = createContext<AbortSignal | undefined>(
  undefined,
);

export function useWriteStopSignal(): AbortSignal | undefined {
  return useContext(WriteStopContext);
}

/** 読むだけに切り替わったため、送らなかった */
export class WriteStoppedError extends Error {
  constructor() {
    super("アーカイブされたため送信できませんでした");
    this.name = "WriteStoppedError";
  }
}

export function throwIfWriteStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new WriteStoppedError();
}
