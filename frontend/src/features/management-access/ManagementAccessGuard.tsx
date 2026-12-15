// 管理画面の資格喪失の共通の守り（C-240 の 5。#506。#154 の部署の守りを一般化した）。
// 画面全体の喪失（同じ利用者のセッションに権限 ID が無い・一覧の取得が 403 FORBIDDEN）では、
// 中身とダイアログを外し、その画面の取得と書き込みを捨て、再認証の待ちを中止して、ホームへ履歴を置き換えて移る。
// 資格の拒否の印は、管理データではない独立のキーに置き、同じ利用者のセッションが資格を確かめ直すまで中身を出さない。
// 表示の制御であり、認可はサーバーが要求ごとに行う。403 REAUTH_REQUIRED は喪失ではない。
import {
  useQuery,
  useQueryClient,
  type MutationFilters,
  type QueryFilters,
  type QueryKey,
} from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/Button";
import { refetchAnswerOf } from "../../lib/refetch-answer";
import {
  authKeys,
  useSession,
  useSignedInUserId,
  type SessionInfo,
} from "../auth";
import {
  accessCheckingText,
  accessLostState,
  accessRetryText,
  type AccessKind,
} from "./access-kinds";
import { discardMutations } from "./discard-mutations";

/** この画面の資格を失ったときに捨てるもの */
export type AccessForget = (userId: string) => {
  queries: QueryFilters[];
  mutations: MutationFilters;
};

export type AccessAnswer = { kind: "lost" | "kept" | "unknown" };

export type ManagementAccess = {
  userId: string;
  /** 画面全体の喪失の片付けで、移動より先に止まる合図（再認証の待ち・送信前の確かめに使う） */
  signal: AbortSignal;
  onForbidden: () => void;
  /** 書き込みの拒否の後に、セッションを取り直して画面全体の資格を確かめる */
  recheck: () => Promise<AccessAnswer>;
};

type Permission = NonNullable<SessionInfo["permissions"]>[number];

export type ManagementGuardProps = {
  permission: Permission;
  kind: AccessKind;
  forget: AccessForget;
  /** 拒否の印のキー（省くと種類と利用者ごとのキー） */
  accessKey?: (userId: string) => QueryKey;
  /** 権限が無いのに開いたとき（C-240 の 7） */
  fallback?: ReactNode;
  children: ReactNode | ((access: ManagementAccess) => ReactNode);
};

const ManagementAccessContext = createContext<ManagementAccess | null>(null);

export function useManagementAccess(): ManagementAccess {
  const access = useContext(ManagementAccessContext);
  if (access === null)
    throw new Error("ManagementAccessGuard の中で使ってください");
  return access;
}

function isForbidden(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "FORBIDDEN"
  );
}

/**
 * 取得の応答が FORBIDDEN なら、画面全体の喪失として守りへ伝える（REAUTH_REQUIRED などは何もしない）。失敗はそのまま返す。
 * 取得の関数の中で使う。描画や購読の通知を待つと、その間に再認証が終わって書き込みを送れるため。
 */
export function reportForbiddenRead<T>(
  read: Promise<T>,
  onForbidden: (() => void) | undefined,
): Promise<T> {
  return read.catch((error: unknown) => {
    if (isForbidden(error)) onForbidden?.();
    throw error;
  });
}

export function ManagementAccessGuard(props: ManagementGuardProps) {
  const userId = useSignedInUserId();
  if (userId === undefined) return null;
  return <Gate key={userId} userId={userId} {...props} />;
}

function Gate({
  userId,
  permission,
  kind,
  forget,
  accessKey,
  fallback = null,
  children,
}: ManagementGuardProps & { userId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();
  // 喪失の片付けの対象。null でなければホームへ移る途中
  const [leaving, setLeaving] = useState<QueryFilters[] | null>(null);
  const [controller, setController] = useState(() => new AbortController());
  const markKey = accessKey?.(userId) ?? ["management-access", kind, userId];
  const access = useQuery({
    queryKey: markKey,
    enabled: false,
    gcTime: Infinity,
    retry: false,
    async queryFn() {
      const filters = { queryKey: authKeys.session, exact: true };
      await queryClient.cancelQueries(filters);
      const query = queryClient.getQueryCache().find(filters);
      if (query === undefined) return false;
      // キャッシュの書き換えや古い要求の取り消しだけでは再表示しない。
      const answer = await refetchAnswerOf<SessionInfo>(
        queryClient,
        query,
        () => queryClient.refetchQueries(filters),
      );
      return (
        answer.kind === "data" &&
        answer.data?.user.id === userId &&
        answer.data.permissions?.includes(permission) === true
      );
    },
  });
  const { refetch: verifyAccess } = access;
  const lose = useCallback(() => {
    const key = accessKey?.(userId) ?? ["management-access", kind, userId];
    if (queryClient.getQueryData(key) === false) return;
    if (
      queryClient.getQueryData<SessionInfo>(authKeys.session)?.user.id !==
      userId
    )
      return;
    // 画面を移る effect を待たずに、待ちをここで止める（先に届く再認証の応答で送らせない）
    controller.abort();
    setController(new AbortController());
    queryClient.setQueryData(key, false);
    const { queries, mutations } = forget(userId);
    for (const filters of queries) void queryClient.cancelQueries(filters);
    discardMutations(queryClient, mutations);
    setLeaving(queries);
  }, [accessKey, controller, forget, kind, queryClient, userId]);

  const recheck = useCallback(async (): Promise<AccessAnswer> => {
    const filters = { queryKey: authKeys.session, exact: true };
    await queryClient.cancelQueries(filters);
    const query = queryClient.getQueryCache().find(filters);
    if (query === undefined) return { kind: "unknown" };
    const answer = await refetchAnswerOf<SessionInfo>(queryClient, query, () =>
      queryClient.refetchQueries(filters),
    );
    if (answer.kind !== "data" || answer.data?.user.id !== userId)
      return { kind: "unknown" };
    if (answer.data.permissions?.includes(permission) === true)
      return { kind: "kept" };
    lose();
    return { kind: "lost" };
  }, [lose, permission, queryClient, userId]);

  useEffect(() => {
    if (leaving === null) return;
    // 子の購読と離脱確認を外してからキャッシュを捨て、ホームに移る。
    for (const filters of leaving) queryClient.removeQueries(filters);
    void navigate("/", { replace: true, state: accessLostState(kind) });
    void verifyAccess();
  }, [kind, leaving, navigate, queryClient, verifyAccess]);

  const currentSession = session.data;
  const allowed =
    currentSession !== undefined &&
    currentSession.user.id === userId &&
    currentSession.permissions?.includes(permission) === true;
  const blocked = access.data === false || access.isError;
  useLayoutEffect(() => {
    if (!allowed || blocked || leaving !== null) return;
    const cache = queryClient.getQueryCache();
    const sessionQuery = cache.find({
      queryKey: authKeys.session,
      exact: true,
    });
    return cache.subscribe((event) => {
      if (event.type !== "updated" || event.query !== sessionQuery) return;
      const latest = queryClient.getQueryData<SessionInfo>(authKeys.session);
      if (
        latest !== undefined &&
        latest.user.id === userId &&
        !latest.permissions?.includes(permission)
      )
        lose();
    });
  }, [allowed, blocked, leaving, lose, permission, queryClient, userId]);

  if (leaving !== null) return null;
  if (blocked) {
    return access.isFetching ? (
      <p role="status">{accessCheckingText(kind)}</p>
    ) : (
      <Button variant="secondary" onClick={() => void verifyAccess()}>
        {accessRetryText(kind)}
      </Button>
    );
  }
  if (!allowed) return fallback;
  const value: ManagementAccess = {
    userId,
    signal: controller.signal,
    onForbidden: lose,
    recheck,
  };
  return (
    <ManagementAccessContext value={value}>
      {typeof children === "function" ? children(value) : children}
    </ManagementAccessContext>
  );
}
