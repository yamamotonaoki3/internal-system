// 入力欄に「変更あり」の見張りを付ける。再読み込み・タブを閉じる（beforeunload）は提供元がなくても止める。
// アプリ内の画面の切り替えとログアウトの確認は、LeaveGuardProvider がある場合だけ働く。
import { useContext, useEffect, useRef } from "react";
import { isBeforeUnloadSuppressed } from "../before-unload-suppression";
import { LeaveGuardContext } from "../leave-guard-context";

type Options = {
  /** 未送信の変更があるか */
  isDirty: boolean;
  onDiscard: () => void;
  focus: () => void;
  searchParam?: string;
};

export function useLeaveGuard({
  isDirty,
  onDiscard,
  focus,
  searchParam,
}: Options): { release: () => void } {
  const context = useContext(LeaveGuardContext);
  const register = context?.register;
  // 登録は変更ありの間だけにして、最新の関数を呼べるようにする
  const latest = useRef({ onDiscard, focus });
  const deactivate = useRef<(() => void) | null>(null);
  const released = useRef(false);
  useEffect(() => {
    latest.current = { onDiscard, focus };
  });

  useEffect(() => {
    if (!isDirty) {
      released.current = false;
      return;
    }
    if (released.current) return;
    const handler = (event: BeforeUnloadEvent) => {
      // 資格を失って読み込み直す間は止めない（#338）
      if (isBeforeUnloadSuppressed()) return;
      event.preventDefault();
      // 古いブラウザは returnValue を設定しないと確認を出さない
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    const unregister = register?.({
      discard: () => latest.current.onDiscard(),
      focus: () => latest.current.focus(),
      searchParam,
    });
    function cleanup() {
      if (deactivate.current !== cleanup) return;
      deactivate.current = null;
      window.removeEventListener("beforeunload", handler);
      unregister?.();
    }
    deactivate.current = cleanup;
    return cleanup;
  }, [isDirty, register, searchParam]);

  function release() {
    if (deactivate.current === null) return;
    // 保存に続く同期の遷移でも、この入力欄の確認を出さない。
    released.current = true;
    deactivate.current();
  }

  return { release };
}
