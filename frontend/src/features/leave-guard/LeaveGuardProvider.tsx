// 画面を離れる前の確認の提供元。ルーターの入口（main.tsx）で、ルートの要素を包む。
// ブロッカー（useBlocker）はルーター1つにつき1つしか持てないため、ここで1つだけ持ち、登録された見張りのどれかに変更があれば止める。
// 確認の待ちは「離脱の確認（ブロッカーが止めた遷移）」と「ログアウトの確認」のどちらか1つだけで、ダイアログも1つだけ描く。
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  createPath,
  UNSAFE_DataRouterContext,
  useBlocker,
  useLocation,
  type Blocker,
  type BlockerFunction,
  type Location,
} from "react-router";
import { isAuthLoginTransition } from "../auth/login-transition";
import { LeaveConfirmDialog } from "./components/LeaveConfirmDialog";
import {
  LeaveGuardContext,
  type ConfirmLeaveOptions,
  type Guard,
  type LeaveGuardContextValue,
} from "./leave-guard-context";

// 戻す先が文書から外れた・見えなくなった（スマホ幅のドロワーが閉じたなど）ときは、フォーカスが body に落ちるので使わない。
// checkVisibility がない環境（jsdom）では判定できないため、見えているとみなす
function isFocusable(target: Element | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (!target.isConnected || target === document.body) return false;
  return "checkVisibility" in target ? target.checkVisibility() : true;
}

type ConfirmationWait = {
  resolve: (leave: boolean) => void;
  locationKey: string;
  focus?: () => void;
};

type QueryNavigationOpener = {
  originKey: string;
  destination: string;
  element: HTMLElement;
};

type Blocked = Extract<Blocker, { state: "blocked" }>;
type StopReason =
  | { kind: "busy" }
  | { kind: "dirty"; guards: Set<Guard>; opener: Element | null };

function createStopReasons() {
  const decisions = new WeakMap<Blocked, StopReason>();
  let pending: { destinationKey: string; reason: StopReason } | null = null;
  return {
    decide(destinationKey: string, reason: StopReason) {
      pending = { destinationKey, reason };
    },
    capture(blocker: Blocker) {
      if (blocker.state !== "blocked" || pending === null) return;
      if (blocker.location.key !== pending.destinationKey) return;
      decisions.set(blocker, pending.reason);
      pending = null;
    },
    get(blocker: Blocker) {
      return blocker.state === "blocked" ? decisions.get(blocker) : undefined;
    },
  };
}

const isDirtyGuard = (guard: Guard) => guard.isDirty !== false;
const isBusyGuard = (guard: Guard) => guard.busy?.() === true;

// ブラウザの履歴の今の項目のキー。ルーターは遷移の完了のとき、描画の反映（startTransition）より先に履歴を更新する。
// memory router（jsdom のテスト）では window.history.state が使えないので undefined になる
function currentHistoryKey(): string | undefined {
  const state: unknown = window.history.state;
  if (typeof state !== "object" || state === null || !("key" in state))
    return undefined;
  return typeof state.key === "string" ? state.key : undefined;
}

export function LeaveGuardProvider({ children }: { children: ReactNode }) {
  const guards = useRef(new Set<Guard>());
  const [dirtyGuards, setDirtyGuards] = useState<ReadonlySet<Guard>>(
    () => new Set(),
  );
  const [stopReasons] = useState(createStopReasons);
  const router = useContext(UNSAFE_DataRouterContext)?.router;
  const location = useLocation();
  const logoutWait = useRef<ConfirmationWait | null>(null);
  const [logoutWaiting, setLogoutWaiting] = useState(false);
  const queryNavigationOpener = useRef<QueryNavigationOpener | null>(null);
  const afterClose = useRef<(() => void) | null>(null);
  // proceed・reset を呼んだ後、描画に反映されるまでの間は、もう一度呼ばない（素早い2回押し）
  // 処理した blocker のオブジェクト。新しい blocked は別のオブジェクトなので、印に引きずられない
  const settledBlocker = useRef<Blocker | null>(null);

  const shouldBlock = useCallback<BlockerFunction>(
    (transition) => {
      if (isAuthLoginTransition(transition)) return false;
      const { currentLocation, nextLocation } = transition;
      const registered = [...guards.current];
      if (registered.some(isBusyGuard)) {
        // 試行が終わって見張りが外れても、この移動は取り消す。
        stopReasons.decide(nextLocation.key, { kind: "busy" });
        queryNavigationOpener.current = null;
        return true;
      }
      const dirty = registered.filter(isDirtyGuard);
      const from = new URLSearchParams(currentLocation.search);
      const to = new URLSearchParams(nextLocation.search);
      const targets = new Set(
        currentLocation.pathname !== nextLocation.pathname
          ? dirty
          : dirty.filter(
              ({ searchParam }) =>
                searchParam !== undefined &&
                from.get(searchParam) !== to.get(searchParam),
            ),
      );
      if (targets.size === 0) return false;
      queryNavigationOpener.current = null;
      stopReasons.decide(nextLocation.key, {
        kind: "dirty",
        guards: targets,
        opener: document.activeElement,
      });
      return true;
    },
    [stopReasons],
  );
  // 各遷移の判断を、ルーターが作る個別の blocker に描画より先に結び付ける。
  // 履歴の同じ項目へ戻る操作を繰り返すと、移動先のキーだけでは遷移を区別できない。
  useLayoutEffect(
    () =>
      router?.subscribe(({ blockers }) => {
        for (const stopped of blockers.values()) stopReasons.capture(stopped);
      }),
    [router, stopReasons],
  );
  const blocker = useBlocker(shouldBlock);
  const stopReason = stopReasons.get(blocker);
  const hasBlockedChanges =
    stopReason?.kind === "dirty" &&
    [...stopReason.guards].some((guard) => dirtyGuards.has(guard));

  const blockerRef = useRef(blocker);
  const locationKeyRef = useRef(location.key);
  useEffect(() => {
    blockerRef.current = blocker;
    locationKeyRef.current = location.key;
  });

  // blocked の blocker にだけ proceed・reset を呼ぶ（unblocked・proceeding に呼ぶと React Router が例外を投げる）。
  // 描画は遅れることがあるので、描画した状態だけでなく履歴のキーでも、ルーターがまだ止めたままかを確かめる。
  // 止めている間の履歴は、描画中の場所（location.key）にある。別の遷移（401 の /login など）が済んでいれば、履歴のキーが変わる。
  // 戻る（POP）で止めた直後は、ルーターが履歴を元の位置へ戻すまで、履歴が戻り先（blocker.location.key）にある。
  // ルーターはその間も blocked なので、これも許す。push で止めたときの blocker.location.key は履歴にないキーで、401 の /login のキーとも違うため、競合の防止は保たれる。
  // memory router ではブラウザの履歴キーを照合せず、描画とルーターの現在の blocker を照合する
  const canSettleBlocker = useCallback(
    (expected: Blocker): Blocked | null => {
      const latest = blockerRef.current;
      if (
        latest !== expected ||
        latest.state !== "blocked" ||
        latest === settledBlocker.current ||
        ![...(router?.state.blockers.values() ?? [])].includes(latest)
      ) {
        return null;
      }
      const key = currentHistoryKey();
      if (
        key !== undefined &&
        key !== locationKeyRef.current &&
        key !== latest.location.key
      )
        return null;
      return latest;
    },
    [router],
  );

  const focusFirstGuard = useCallback(
    () => [...guards.current].find(isDirtyGuard)?.focus(),
    [],
  );

  // 確認を閉じた後、遷移を始めた要素（なければ入力欄）へフォーカスを戻すよう予約する
  const restoreFocusToOpener = useCallback(
    (target: Element | null) => {
      afterClose.current = () => {
        if (isFocusable(target)) target.focus();
        else focusFirstGuard();
      };
    },
    [focusFirstGuard],
  );

  const settleBlocker = useCallback(
    (expected: Blocker, action: "proceed" | "reset" | "discard") => {
      const latest = canSettleBlocker(expected);
      if (latest === null) return false;
      settledBlocker.current = latest;
      const reason = stopReasons.get(latest);
      if (action === "reset" || reason?.kind !== "dirty") {
        latest.reset();
        return true;
      }
      const queryChanged =
        latest.location.pathname === location.pathname &&
        latest.location.search !== location.search;
      const target = reason.opener;
      if (queryChanged && isFocusable(target)) {
        // PUSH の再開時はルーターが新しいキーを作るので、移動先の URL で照合する。
        queryNavigationOpener.current = {
          originKey: location.key,
          destination: createPath(latest.location),
          element: target,
        };
      }
      if (action === "discard") {
        for (const guard of reason.guards)
          if (guards.current.has(guard)) guard.discard();
      }
      latest.proceed();
      // 同じ画面内の移動では、移動先が決めた初期フォーカスを保つ。
      if (action === "proceed" && !queryChanged) restoreFocusToOpener(target);
      return true;
    },
    [
      canSettleBlocker,
      stopReasons,
      location.key,
      location.pathname,
      location.search,
      restoreFocusToOpener,
    ],
  );

  const takeQueryNavigationOpener = useCallback((at: Location) => {
    const pending = queryNavigationOpener.current;
    if (
      pending === null ||
      pending.originKey === at.key ||
      pending.destination !== createPath(at)
    ) {
      return null;
    }
    queryNavigationOpener.current = null;
    return isFocusable(pending.element) ? pending.element : null;
  }, []);

  useEffect(() => {
    // 移動先の子が起点を受け取れるよう、子の初期化の後で未使用の起点を片付ける。
    const pending = queryNavigationOpener.current;
    if (pending !== null && pending.originKey !== location.key)
      queryNavigationOpener.current = null;
  }, [location.key]);

  const register = useCallback((guard: Guard) => {
    guards.current.add(guard);
    const updateDirtyGuards = () =>
      setDirtyGuards(new Set([...guards.current].filter(isDirtyGuard)));
    updateDirtyGuards();
    return () => {
      guards.current.delete(guard);
      updateDirtyGuards();
    };
  }, []);

  const hasChanges = useCallback(
    () =>
      [...guards.current].some(
        (guard) => isDirtyGuard(guard) || isBusyGuard(guard),
      ),
    [],
  );

  const settleLogout = useCallback((leave: boolean) => {
    const wait = logoutWait.current;
    if (wait === null) return;
    logoutWait.current = null;
    setLogoutWaiting(false);
    wait.resolve(leave);
  }, []);

  const confirmLeave = useCallback((options?: ConfirmLeaveOptions) => {
    const registered = [...guards.current];
    if (registered.some(isBusyGuard)) return Promise.resolve(false);
    if (!registered.some(isDirtyGuard)) return Promise.resolve(true);
    // 確認は1つだけ。待ち中の連打・離脱の確認の表示中は、確認を重ねずに留まる
    if (logoutWait.current !== null || blockerRef.current.state === "blocked")
      return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      logoutWait.current = {
        resolve,
        locationKey: locationKeyRef.current,
        focus: options?.focus,
      };
      setLogoutWaiting(true);
    });
  }, []);

  // 場所が変わった（401 の自動ログアウトを含む）ら、ログアウトの確認は取り下げる。見張りがなくなるより先に判定する
  useEffect(() => {
    const wait = logoutWait.current;
    if (wait !== null && wait.locationKey !== location.key) settleLogout(false);
  }, [location.key, settleLogout]);

  // 失う下書きがなくなったら、そのままログアウトを進める
  useEffect(() => {
    if (dirtyGuards.size === 0) settleLogout(true);
  }, [dirtyGuards, settleLogout]);

  // blocked の blocker にだけ proceed・reset ができる（unblocked に呼ぶと React Router が例外を投げる）。
  // 描画の後に別の遷移（401 の /login）が済んで unblocked に戻っていることがあるため、次のタスクまで待ち、
  // その間に再描画されたら取り消し（effect の後始末）、実行の直前にも最新の状態を確かめる
  useEffect(() => {
    if (blocker.state !== "blocked" || (hasBlockedChanges && !logoutWaiting))
      return;
    const timer = setTimeout(() => {
      if (stopReason?.kind !== "dirty" || logoutWait.current !== null) {
        // ログアウトの確認を優先する。戻る等で止めた遷移は取り消して、確認を重ねない
        settleBlocker(blocker, "reset");
        return;
      }
      // 離脱の確認の表示中に見張りがなくなった。失う入力がないので、確認を閉じて遷移を進める
      settleBlocker(blocker, "proceed");
    }, 0);
    return () => clearTimeout(timer);
  }, [hasBlockedChanges, stopReason, logoutWaiting, blocker, settleBlocker]);

  const open = logoutWaiting || stopReason?.kind === "dirty";
  useEffect(() => {
    if (open) return;
    const restore = afterClose.current;
    afterClose.current = null;
    restore?.();
  }, [open]);

  const continueEditing = () => {
    if (logoutWait.current !== null) {
      afterClose.current = logoutWait.current.focus ?? focusFirstGuard;
      settleLogout(false);
      return;
    }
    if (stopReason?.kind === "dirty" && settleBlocker(blocker, "reset"))
      restoreFocusToOpener(stopReason.opener);
  };

  const discard = () => {
    // ログアウトの確認では見張りの discard を呼ばない。下書きの消去はログアウトの成功時にまとめて行う
    if (logoutWait.current !== null) {
      settleLogout(true);
      return;
    }
    if (stopReason?.kind === "dirty") settleBlocker(blocker, "discard");
  };

  const value = useMemo<LeaveGuardContextValue>(
    () => ({ register, hasChanges, confirmLeave, takeQueryNavigationOpener }),
    [register, hasChanges, confirmLeave, takeQueryNavigationOpener],
  );

  return (
    <LeaveGuardContext value={value}>
      {children}
      {open && (
        <LeaveConfirmDialog onContinue={continueEditing} onDiscard={discard} />
      )}
    </LeaveGuardContext>
  );
}
