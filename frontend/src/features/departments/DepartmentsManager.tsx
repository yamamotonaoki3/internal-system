// 部署の一覧・改名・オーナー変更・無効化の入口（S-24）。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { refetchAnswerOf } from "../../lib/refetch-answer";
import {
  authKeys,
  useSession,
  useSignedInUserId,
  type SessionInfo,
} from "../auth";
import { fetchDepartments, type Department } from "./department-api";
import { DEPARTMENT_CREATED_STATE } from "./DepartmentCreateForm";
import { DepartmentDeactivateDialog } from "./DepartmentDeactivateDialog";
import { DepartmentRenameForm } from "./DepartmentRenameForm";
import { OwnerChangeDialog } from "./OwnerChangeDialog";
import { departmentKeys } from "./query-keys";
import {
  discardDepartmentMutations,
  useDepartmentMutations,
} from "./useDepartmentMutations";
import { isDepartmentAccessDenied } from "./write-errors";

export const DEPARTMENT_ACCESS_LOST_STATE = {
  departmentAccessLost: true,
} as const;
const MISSING_DEPARTMENT =
  "対象の部署が見つからないか、無効になりました。一覧を確かめてください";

function cameFromDepartmentAccessLoss(state: unknown): boolean {
  return (
    typeof state === "object" &&
    state !== null &&
    "departmentAccessLost" in state &&
    state.departmentAccessLost ===
      DEPARTMENT_ACCESS_LOST_STATE.departmentAccessLost
  );
}

export function DepartmentAccessDeniedNotice() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const [show] = useState(() => cameFromDepartmentAccessLoss(state));
  useEffect(() => {
    if (cameFromDepartmentAccessLoss(state)) {
      void navigate({ pathname, search, hash }, { replace: true, state: null });
    }
  }, [hash, navigate, pathname, search, state]);
  if (!show) return null;
  return (
    <Alert tone="info" role="status">
      部署を管理する権限がなくなったため、ホームに移りました。
    </Alert>
  );
}

function CellLabel({ children }: { children: string }) {
  return (
    <span aria-hidden="true" className="mr-1 font-bold md:hidden">
      {children}：
    </span>
  );
}

function isDepartmentCreatedState(
  state: unknown,
): state is typeof DEPARTMENT_CREATED_STATE {
  return (
    typeof state === "object" &&
    state !== null &&
    "departmentCreated" in state &&
    state.departmentCreated === DEPARTMENT_CREATED_STATE.departmentCreated
  );
}

export function DepartmentsManager() {
  return (
    <DepartmentManagementGuard>
      {(access) => <DepartmentManagement {...access} />}
    </DepartmentManagementGuard>
  );
}

type DepartmentManagementAccess = { userId: string; onForbidden: () => void };
type ManagementGuardProps = {
  children: (access: DepartmentManagementAccess) => ReactNode;
  fallback?: ReactNode;
};

export function DepartmentManagementGuard(props: ManagementGuardProps) {
  const userId = useSignedInUserId();
  if (userId === undefined) return null;
  return <DepartmentManagementGate key={userId} userId={userId} {...props} />;
}

function DepartmentManagementGate({
  userId,
  children,
  fallback = null,
}: ManagementGuardProps & { userId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useSession();
  const [leaving, setLeaving] = useState(false);
  const access = useQuery({
    queryKey: departmentKeys.managementAccess(userId),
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
        answer.data.permissions?.includes("perm.workspace.create") === true
      );
    },
  });
  const { refetch: verifyAccess } = access;
  const loseDepartmentAccess = useCallback(() => {
    const key = departmentKeys.managementAccess(userId);
    if (queryClient.getQueryData(key) === false) return;
    if (
      queryClient.getQueryData<SessionInfo>(authKeys.session)?.user.id !==
      userId
    )
      return;
    queryClient.setQueryData(key, false);
    const filters = { queryKey: departmentKeys.management(userId) };
    void queryClient.cancelQueries(filters);
    discardDepartmentMutations(queryClient, userId);
    setLeaving(true);
  }, [queryClient, userId]);

  useEffect(() => {
    if (!leaving) return;
    // 子の購読と離脱確認を外してからキャッシュを捨て、ホームに移る。
    const filters = { queryKey: departmentKeys.management(userId) };
    queryClient.removeQueries(filters);
    void navigate("/", { replace: true, state: DEPARTMENT_ACCESS_LOST_STATE });
    void verifyAccess();
  }, [leaving, navigate, queryClient, userId, verifyAccess]);

  const currentSession = session.data;
  const allowed =
    currentSession !== undefined &&
    currentSession.user.id === userId &&
    currentSession.permissions?.includes("perm.workspace.create") === true;
  const blocked = access.data === false || access.isError;
  useLayoutEffect(() => {
    if (!allowed || blocked || leaving) return;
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
        !latest.permissions?.includes("perm.workspace.create")
      )
        loseDepartmentAccess();
    });
  }, [allowed, blocked, leaving, loseDepartmentAccess, queryClient, userId]);

  if (leaving) return null;
  if (blocked) {
    return access.isFetching ? (
      <p role="status">部署を管理する権限を確認しています</p>
    ) : (
      <Button variant="secondary" onClick={() => void verifyAccess()}>
        部署を管理する権限をもう一度確認する
      </Button>
    );
  }
  if (!allowed) return fallback;
  return children({ userId, onForbidden: loseDepartmentAccess });
}

export function DepartmentManagement({
  userId,
  onForbidden,
}: DepartmentManagementAccess) {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const [cursor, setCursor] = useState<string>();
  const [renaming, setRenaming] = useState<Department | null>(null);
  const [changingOwnerId, setChangingOwnerId] = useState<string | null>(null);
  const [deactivating, setDeactivating] = useState<string | null>(null);
  const pendingRename = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pendingRename.current?.abort(), []);
  const [notice, setNotice] = useState<string | undefined>(() =>
    isDepartmentCreatedState(state) ? "部署を作成しました" : undefined,
  );
  useEffect(() => {
    if (isDepartmentCreatedState(state)) {
      void navigate({ pathname, search, hash }, { replace: true });
    }
  }, [hash, navigate, pathname, search, state]);
  const { rename } = useDepartmentMutations();
  const departments = useQuery({
    queryKey: departmentKeys.list(userId, cursor),
    queryFn: ({ signal }) => fetchDepartments(cursor, signal),
    retry: false,
  });
  const forbidden = isDepartmentAccessDenied(departments.error);
  useLayoutEffect(() => {
    if (forbidden) onForbidden();
  }, [forbidden, onForbidden]);
  const ownerTarget =
    departments.data?.items.find((item) => item.id === changingOwnerId) ?? null;

  async function reloadTarget(): Promise<Department | null> {
    const result = await departments.refetch({ throwOnError: true });
    return (
      result.data?.items.find((item) => item.id === changingOwnerId) ?? null
    );
  }

  async function saveName(department: Department, name: string) {
    const operation = new AbortController();
    pendingRename.current = operation;
    try {
      await rename.mutateAsync({
        id: department.id,
        version: department.version,
        name,
        signal: operation.signal,
      });
      if (operation.signal.aborted) return;
      setRenaming(null);
      setNotice("部署名を変更しました");
    } catch (error) {
      if (operation.signal.aborted) return;
      if (!isDepartmentAccessDenied(error)) throw error;
      onForbidden();
    } finally {
      pendingRename.current = null;
    }
  }

  if (forbidden) return null;
  return (
    <section className="rounded-lg bg-surface p-4 md:p-6">
      <div className="mb-4">
        <Link
          to="/departments/new"
          className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 font-bold text-on-primary hover:bg-primary-hover md:min-h-10"
        >
          部署を作成
        </Link>
      </div>
      {notice !== undefined && (
        <Alert tone="info" role="status">
          {notice}
        </Alert>
      )}
      {renaming && (
        <section
          className="mb-6 rounded-md border border-border-strong p-4"
          aria-label="部署名の変更"
        >
          <h2 className="mb-3 text-lg font-bold">部署名の変更</h2>
          <DepartmentRenameForm
            key={renaming.id}
            department={renaming}
            onSave={(name) => saveName(renaming, name)}
            onCancel={() => setRenaming(null)}
          />
        </section>
      )}
      {departments.isPending ? (
        <p role="status">読み込み中です</p>
      ) : departments.isError ? (
        <div className="space-y-2">
          <Alert tone="error" role="alert">
            部署を取得できませんでした。再試行してください。
          </Alert>
          <Button
            variant="secondary"
            disabled={departments.isFetching}
            onClick={() => {
              setNotice(undefined);
              void departments.refetch();
            }}
          >
            再試行
          </Button>
        </div>
      ) : departments.data.items.length === 0 ? (
        <p>部署がありません</p>
      ) : (
        <div className="md:overflow-x-auto">
          <table
            role="table"
            className="w-full border-collapse text-left max-md:block"
          >
            <thead role="rowgroup" className="max-md:sr-only">
              <tr role="row">
                <th role="columnheader" scope="col" className="p-2">
                  部署名
                </th>
                <th role="columnheader" scope="col" className="p-2">
                  オーナー
                </th>
                <th role="columnheader" scope="col" className="p-2">
                  所属人数
                </th>
                <th role="columnheader" scope="col" className="p-2">
                  状態
                </th>
                <th role="columnheader" scope="col" className="p-2">
                  専用チャンネル
                </th>
                <th role="columnheader" scope="col" className="p-2">
                  操作
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="max-md:block">
              {departments.data.items.map((department) => (
                <tr
                  key={department.id}
                  role="row"
                  className="border-t border-border-strong max-md:mb-3 max-md:block max-md:rounded-md max-md:border"
                >
                  <td role="cell" className="p-2 align-top max-md:block">
                    <CellLabel>部署名</CellLabel>
                    <span className="break-all">{department.name}</span>
                  </td>
                  <td role="cell" className="p-2 align-top max-md:block">
                    <CellLabel>オーナー</CellLabel>
                    <span className="break-all">
                      {department.ownerDisplayName}
                    </span>
                  </td>
                  <td role="cell" className="p-2 align-top max-md:block">
                    <CellLabel>所属人数</CellLabel>
                    {department.memberCount}
                  </td>
                  <td role="cell" className="p-2 align-top max-md:block">
                    <CellLabel>状態</CellLabel>
                    {department.isActive ? "有効" : "無効"}
                  </td>
                  <td role="cell" className="p-2 align-top max-md:block">
                    <CellLabel>専用チャンネル</CellLabel>
                    {department.dedicatedChannelId === null ? (
                      "なし"
                    ) : (
                      <Link
                        to={`/channels/${encodeURIComponent(department.dedicatedChannelId)}`}
                        aria-label={`${department.name}の専用チャンネルを開く`}
                        className="text-primary underline"
                      >
                        専用チャンネルを開く
                      </Link>
                    )}
                  </td>
                  <td role="cell" className="p-2 align-top max-md:block">
                    {department.isActive && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="ghost"
                          aria-label={`${department.name}の名前を変更`}
                          onClick={() => {
                            setNotice(undefined);
                            setRenaming(department);
                          }}
                        >
                          名前を変更
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={`${department.name}のオーナーを変更`}
                          onClick={() => {
                            setNotice(undefined);
                            setChangingOwnerId(department.id);
                          }}
                        >
                          オーナーを変更
                        </Button>
                        <Button
                          variant="ghost"
                          aria-label={`${department.name}を無効化`}
                          onClick={() => {
                            setNotice(undefined);
                            setDeactivating(department.id);
                          }}
                        >
                          無効化
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {departments.data?.nextCursor && (
        <Button
          variant="secondary"
          onClick={() => {
            setNotice(undefined);
            setCursor(departments.data.nextCursor ?? undefined);
          }}
        >
          次のページ
        </Button>
      )}
      {changingOwnerId !== null && (
        <OwnerChangeDialog
          key={changingOwnerId}
          department={ownerTarget}
          userId={userId}
          onForbidden={onForbidden}
          reloadTarget={reloadTarget}
          onClose={() => setChangingOwnerId(null)}
          onDone={() => {
            setChangingOwnerId(null);
            setNotice("任命しました");
          }}
          onGone={() => {
            setChangingOwnerId(null);
            setNotice(MISSING_DEPARTMENT);
          }}
        />
      )}
      {deactivating !== null && (
        <DepartmentDeactivateDialog
          id={deactivating}
          userId={userId}
          onClose={() => setDeactivating(null)}
          onDone={() => {
            setDeactivating(null);
            setNotice("部署を無効にしました");
          }}
          onGone={() => {
            setDeactivating(null);
            setNotice(MISSING_DEPARTMENT);
            void departments.refetch();
          }}
          onForbidden={onForbidden}
        />
      )}
    </section>
  );
}
