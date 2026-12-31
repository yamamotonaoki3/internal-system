// ログインの世代（#151 レビュー4回目 R3）。同じ利用者が別のタブでログインし直しても、元のタブの QueryClient・セッションの Query は作り直されず、
// 利用者 ID も同じなので、セッションの Query と利用者 ID だけでは、前のセッションで始めた操作の結果を見分けられない。
// そこで、ログインが成功するたびに、同じ端末のタブが共有する保存先（localStorage）へ新しい世代を書き、
// 操作を始めたときの世代と、戻せない処理（下書きの消去など）の直前の世代を比べる。
// 世代は乱数で、セッションのトークン・ID とは関係がない（読まれても認証には使えない。画面に出してよい値）。
// 保存先を読めないときの世代は UNREADABLE で、照合では見分けられない（unknown）として扱う（下書きを消さずに知らせる。質問48・#151 静的レビュー 重大2）。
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
 * 控えた時もいまも参照を拒まれるときも見分けられない（拒まれ続ける保証はなく、消す時に回復していれば消せてしまう。#151 静的レビュー 重大2）
 */
export function matchLoginGeneration(
  captured: string | null,
): LoginGenerationMatch {
  if (captured === null || captured === UNREADABLE) return "unknown";
  return compareLoginGeneration(captured, readLoginGeneration());
}

/**
 * 控えた世代と、既に読んだいまの世代を照らす（保存先は読まない）。1つの判定の中で世代を二度読まず、同じ読取結果で
 * 同じ・別・見分けられないを決めるため（#551 回答71。1回目だけ読めない・2回目だけ例外になる順で答えが割れないように）
 */
export function compareLoginGeneration(
  captured: string | null,
  current: string | null,
): LoginGenerationMatch {
  if (captured === null || captured === UNREADABLE) return "unknown";
  if (current === UNREADABLE) return "unknown";
  return current === captured ? "same" : "changed";
}

/**
 * 控えた2つの世代が、別のログインのものと分かるか（保存先は読まない。控えた値だけで決まるので、読み出しの成否で答えが変わらない）。
 * どちらかが控え無し・読めなかった値なら、分からない（偽）
 */
export function isOtherLogin(a: string | null, b: string | null): boolean {
  return (
    a !== null && b !== null && a !== UNREADABLE && b !== UNREADABLE && a !== b
  );
}

/** このタブのログインで、前の世代を消せなかった（下書きを書く前に、もう一度新しくする。#151 静的レビュー 重大2） */
let renewPending = false;

/**
 * ログインが成功したときに呼ぶ：新しい世代を書く。書けなくても、ログインは進める（主の処理を止めない）。
 * 先に消してから書く：書けない場合も、前の世代とは違う値（記録なし）になり、前のセッションの操作を見分けられる。失敗は標準の報告に渡す。
 * 前の世代を消すこと自体が拒まれたら、前の世代が残り、ほかのタブの前のセッションの操作を見分けられないので、
 * このタブが下書きを書く前に、もう一度新しくする（renewLoginGenerationIfPending）
 */
export function renewLoginGeneration(): void {
  try {
    window.localStorage.removeItem(LOGIN_GENERATION_KEY);
  } catch (error) {
    renewPending = true;
    reportError(error);
    return;
  }
  renewPending = false;
  try {
    window.localStorage.setItem(LOGIN_GENERATION_KEY, newGeneration());
  } catch (error) {
    reportError(error);
  }
}

/**
 * 下書きを書く前に呼ぶ（main.tsx が、下書きの書き込みの前の確かめとして登録する）。このタブのログインで前の世代を消せなかったなら、
 * もう一度新しくする：新しいセッションの下書きは、新しい世代の後にしか書かれない、を保つため。まだ消せなければ、失敗を報告して書き込みは進める
 */
export function renewLoginGenerationIfPending(): void {
  if (renewPending) renewLoginGeneration();
}
