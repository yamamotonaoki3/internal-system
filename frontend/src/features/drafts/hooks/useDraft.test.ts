// #239 AC-1・AC-2・AC-4（1-1 AC-4・C-82）：入力欄の下書きのフック useDraft(userId, scope) の、保存先が使えないときと利用者が替わったときの扱い。
// 契約（計画 plan-239 と改訂1〜5）：
//   マウントしたときに端末から復元し（initialBody）、save(body) で同期して保存し、discard() で消す。
//   利用者がわからない（userId なし）ときは、読みも書きもせず、保存できない案内（unavailable）も出さない。
//   保存先が使えない（SecurityError・QuotaExceededError）ときだけ受け止め、unavailable にして以後の書き込みを止める。
//   ただし消す操作（空白だけの本文の保存・discard）は止めない。それ以外の例外は受け止めずに投げ直す（エラーをもみ消さない）。
//   描画したまま利用者が替わったら（マウント時と違う userId・userId なし）、前の利用者の本文を新しい利用者のキーに書かない。
// キーの形は "internal-system:draft:v1:<userId>:room:<roomId>"。期待値は本番の定義から作らず、下で独立に書く。データは架空。
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDraft } from "./useDraft";

const USER_A = "01JTESTUSER00000000000UA01";
const USER_B = "01JTESTUSER00000000000UB01";
const ROOM = "01JTESTROOM00000000000UD01";
const SCOPE = `room:${ROOM}`;
const keyOf = (userId: string) =>
  `internal-system:draft:v1:${userId}:room:${ROOM}`;
const putDraft = (userId: string, body: string) =>
  window.localStorage.setItem(
    keyOf(userId),
    JSON.stringify({ body, updatedAt: Date.now() }),
  );
const savedBody = (userId: string): string | null => {
  const raw = window.localStorage.getItem(keyOf(userId));
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && "body" in parsed
    ? String(parsed.body)
    : null;
};

const securityError = () => new DOMException("使えません", "SecurityError");
const quotaError = () =>
  new DOMException("容量を超えました", "QuotaExceededError");

const original = Object.getOwnPropertyDescriptor(window, "localStorage");
function denyStorageAccess() {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      throw securityError();
    },
  });
}

afterEach(() => {
  if (original !== undefined)
    Object.defineProperty(window, "localStorage", original);
  vi.restoreAllMocks();
});

type Props = { userId: string | undefined };

function renderDraft(userId: string | undefined) {
  return renderHook(({ userId: id }: Props) => useDraft(id, SCOPE), {
    initialProps: { userId },
  });
}

describe("#239 AC-1 保存先が使えないとき（useDraft）", () => {
  it("#239 AC-1: 読み込み（getItem）が SecurityError なら、復元せずに空で始め、保存できない案内（unavailable）を出す", () => {
    putDraft(USER_A, "[E2E_TEST]読めない下書き");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw securityError();
    });
    const { result } = renderDraft(USER_A);
    expect(result.current.initialBody).toBe("");
    expect(result.current.unavailable).toBe(true);
  });

  it("#239 AC-1: 読み込みが保存先の例外で失敗した後は、空白でない本文を書かず、保存・消す操作で例外も出さない", () => {
    putDraft(USER_A, "[E2E_TEST]読めない下書き");
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw quotaError();
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderDraft(USER_A);
    expect(result.current.unavailable).toBe(true);
    expect(() => {
      act(() => result.current.save("[E2E_TEST]書けない"));
      act(() => result.current.save("   "));
      act(() => result.current.discard());
    }).not.toThrow();
    expect(setItem).not.toHaveBeenCalled();
    expect(result.current.unavailable).toBe(true);
  });

  it("#239 AC-1: 読み込みが保存先の例外でない失敗（想定外の例外）なら、受け止めずに投げ直す", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new TypeError("[E2E_TEST]想定外の失敗");
    });
    expect(() => renderDraft(USER_A)).toThrow("[E2E_TEST]想定外の失敗");
  });

  it("#239 AC-1: localStorage の参照が SecurityError のときに、空白だけの本文の保存・消す操作をしても、例外を出さない", () => {
    denyStorageAccess();
    const { result } = renderDraft(USER_A);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.initialBody).toBe("");
    expect(() => {
      act(() => result.current.save(""));
      act(() => result.current.save(" \n "));
      act(() => result.current.discard());
    }).not.toThrow();
    expect(result.current.unavailable).toBe(true);
  });

  it("#239 AC-1: 書き込みが一度 QuotaExceededError になったら、その後に保存先が空いても、空白でない本文は書かない（書き込みを止める）", () => {
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementationOnce(() => {
        throw quotaError();
      });
    const { result } = renderDraft(USER_A);
    expect(result.current.unavailable).toBe(false);
    act(() => result.current.save("[E2E_TEST]満杯"));
    expect(result.current.unavailable).toBe(true);
    act(() => result.current.save("[E2E_TEST]満杯の後"));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(savedBody(USER_A)).toBeNull();
  });

  it("#239 AC-4: 書き込みを止めた後でも、空白だけの本文の保存で、前に保存できていた下書きを消す", () => {
    putDraft(USER_A, "[E2E_TEST]前の下書き");
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw quotaError();
    });
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]満杯"));
    expect(result.current.unavailable).toBe(true);
    expect(savedBody(USER_A)).toBe("[E2E_TEST]前の下書き");
    act(() => result.current.save("  "));
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
  });

  it("#239 AC-1: 書き込みが保存先の例外でない失敗（想定外の例外）なら、受け止めずに投げ直し、保存できない案内にもしない", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new TypeError("[E2E_TEST]想定外の書き込みの失敗");
    });
    const { result } = renderDraft(USER_A);
    expect(() => result.current.save("[E2E_TEST]本文")).toThrow(
      "[E2E_TEST]想定外の書き込みの失敗",
    );
    expect(result.current.unavailable).toBe(false);
  });

  it("#239 AC-4: 消す操作（discard）が保存先の例外でない失敗なら、受け止めずに投げ直す", () => {
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new TypeError("[E2E_TEST]想定外の消去の失敗");
    });
    const { result } = renderDraft(USER_A);
    expect(() => result.current.discard()).toThrow(
      "[E2E_TEST]想定外の消去の失敗",
    );
  });
});

describe("#239 AC-2 利用者がわからない・替わったとき（useDraft）", () => {
  it("#239 AC-2: userId がないときは、端末を読まず（復元しない）、書かず、保存できない案内も出さない", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const { result } = renderDraft(undefined);
    expect(result.current.initialBody).toBe("");
    expect(result.current.unavailable).toBe(false);
    act(() => result.current.save("[E2E_TEST]誰のでもない"));
    act(() => result.current.save(""));
    act(() => result.current.discard());
    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
  });

  it("#239 AC-2: userId がないときは、localStorage の参照が SecurityError でも、保存できない案内を出さない", () => {
    denyStorageAccess();
    const { result } = renderDraft(undefined);
    expect(result.current.unavailable).toBe(false);
    expect(result.current.initialBody).toBe("");
  });

  it("#239 AC-2: 描画したまま利用者が A→B に替わったら、A の本文を B のキーに書かず、A の下書きも変えない", () => {
    putDraft(USER_A, "[E2E_TEST]Aの下書き");
    const { result, rerender } = renderDraft(USER_A);
    expect(result.current.initialBody).toBe("[E2E_TEST]Aの下書き");
    rerender({ userId: USER_B });
    act(() => result.current.save("[E2E_TEST]Aが書いた続き"));
    expect(window.localStorage.getItem(keyOf(USER_B))).toBeNull();
    expect(savedBody(USER_A)).toBe("[E2E_TEST]Aの下書き");
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe("[E2E_TEST]Aの下書き");
  });

  it("#239 AC-2: 描画したまま利用者がわからなくなったら（A→なし）、書き込みも消去もしない", () => {
    putDraft(USER_A, "[E2E_TEST]Aの下書き");
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const { result, rerender } = renderDraft(USER_A);
    rerender({ userId: undefined });
    act(() => result.current.save("[E2E_TEST]続き"));
    act(() => result.current.save(""));
    act(() => result.current.discard());
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    expect(savedBody(USER_A)).toBe("[E2E_TEST]Aの下書き");
  });

  it("#239 AC-1: 同じ利用者のままなら、保存・空白で消す・discard で消す、がそのキーに対して働く", () => {
    const { result, rerender } = renderDraft(USER_A);
    rerender({ userId: USER_A });
    act(() => result.current.save("[E2E_TEST]本文"));
    expect(savedBody(USER_A)).toBe("[E2E_TEST]本文");
    act(() => result.current.save(" "));
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
    act(() => result.current.save("[E2E_TEST]もう一度"));
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
  });
});

// #556（計画 第3版 第2節 決まり1）：useDraft は「控え」（この欄が最後に書いた生の値。開いた時に読んだ生の値で始め、無ければ無し）を持つ。
// 消す操作（空白だけの保存・discard）は、直前に今の値を読み、控えと同じ時だけ消す。違えば（別のタブが後から保存した）消さない。
// 控えを替えるのは setItem が実際に成功した時だけ（保存の失敗・書き込みを止めた後の早い戻りでは替えない）。消した後は控えを無しにする。
// 消す直前の読み取りが保存先の例外なら、消さずに unavailable にする（以後、開き直すまで空白でない本文を書かない。軽微2）。想定外の例外は投げ直す。
// 別のタブの保存は、端末の値を直接書き換えて見立てる（putDraft。本文が違うので生の値も違う）。データは架空。
describe("#556 決まり1 控えと同じ時だけ消す（useDraft）", () => {
  const OTHER_TAB = "[E2E_TEST]556別のタブの書きかけ";

  it("#556 D4: 開いた時に復元した値のまま discard すると消える（今と同じ。対照）", () => {
    putDraft(USER_A, "[E2E_TEST]556復元した値");
    const { result } = renderDraft(USER_A);
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
  });

  it("#556 D4: 開いた後に別のタブが保存した値は、discard で消さない（控えは開いた時の値）", () => {
    putDraft(USER_A, "[E2E_TEST]556復元した値");
    const { result } = renderDraft(USER_A);
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 D4: 何も無い所で開き、別のタブが保存した値は、discard で消さない（控えは無し）", () => {
    const { result } = renderDraft(USER_A);
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 D1: 自分で保存した値のまま discard すると消える（今と同じ。対照）", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
  });

  it("#556 D1: 自分で保存した後に別のタブが保存した値は、discard で消さない（控えは保存に成功した値）", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 D3: 自分で保存した後に別のタブが保存した値は、空白だけの保存（1回で空にする）で消さない", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.save(""));
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 D3: 空にして消した後は控えが無しになり、その後に別のタブが保存した値を、もう一度の空・discard で消さない", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    act(() => result.current.save(""));
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.save(" "));
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 決まり1・軽微4: 空にして消した後に、自分が書いたのと同じ生の値が置き直されても、もう一度の discard で消さない（控えは無し）", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    const writtenRaw = window.localStorage.getItem(keyOf(USER_A));
    expect(writtenRaw).not.toBeNull();
    act(() => result.current.save(""));
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
    // 別のタブが、時刻まで同じ生の値を置き直す
    window.localStorage.setItem(keyOf(USER_A), writtenRaw ?? "");
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBe(writtenRaw);
  });

  it("#556 決まり1・軽微4: 値が違って消さなかった後に、自分が書いたのと同じ生の値が置き直されても、もう一度の discard で消さない（控えは無し）", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556自分の本文"));
    const writtenRaw = window.localStorage.getItem(keyOf(USER_A));
    expect(writtenRaw).not.toBeNull();
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.discard());
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
    // 別のタブが、時刻まで同じ生の値を置き直す
    window.localStorage.setItem(keyOf(USER_A), writtenRaw ?? "");
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBe(writtenRaw);
  });

  it("#556 決まり1: 書き込みが一度 QuotaExceededError になっても控えは替えず、前に保存できていた値は discard で消える（対照）", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556保存できた本文"));
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw quotaError();
    });
    act(() => result.current.save("[E2E_TEST]556保存できた本文の続き"));
    expect(result.current.unavailable).toBe(true);
    // 書き込みを止めた後の早い戻りでも、控えは替えない
    act(() => result.current.save("[E2E_TEST]556止めた後の本文"));
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556保存できた本文");
    act(() => result.current.discard());
    expect(window.localStorage.getItem(keyOf(USER_A))).toBeNull();
  });

  it("#556 決まり1: 書き込みが QuotaExceededError になった後に別のタブが保存した値は、空白だけの保存で消さない", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556保存できた本文"));
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      throw quotaError();
    });
    act(() => result.current.save("[E2E_TEST]556保存できた本文の続き"));
    expect(result.current.unavailable).toBe(true);
    putDraft(USER_A, OTHER_TAB);
    act(() => result.current.save(""));
    expect(savedBody(USER_A)).toBe(OTHER_TAB);
  });

  it("#556 F6a・軽微2: 消す直前の読み取りだけが一度 SecurityError なら、消さずに保存できない案内にし、保存先が戻っても開き直すまで次の本文を書かない", () => {
    const { result, unmount } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556読めない時の本文"));
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw securityError();
    });
    act(() => result.current.discard());
    expect(result.current.unavailable).toBe(true);
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556読めない時の本文");
    // 保存先は戻ったが、同じ欄では次の本文を保存しない（案内は続く）
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    act(() => result.current.save("[E2E_TEST]556次に書く本文"));
    expect(setItem).not.toHaveBeenCalled();
    expect(result.current.unavailable).toBe(true);
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556読めない時の本文");
    unmount();
    // 開き直すと、また保存できる
    const reopened = renderDraft(USER_A);
    expect(reopened.result.current.unavailable).toBe(false);
    act(() => reopened.result.current.save("[E2E_TEST]556開き直した後"));
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556開き直した後");
  });

  it("#556 F6a: 空白だけの保存の直前の読み取りが QuotaExceededError でも、消さずに案内を出す", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556読めない時の本文"));
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw quotaError();
    });
    act(() => result.current.save(""));
    expect(result.current.unavailable).toBe(true);
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556読めない時の本文");
  });

  it("#556 決まり1: 消す直前の読み取りが想定外の例外なら、受け止めずに投げ直し、消さない", () => {
    const { result } = renderDraft(USER_A);
    act(() => result.current.save("[E2E_TEST]556本文"));
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
      throw new TypeError("[E2E_TEST]556想定外の読み取り");
    });
    expect(() => result.current.discard()).toThrow(
      "[E2E_TEST]556想定外の読み取り",
    );
    expect(savedBody(USER_A)).toBe("[E2E_TEST]556本文");
    expect(result.current.unavailable).toBe(false);
  });

  it("#556 軽微1（利用者の交代）: 替わる前の関数を持ったまま A→B に替わり、その関数で保存・空・discard をしても、B のキーの値は変わらない", () => {
    putDraft(USER_A, "[E2E_TEST]556Aの下書き");
    const { result, rerender } = renderDraft(USER_A);
    const before = result.current;
    rerender({ userId: USER_B });
    putDraft(USER_B, "[E2E_TEST]556Bが別の欄で書いた値");
    const bRaw = window.localStorage.getItem(keyOf(USER_B));
    act(() => before.save("[E2E_TEST]556Aの続き"));
    act(() => before.save(""));
    act(() => before.discard());
    expect(window.localStorage.getItem(keyOf(USER_B))).toBe(bRaw);
  });
});

// 宛先の初期値（設計書 drafts.md・messages.md：復元するのは端末の本文と宛先。なければ空。本文が空の投稿は宛先なしでしか保存できない）
describe("#556 変異検査の後の追加 復元できない時の宛先の初期値（useDraft）", () => {
  const MENTION_BODY = "@testuser_556";
  /** 宛先つきの下書きを端末に置く（読めた時には宛先を復元する値） */
  const putMentionDraft = (userId: string) =>
    window.localStorage.setItem(
      keyOf(userId),
      JSON.stringify({
        body: MENTION_BODY,
        mentions: [
          {
            userId: "01JTESTACCT000000000556M01",
            start: 0,
            end: MENTION_BODY.length,
          },
        ],
        updatedAt: Date.now(),
      }),
    );

  it("#556 案2(a): 端末に下書きが無ければ、宛先の初期値は空", () => {
    const { result } = renderDraft(USER_A);
    expect(result.current.initialBody).toBe("");
    expect(result.current.initialMentions).toEqual([]);
  });

  it("#556 案2(b): 利用者がわからない（userId なし）時は、端末に宛先つきの下書きがあっても、宛先の初期値は空", () => {
    putMentionDraft(USER_A);
    const { result } = renderDraft(undefined);
    expect(result.current.initialMentions).toEqual([]);
  });

  it("#556 案2(c): localStorage の参照が SecurityError（保存先なし）の時は、宛先の初期値は空", () => {
    denyStorageAccess();
    const { result } = renderDraft(USER_A);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.initialMentions).toEqual([]);
  });

  it("#556 案2(d): 読み込み（getItem）が SecurityError の時は、端末に宛先つきの下書きがあっても、宛先の初期値は空", () => {
    putMentionDraft(USER_A);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw securityError();
    });
    const { result } = renderDraft(USER_A);
    expect(result.current.unavailable).toBe(true);
    expect(result.current.initialMentions).toEqual([]);
  });

  it("#556 案2（対照）: 端末に宛先つきの下書きがあり読めれば、宛先も復元する", () => {
    putMentionDraft(USER_A);
    const { result } = renderDraft(USER_A);
    expect(result.current.initialBody).toBe(MENTION_BODY);
    expect(result.current.initialMentions).toEqual([
      {
        userId: "01JTESTACCT000000000556M01",
        start: 0,
        end: MENTION_BODY.length,
      },
    ]);
  });
});
