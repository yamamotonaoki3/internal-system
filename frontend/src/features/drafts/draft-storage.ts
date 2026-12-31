// 下書きの保存・読み込み・消去（端末の Web Storage）。保存先と現在時刻は引数で受ける。
// 受け止める例外は「保存先が使えない」ことを表す SecurityError・QuotaExceededError だけ。画面側が案内を出せるよう DraftStorageUnavailableError に変えて投げる。それ以外は変えずに投げ直す。
import { z } from "zod";
import { mentionSchema, type Mention } from "../../../../shared/message-rules";
import {
  DRAFT_KEY_PREFIX,
  draftKey,
  isBlankDraft,
  isDraftExpired,
  roomDraftScope,
  roomThreadDraftScopePrefix,
  userDraftKeyPrefix,
} from "./draft-policy";

export class DraftStorageUnavailableError extends Error {
  constructor(cause: unknown) {
    super("下書きの保存先を使えません", { cause });
    this.name = "DraftStorageUnavailableError";
  }
}

const UNAVAILABLE_NAMES: readonly string[] = [
  "SecurityError",
  "QuotaExceededError",
];

function isUnavailable(error: unknown): error is DOMException {
  return (
    error instanceof DOMException && UNAVAILABLE_NAMES.includes(error.name)
  );
}

function guard<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (isUnavailable(error)) throw new DraftStorageUnavailableError(error);
    throw error;
  }
}

// 読むときに検証する。小数・負・無限大の日時は壊れた値
const storedDraftSchema = z.object({
  body: z.string(),
  mentions: z.array(mentionSchema).optional(),
  updatedAt: z.number().int().nonnegative(),
});

type StoredDraft = z.infer<typeof storedDraftSchema>;

/** 保存された文字列を下書きにする。JSON でない・形の違う値は null（壊れた値） */
function parseStored(raw: string): StoredDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // 壊れた値は呼び出し元がキーごと消す。JSON の構文エラー以外は想定外なので投げ直す
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  const result = storedDraftSchema.safeParse(parsed);
  return result.success ? result.data : null;
}

/** 保存先を開く。参照そのものが SecurityError のとき（Cookie の拒否など）は、保存先なし（null） */
export function openDraftStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch (error) {
    if (error instanceof DOMException && error.name === "SecurityError")
      return null;
    throw error;
  }
}

/** 先にキーを配列に集めてから使う（消しながら番号で数えると取りこぼす） */
function collectKeys(storage: Storage, prefix: string): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key !== null && key.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

type DraftContent = { body: string; mentions: Mention[] };

/**
 * 中身と、保存されていた生の値（JSON の文字列そのもの）を一度で読む（#556。入力欄の控えの始まりにする）。
 * 壊れた値・期限切れは消して null（控えは「無し」で始まる）
 */
export function readDraftEntry(
  storage: Storage,
  userId: string,
  scope: string,
  now: number,
): { raw: string; content: DraftContent } | null {
  return guard(() => {
    const key = draftKey(userId, scope);
    const raw = storage.getItem(key);
    if (raw === null) return null;
    const stored = parseStored(raw);
    if (stored === null || isDraftExpired(stored.updatedAt, now)) {
      storage.removeItem(key);
      return null;
    }
    return {
      raw,
      content: { body: stored.body, mentions: stored.mentions ?? [] },
    };
  });
}

export function readDraftContent(
  storage: Storage,
  userId: string,
  scope: string,
  now: number,
): DraftContent | null {
  return readDraftEntry(storage, userId, scope, now)?.content ?? null;
}

export function readDraft(
  storage: Storage,
  userId: string,
  scope: string,
  now: number,
): string | null {
  return readDraftContent(storage, userId, scope, now)?.body ?? null;
}

export function writeDraft(
  storage: Storage,
  userId: string,
  scope: string,
  body: string,
  now: number,
  mentions: readonly Mention[] = [],
): void {
  if (isBlankDraft(body)) {
    removeDraft(storage, userId, scope);
    return;
  }
  writeDraftRaw(storage, userId, scope, body, now, mentions);
}

/**
 * 空白でない本文を無条件に上書きし（D2 は今のまま）、書いた生の値を返す（#556。setItem が成功した時だけ戻る＝控えを替えてよい）。
 * 空白だけの本文の扱い（消す）は呼び出し元が決める
 */
export function writeDraftRaw(
  storage: Storage,
  userId: string,
  scope: string,
  body: string,
  now: number,
  mentions: readonly Mention[] = [],
): string {
  return guard(() => {
    const stored: StoredDraft = {
      body,
      updatedAt: now,
      ...(mentions.length > 0 ? { mentions: [...mentions] } : {}),
    };
    const raw = JSON.stringify(stored);
    storage.setItem(draftKey(userId, scope), raw);
    return raw;
  });
}

export function removeDraft(
  storage: Storage,
  userId: string,
  scope: string,
): void {
  guard(() => storage.removeItem(draftKey(userId, scope)));
}

/**
 * 1つのキーを、消す直前に読み直し、控えた生の値と同じ時だけ消す（#556 決まり1）。無い同士も同じとみなして removeItem を呼ぶ。
 * 消したら true、違う値（別のタブが後から保存した・既に無い）なら消さずに false。
 * 読み取り・消去の保存先の例外は DraftStorageUnavailableError に変える（読めなければ消さない）。それ以外は投げ直す。
 * 照合と消去をこの1か所に置くため、完全なキーを受ける。今は removeDraftIfUnchanged からだけ呼ぶ（#551 の消し方に使うことは前提にしない）
 */
function removeKeyIfUnchanged(
  storage: Storage,
  key: string,
  expectedRaw: string | null,
): boolean {
  return guard(() => {
    if (storage.getItem(key) !== expectedRaw) return false;
    storage.removeItem(key);
    return true;
  });
}

/** 入力欄の下書き（利用者と scope で決まるキー）を、控えと同じ時だけ消す（#556 決まり1） */
export function removeDraftIfUnchanged(
  storage: Storage,
  userId: string,
  scope: string,
  expectedRaw: string | null,
): boolean {
  return removeKeyIfUnchanged(storage, draftKey(userId, scope), expectedRaw);
}

export function removeUserDrafts(storage: Storage, userId: string): void {
  guard(() => {
    for (const key of collectKeys(storage, userDraftKeyPrefix(userId)))
      storage.removeItem(key);
  });
}

/** その利用者の、その部屋の下書き（部屋への投稿の1件と、その部屋のスレッドの返信すべて）だけを消す（#340・C-207） */
export function removeRoomDrafts(
  storage: Storage,
  userId: string,
  roomId: string,
): void {
  guard(() => {
    const threadKeys = collectKeys(
      storage,
      draftKey(userId, roomThreadDraftScopePrefix(roomId)),
    );
    storage.removeItem(draftKey(userId, roomDraftScope(roomId)));
    for (const key of threadKeys) storage.removeItem(key);
  });
}

/** 全利用者の、期限切れ・壊れた値の下書きを消す。期限内と、接頭辞の違うキーは触らない */
export function purgeExpiredDrafts(storage: Storage, now: number): void {
  guard(() => {
    for (const key of collectKeys(storage, DRAFT_KEY_PREFIX)) {
      const raw = storage.getItem(key);
      if (raw === null) continue;
      const stored = parseStored(raw);
      if (stored === null || isDraftExpired(stored.updatedAt, now))
        storage.removeItem(key);
    }
  });
}

/**
 * アプリを開いたときの掃除。保存先が使えないときは起動を止めない。
 * 使えないなら入力欄の読み書きでも同じ例外になり、そこで案内が出る。期限切れは読むときにも消す。
 */
export function purgeExpiredDraftsOnStartup(
  storage: Storage | null,
  now: number,
): void {
  if (storage === null) return;
  try {
    purgeExpiredDrafts(storage, now);
  } catch (error) {
    if (error instanceof DraftStorageUnavailableError) return;
    throw error;
  }
}
