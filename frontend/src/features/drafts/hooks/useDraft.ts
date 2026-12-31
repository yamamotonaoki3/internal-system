// 入力欄の下書き。マウントしたときに端末から復元し、入力のたびに同期して保存する。
// 利用者がわからない（userId なし）ときは読み書きしない。保存先が使えないとき（DraftStorageUnavailableError）だけ受け止め、
// 以後の書き込みを止めて unavailable で案内を出させる。それ以外の例外は投げ直す。
// 消す操作（空白だけの保存・discard）は、この欄が最後に書いた生の値（控え）が今も端末にある時だけ消す（#556 決まり1）。
// 同じ欄を別のタブで開き、後から保存された書きかけを消さないため。書く操作は今どおり無条件に上書きする（D2）。
import { useRef, useState } from "react";
import type { Mention } from "../../../../../shared/message-rules";
import { isBlankDraft } from "../draft-policy";
import {
  DraftStorageUnavailableError,
  openDraftStorage,
  readDraftEntry,
  removeDraftIfUnchanged,
  writeDraftRaw,
} from "../draft-storage";

type Loaded = {
  storage: Storage | null;
  initialBody: string;
  initialMentions: Mention[];
  /** 開いた時に読んだ生の値（控えの始まり）。無ければ null */
  initialRaw: string | null;
  unavailable: boolean;
};

function load(userId: string | undefined, scope: string): Loaded {
  if (userId === undefined)
    return {
      storage: null,
      initialBody: "",
      initialMentions: [],
      initialRaw: null,
      unavailable: false,
    };
  const storage = openDraftStorage();
  if (storage === null)
    return {
      storage: null,
      initialBody: "",
      initialMentions: [],
      initialRaw: null,
      unavailable: true,
    };
  try {
    const entry = readDraftEntry(storage, userId, scope, Date.now());
    return {
      storage,
      initialBody: entry?.content.body ?? "",
      initialMentions: entry?.content.mentions ?? [],
      initialRaw: entry?.raw ?? null,
      unavailable: false,
    };
  } catch (error) {
    if (error instanceof DraftStorageUnavailableError)
      return {
        storage: null,
        initialBody: "",
        initialMentions: [],
        initialRaw: null,
        unavailable: true,
      };
    throw error;
  }
}

export function useDraft(userId: string | undefined, scope: string) {
  const [loaded] = useState(() => load(userId, scope));
  // 描画したまま利用者が替わっても、前の利用者の本文を新しい利用者のキーに書かない
  const [mountedUserId] = useState(userId);
  const [unavailable, setUnavailable] = useState(loaded.unavailable);
  // 控え：この欄が最後に書いた生の値。描画に使わず、送信の応答の後など古い描画の関数からも最新を見るため ref に持つ
  const lastWrittenRaw = useRef(loaded.initialRaw);

  /** 控えと同じ時だけ消す。読み取りの例外で投げた時は控えを替えない（run が unavailable にする） */
  function removeIfUnchanged(storage: Storage, id: string) {
    removeDraftIfUnchanged(storage, id, scope, lastWrittenRaw.current);
    // 消せた時も、別のタブの値で消さなかった時も、この欄が書いた値はもう端末に無い
    lastWrittenRaw.current = null;
  }

  function run(
    operation: (storage: Storage, userId: string, now: number) => void,
  ) {
    if (
      loaded.storage === null ||
      userId === undefined ||
      userId !== mountedUserId
    )
      return;
    try {
      operation(loaded.storage, userId, Date.now());
    } catch (error) {
      if (!(error instanceof DraftStorageUnavailableError)) throw error;
      setUnavailable(true);
    }
  }

  return {
    /** 復元した本文（なければ空） */
    initialBody: loaded.initialBody,
    initialMentions: loaded.initialMentions,
    /** 保存できない環境（案内を出す） */
    unavailable,
    // 保存できなくなった後も、消す操作（空の本文・送信後の削除）は止めない。止めるのは書き込みだけ
    save: (body: string, mentions: readonly Mention[] = []) => {
      if (isBlankDraft(body)) {
        run(removeIfUnchanged);
        return;
      }
      if (unavailable) return;
      run((storage, id, now) => {
        // 控えを替えるのは setItem が成功した時だけ（失敗は例外で抜ける）
        lastWrittenRaw.current = writeDraftRaw(
          storage,
          id,
          scope,
          body,
          now,
          mentions,
        );
      });
    },
    discard: () => run(removeIfUnchanged),
  };
}
