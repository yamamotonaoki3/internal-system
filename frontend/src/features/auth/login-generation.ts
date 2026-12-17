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
 * 確かめ・操作を始めるときに控える世代。まだ記録が無ければ、ここで新しい世代を書いてから控える（#151 レビュー5回目 重大1 経路B）：
 * 記録なしのまま控えると、別のタブのログインで世代の書き込みだけが失敗したとき、記録なし同士を同じログインと見てしまうため。
 * 書けなければ null（同じログインかを見分けられない）。書けなかったことは標準の報告に渡す
 */
export function captureLoginGeneration(): string | null {
  const current = readLoginGeneration();
  if (current !== null) return current;
  try {
    window.localStorage.setItem(LOGIN_GENERATION_KEY, newGeneration());
  } catch (error) {
    reportError(error);
    return null;
  }
  return readLoginGeneration();
}

/**
 * 控えた世代と、いまの世代の照らし合わせの答え（下書きの消去・ほかのタブへの合図など、新しいセッションの分に及びうる処理の直前に照らす）。
 * same：同じログイン／changed：別のログインと見分けた（いまのログインで確かめ直す）／
 * unknown：見分けられない（下書きを消さず、残っている可能性を知らせる。質問48 の利用者の回答 A。2026-12-17）
 */
export type LoginGenerationMatch = "same" | "changed" | "unknown";

/**
 * 控えた世代のときと同じログインか。控えが無い（null）・控えた時かいまの片方だけ保存先を読めないときは、見分けられない：
 * 記録や合図が無いことだけで、同じログインと見なさない。照合の時だけ読めずにすぐ回復した場合も、ここでは見分けられない。
 * 控えた時もいまも保存先の参照を拒まれるときは、これまでどおり同じと見なす（その端末には、タブが共有する下書きも無い）
 */
export function matchLoginGeneration(
  captured: string | null,
): LoginGenerationMatch {
  if (captured === null) return "unknown";
  const current = readLoginGeneration();
  if (current === captured) return "same";
  if (current === UNREADABLE || captured === UNREADABLE) return "unknown";
  return "changed";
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
