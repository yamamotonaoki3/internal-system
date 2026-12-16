// ログインの世代（#151 レビュー4回目 R3）。同じ利用者が別のタブでログインし直しても、元のタブの QueryClient・セッションの Query は作り直されず、
// 利用者 ID も同じなので、セッションの Query と利用者 ID だけでは、前のセッションで始めた操作の結果を見分けられない。
// そこで、ログインが成功するたびに、同じ端末のタブが共有する保存先（localStorage）へ新しい世代を書き、
// 操作を始めたときの世代と、戻せない処理（下書きの消去など）の直前の世代を比べる。
// 世代は乱数で、セッションのトークン・ID とは関係がない（読まれても認証には使えない。画面に出してよい値）。
// 保存先を読めない端末では、世代は常に UNREADABLE になり、見分けはこれまでどおり（セッションの Query と利用者 ID）に戻る：
// その端末には、タブが共有する下書き（同じ保存先）も無いため、別のタブの新しい下書きを消すことは起きない。
const LOGIN_GENERATION_KEY = "internal-system:login-generation:v1";
const UNREADABLE = "unreadable";

/** いまのログインの世代。まだ記録が無ければ null、保存先を読めなければ UNREADABLE */
export function readLoginGeneration(): string | null {
  try {
    return window.localStorage.getItem(LOGIN_GENERATION_KEY);
  } catch (error) {
    // 保存先の参照を拒まれた（Cookie の拒否など。openDraftStorage と同じ判定）ことを、世代として扱う（上の説明）。ほかの失敗は投げる
    if (error instanceof DOMException && error.name === "SecurityError")
      return UNREADABLE;
    throw error;
  }
}

function newGeneration(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * ログインが成功したときに呼ぶ：新しい世代を書く。書けなくても、ログインは進める（主の処理を止めない）。
 * 先に消してから書く：書けない場合も、前の世代とは違う値（記録なし）になり、前のセッションの操作を見分けられる。失敗は標準の報告に渡す
 */
export function renewLoginGeneration(): void {
  try {
    window.localStorage.removeItem(LOGIN_GENERATION_KEY);
    window.localStorage.setItem(LOGIN_GENERATION_KEY, newGeneration());
  } catch (error) {
    reportError(error);
  }
}
