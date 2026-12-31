// #501 C1-確認（PR-C 計画 4.3・4.4。重大3）：アーカイブの確認画面のための、書き込み中の人数の取得。
// 開いた時（描画した時）に1回、以後2秒ごと、タブが裏から表に戻った時、やり直しを押した時に取る。どれも同じ入口を通し、同時に1件まで。
// 前の要求が決着していなければ、その回は飛ばす（遅れた分をまとめて送らない）。
// 要求の番号は実際に送る直前に1から振り、発行と結果を、描画を待たずに購読へ知らせる（確認画面が、送る前の確定を止めるため）。
// 結果はサーバーのデータとして TanStack Query に置く。開いた回ごとにキーを分け、閉じた回の結果を開き直した回に使わない。
// 送る直前の確認（beforeSend）は、走っている1件を先に終え、新しい要求を必ず1件送る。待つ間と送っている間は、ほかの取得をしない。
// 確定1回ごとの状態（Confirmation）を1か所に持つ（コードレビュー1回目の重大1〜3）。押した時にセッションを控え、
// その確定の間に受けた拒否・本人の食い違い・画面の保護で失効させる。要求を出す前・各待ちの後と、送信を呼ぶのと同じ同期の処理の中（commit）で、
// 同じ確かめ（checkLive）を通す。控えは送信を呼ぶ瞬間まで残し、解放はその確定の鍵（押した回の中止の合図）でだけ行う（レビュー2回目の重大1）。
// 待っても直らない応答（形の違う応答・送信元の拒否・422）は、1回の応答につき1回だけブラウザの標準の報告（reportError）に渡し、
// 自動では取り直さない（計画書 88行）。止める理由は最後に決着した応答で決め、後の正しい応答で解ける。
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ZodError } from "zod";
import {
  isConflictError,
  isSessionUserMismatchError,
  type ApiError,
} from "../../../services/api-client";
import {
  getAccessLossReloadState,
  getPageRestoreState,
  isUserSwitchReloadRequested,
  subscribePageRestoreState,
} from "../../access-loss";
import {
  captureSession,
  isSameSession,
  useSignedInUserId,
  type SessionSnapshot,
} from "../../auth";
import {
  composerPresenceKeys,
  fetchComposerCount,
} from "../../composer-presence";
import type {
  ArchiveComposerCount,
  ArchiveComposerSubscribe,
} from "../components/ChannelArchiveDialog";
import { isApiError } from "../describe-error";

const POLL_INTERVAL_MS = 2_000;

type ComposerSuccess = Extract<ArchiveComposerCount, { status: "success" }>;
type ComposerFailure = Extract<ArchiveComposerCount, { status: "error" }>;
type ComposerResult = ComposerSuccess | ComposerFailure;
type Listener = Parameters<ArchiveComposerSubscribe>[0];
type Settled =
  | { seq: number; failed: false }
  | { seq: number; failed: true; cause: unknown };

/**
 * 確定1回（押してから送信を呼ぶまで）の状態。key は押した回の中止の合図（確認画面が渡す。解放と送信の確かめの照合に使う）、
 * session は押した時のセッション、signal は送る直前の確認に渡された中止の合図。
 * expired は、その確定の間に起きた失効の理由（拒否・本人の食い違いはその ApiError、保護・閉じたときは中止）
 */
type Confirmation = {
  key: AbortSignal | undefined;
  session: SessionSnapshot;
  signal?: AbortSignal | undefined;
  expired?: unknown;
};

/** 取得の失敗。描画と購読が同じ番号で見分けられるよう、その要求の結果を添える。元の失敗は cause に残す */
class ComposerCountError extends Error {
  constructor(
    readonly result: ComposerFailure,
    options: { cause: unknown },
  ) {
    super("書き込み中の人数を確認できませんでした", options);
    this.name = "ComposerCountError";
  }
}

/**
 * 届いた応答を反映しなかった（セッションが替わった・保護中に届いた）。描画には、この要求の前に反映した最後の結果を渡し、
 * 「取得中」のまま残さない（レビュー2回目の重大2）。最後の結果がなければ取得中のまま（次の取得を待つ）
 */
class DiscardedCountError extends Error {
  constructor(readonly last: ComposerResult | undefined) {
    super("書き込み中の人数の応答を反映しませんでした");
    this.name = "DiscardedCountError";
  }
}

/** 資格・対象・状態の拒否（計画 4.4）。待っても直らないので取得をやめ、各画面の確かめへ渡す */
function isDenied(error: unknown): error is ApiError {
  return (
    isApiError(error) &&
    ((error.status === 403 && error.code === "FORBIDDEN") ||
      error.status === 404 ||
      isConflictError(error))
  );
}

/** 本人を確かめられない（401・本人の食い違い）。後始末は共通の処理に任せ、この利用者としては取らない */
function isSessionLost(error: unknown) {
  return (
    isApiError(error) &&
    (error.status === 401 || isSessionUserMismatchError(error))
  );
}

/** 要求そのものの拒否（送信元の拒否・422。計画書 88行）。資格の喪失ではないので、各画面の確かめには渡さない */
function isRequestRejected(error: unknown): error is ApiError {
  return (
    isApiError(error) &&
    ((error.status === 403 && error.code === "FORBIDDEN_ORIGIN") ||
      error.status === 422)
  );
}

/** 送る直前の確認で、人数だけが分からない失敗（通信・時間切れ・5xx・規定外の応答）。送るのは止めない（本人回答⑤） */
function isOnlyCountUnknown(error: unknown) {
  if (error instanceof ZodError) return true;
  return isApiError(error) && (error.status === 0 || error.status >= 500);
}

/** 文書を保護している間（復元の確認中・資格の喪失による再読み込み待ち・利用者の切り替え中。計画書 86行） */
function isDocumentProtected() {
  return (
    getPageRestoreState() !== "idle" ||
    getAccessLossReloadState() !== "idle" ||
    isUserSwitchReloadRequested()
  );
}

const abortError = () => new DOMException("中止しました", "AbortError");

/** 約束と中止の合図のうち、先に決まったほうで決着する。決着したら聞き手を外す */
function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    void promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

// 開いた回の番号（キーに入れ、同じ QueryClient でも閉じた回の結果を使わない）
let openings = 0;

/**
 * 開いた回の取得の進み方。描画の外（取得・時計・購読・操作）からだけ読み書きする。
 * 描画のたびに作り直さないよう、部品の寿命のあいだ1つだけ持つ
 */
function createComposerPoller(
  channelId: string,
  queryClient: QueryClient,
  setIssuedSeq: (seq: number) => void,
) {
  let issued = 0;
  let latest: ArchiveComposerCount = {
    channelId,
    status: "loading",
    issuedSeq: 0,
  };
  let settled: Settled | undefined;
  // 最後に反映した結果（反映しなかった応答の後に、描画へ渡す）
  let lastResult: ComposerResult | undefined;
  let running: Promise<void> | undefined;
  let refetch: (() => Promise<unknown>) | undefined;
  let onDenied: ((error: ApiError) => void) | undefined;
  // 送る直前の確認から送り終わるまで（送信の失敗で resume するまで）、ほかの取得をしない
  let reserved = false;
  // 最後に決着した応答が、待っても直らないもの（拒否・本人の喪失・形の違う応答・要求の拒否）。やり直しと送る直前の確認だけが取る
  let halted = false;
  let open = false;
  // 押した確定のうち、まだ送り始めていないもの（1つまで）
  let confirmation: Confirmation | undefined;
  const listeners = new Set<Listener>();

  function publish(event: ArchiveComposerCount) {
    latest = event;
    for (const listener of [...listeners]) listener(event);
  }

  /** 未送信の確定を失効させる。最初の理由だけを残す */
  function expire(reason: unknown) {
    if (confirmation !== undefined && confirmation.expired === undefined)
      confirmation.expired = reason;
  }

  /**
   * 確定がまだ有効かの、ただ1つの確かめ。要求を出す前・各待ちの後・送信を呼ぶ同期の処理の中（commit）で通す。
   * 中止の合図（取り消し・入力の再開・読むだけへの切り替え）・閉じた・セッションの交代・保護のどれかなら失効させ、その理由を投げる
   */
  function checkLive(target: Confirmation, signal: AbortSignal | undefined) {
    if (target.expired === undefined) {
      if (signal?.aborted || !open || confirmation !== target)
        target.expired = abortError();
      else if (!isSameSession(queryClient, target.session))
        target.expired = abortError();
      else if (isDocumentProtected()) target.expired = abortError();
    }
    if (target.expired !== undefined) throw target.expired;
  }

  /** この要求の応答を反映してよいか（開いたまま・同じセッション・保護していない） */
  function reflectable(session: SessionSnapshot) {
    return (
      open && isSameSession(queryClient, session) && !isDocumentProtected()
    );
  }

  function settle(result: ComposerResult, cause?: unknown) {
    lastResult = result;
    settled =
      result.status === "success"
        ? { seq: result.seq, failed: false }
        : { seq: result.seq, failed: true, cause };
    publish(result);
    halted =
      isDenied(cause) ||
      isSessionLost(cause) ||
      cause instanceof ZodError ||
      isRequestRejected(cause);
    // 待っても直らない契約違反・要求の拒否は、1回の応答につき1回だけ記録する（本文は記録しない）
    if (cause instanceof ZodError) reportError(cause);
    if (isRequestRejected(cause))
      reportError(
        new Error(
          `書き込み中の人数の取得が拒否されました（${cause.status} ${cause.code}）`,
        ),
      );
    // 拒否・本人の食い違いは、未送信の確定を取り消す。拒否は、いつ起きても入口の確かめへ1回だけ渡す
    if (isDenied(cause) || isSessionLost(cause)) expire(cause);
    if (isDenied(cause)) onDenied?.(cause);
  }

  async function queryFn({
    signal,
  }: {
    signal: AbortSignal;
  }): Promise<ComposerSuccess> {
    issued += 1;
    const seq = issued;
    const session = captureSession(queryClient);
    setIssuedSeq(seq);
    publish({ channelId, status: "loading", issuedSeq: seq });
    let count: number;
    try {
      count = await fetchComposerCount(channelId, { signal });
    } catch (cause) {
      // 閉じた・外から取り消した要求は結果として扱わない（取り消しは TanStack Query が前の状態に戻す）。
      // セッションが替わった・保護中に届いた応答は反映せず、前に反映した結果へ戻す
      if (signal.aborted) throw cause;
      if (!reflectable(session)) throw new DiscardedCountError(lastResult);
      const result: ComposerFailure = {
        channelId,
        status: "error",
        seq,
        issuedSeq: seq,
        fetchedAt: Date.now(),
      };
      settle(result, cause);
      throw new ComposerCountError(result, { cause });
    }
    if (!reflectable(session)) throw new DiscardedCountError(lastResult);
    const result: ComposerSuccess = {
      channelId,
      status: "success",
      count,
      seq,
      issuedSeq: seq,
      fetchedAt: Date.now(),
    };
    settle(result);
    return result;
  }

  function request(): Promise<void> {
    const fetching = (refetch?.() ?? Promise.resolve()).then(() => undefined);
    running = fetching;
    void fetching.finally(() => {
      if (running === fetching) running = undefined;
    });
    return fetching;
  }

  function poll() {
    if (
      open &&
      running === undefined &&
      !reserved &&
      !halted &&
      !isDocumentProtected()
    )
      void request();
  }

  return {
    queryFn,
    setOnDenied: (handler: ((error: ApiError) => void) | undefined) => {
      onDenied = handler;
    },
    /** 開いた回の取得を始める。返した関数で閉じる（以後は取らず、遅い応答も知らせない） */
    open: (fetchNow: () => Promise<unknown>) => {
      refetch = fetchNow;
      open = true;
      // 登録し直した（開発時の二重の登録）とき、前の登録で取り消された要求が残っていれば、
      // その決着の後に、まだ何も得ていない場合だけすぐ取る（周期まで遅らせない。要求は重ねない）
      const leftover = running;
      poll();
      if (leftover !== undefined)
        void leftover.finally(() => {
          if (settled === undefined) poll();
        });
      const timer = setInterval(poll, POLL_INTERVAL_MS);
      let wasHidden = document.visibilityState === "hidden";
      const onVisibility = () => {
        if (document.visibilityState === "hidden") {
          wasHidden = true;
          return;
        }
        if (!wasHidden) return;
        wasHidden = false;
        poll();
      };
      document.addEventListener("visibilitychange", onVisibility);
      // 復元の確認に入ったら未送信の確定を失効させ、確かめが済んで外れたら通常の取得だけを戻す
      const stopRestoreWatch = subscribePageRestoreState(() => {
        if (isDocumentProtected()) expire(abortError());
        else poll();
      });
      return () => {
        open = false;
        expire(abortError());
        clearInterval(timer);
        document.removeEventListener("visibilitychange", onVisibility);
        stopRestoreWatch();
      };
    },
    /** 登録した時点の状態（発行済みの番号）を1回知らせ、以後は発行と結果を知らせる */
    subscribe: ((listener) => {
      listeners.add(listener);
      listener(latest);
      return () => {
        listeners.delete(listener);
      };
    }) satisfies ArchiveComposerSubscribe,
    /** 取得のやり直し。決着していない要求があれば何もしない（並行させない） */
    retry: () => {
      if (!open || running !== undefined || reserved || isDocumentProtected())
        return;
      void request();
    },
    /** 確定を押した（再認証の前）。押した回の中止の合図を鍵に、押した時のセッションを控え、送信を呼ぶまでの出来事で失効させる */
    begin: (key: AbortSignal) => {
      confirmation = { key, session: captureSession(queryClient) };
    },
    /**
     * 送る直前の確認。走っている1件を先に終え、新しい要求を必ず1件送り、その結果を購読へ知らせてから決着する。
     * 人数だけが分からない失敗なら送ってよい（成功で決着）。確定が失効していれば（拒否・本人の食い違いはその ApiError のまま）失敗で決着する。
     * 成功で決着した後も確定の控えは残し、送信を呼ぶ同期の処理の中の commit で最後に確かめる。
     * 成功で決着した後は、送り終わるまで（失敗なら resume まで）ほかの取得をしない
     */
    beforeSend: async (signal?: AbortSignal): Promise<void> => {
      reserved = true;
      // 押した時を知らない呼び出し（begin を呼ばない）・前の確認を終えた控えしかない時は、ここから新しい確定の間とする
      const target =
        confirmation !== undefined && confirmation.signal === undefined
          ? confirmation
          : (confirmation = {
              key: undefined,
              session: captureSession(queryClient),
            });
      target.signal = signal;
      try {
        if (running !== undefined) await untilAborted(running, signal);
        checkLive(target, signal);
        await untilAborted(request(), signal);
        checkLive(target, signal);
        const outcome = settled;
        // 自分の要求の結果がない（取り消された）なら、確かめられていないので送らない
        if (outcome === undefined || outcome.seq !== issued) throw abortError();
        if (outcome.failed && !isOnlyCountUnknown(outcome.cause))
          throw outcome.cause;
      } catch (error) {
        // 解放はこの確定のものだけ（後から押した確定の控えと予約は残す）
        if (confirmation === target) {
          confirmation = undefined;
          reserved = false;
        } else if (confirmation === undefined) reserved = false;
        throw error;
      }
    },
    /**
     * 送信を呼ぶのと同じ同期の処理の中で呼ぶ（確認画面の onSend）。鍵の確定に、送る直前の確認と同じ確かめ（checkLive）を通し、
     * 外れていれば理由を投げる（送らない）。通れば、この確定を送り始めたものとして控えを外す
     */
    commit: (key: AbortSignal) => {
      const target = confirmation;
      if (target === undefined || target.key !== key) throw abortError();
      checkLive(target, target.signal ?? key);
      confirmation = undefined;
    },
    /**
     * 送る処理が失敗した（送らなかったものを含む）。止める理由がなければ通常の取得に戻る。送り直しはしない。
     * 解放は、鍵の確定（または送り始めて控えを外した確定）のものだけ。後から押した確定があれば何もしない
     */
    resume: (key?: AbortSignal) => {
      if (
        key !== undefined &&
        confirmation !== undefined &&
        confirmation.key !== key
      )
        return;
      reserved = false;
      confirmation = undefined;
    },
  };
}

export function useArchiveComposers(
  channelId: string,
  options: { onDenied?: (error: ApiError) => void } = {},
) {
  const userId = useSignedInUserId();
  const queryClient = useQueryClient();
  const [opening] = useState(() => (openings += 1));
  const [issuedSeq, setIssuedSeq] = useState(0);
  const [poller] = useState(() =>
    createComposerPoller(channelId, queryClient, setIssuedSeq),
  );
  const { onDenied } = options;
  const query = useQuery({
    queryKey: composerPresenceKeys.count(userId ?? "", channelId, opening),
    queryFn: poller.queryFn,
    // 取得の時期は poller が決める（自動の取得・再試行・復帰待ちをしない）。閉じたら結果を捨てる
    enabled: false,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    networkMode: "always",
  });
  const { refetch } = query;

  useEffect(() => {
    poller.setOnDenied(onDenied);
  }, [poller, onDenied]);
  useEffect(() => {
    // 利用者が分からない間は取らない（前の利用者として取らない）
    if (userId === undefined) return;
    return poller.open(() => refetch({ cancelRefetch: false }));
  }, [poller, refetch, userId]);

  return {
    composers: composersOf(query, channelId, issuedSeq),
    subscribe: poller.subscribe,
    retry: poller.retry,
    begin: poller.begin,
    beforeSend: poller.beforeSend,
    commit: poller.commit,
    resume: poller.resume,
  };
}

/** 描画に渡す取得状態。取得中は発行済みの番号だけを渡し、失敗の後に残った前の成功を新しい結果として渡さない */
function composersOf(
  query: {
    isFetching: boolean;
    isError: boolean;
    error: unknown;
    data: ComposerSuccess | undefined;
  },
  channelId: string,
  issuedSeq: number,
): ArchiveComposerCount {
  if (!query.isFetching) {
    if (query.isError && query.error instanceof ComposerCountError)
      return query.error.result;
    // 反映しなかった応答の後は、前に反映した結果を渡す（「取得中」のまま残さない）
    if (query.isError && query.error instanceof DiscardedCountError)
      return query.error.last ?? { channelId, status: "loading", issuedSeq };
    if (!query.isError && query.data !== undefined) return query.data;
  }
  return { channelId, status: "loading", issuedSeq };
}
