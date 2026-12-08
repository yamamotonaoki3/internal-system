import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

export type Registered = { loginId: string; initialPassword: string | null };

// キャッシュや端末に秘密を残さず表示部品の寿命で破棄できるよう、useState で表示を管理する（project-rules #199、frontend-state の例外）。
export function useOneTimeSecret() {
  const [registered, setRegistered] = useState<Registered | null>(null);
  const latest = useRef<Registered | null>(null);

  function show(result: Registered) {
    latest.current = result;
    setRegistered(result);
  }

  function clear() {
    latest.current = null;
    setRegistered(null);
  }

  useLayoutEffect(() => {
    function discardPassword() {
      const result = latest.current;
      if (result === null || result.initialPassword === null) return;
      const withoutPassword = {
        loginId: result.loginId,
        initialPassword: null,
      };
      latest.current = withoutPassword;
      // ブラウザが文書を保存する前に、同じ pagehide の処理で表示を消す。
      flushSync(() => setRegistered(withoutPassword));
    }

    window.addEventListener("pagehide", discardPassword);
    return () => window.removeEventListener("pagehide", discardPassword);
  }, []);

  return { registered, show, clear };
}
