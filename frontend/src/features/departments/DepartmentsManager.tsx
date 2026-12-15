// 部署の一覧・改名・オーナー変更・無効化の入口（S-24）。
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import {
  ManagementAccessGuard,
  ManagementAccessLostNotice,
  linkAbort,
  reportForbiddenRead,
  type AccessForget,
  type ManagementAccess,
} from "../management-access";
import { fetchDepartments, type Department } from "./department-api";
import { DEPARTMENT_CREATED_STATE } from "./DepartmentCreateForm";
import { DepartmentDeactivateDialog } from "./DepartmentDeactivateDialog";
import { DepartmentRenameForm } from "./DepartmentRenameForm";
import { OwnerChangeDialog } from "./OwnerChangeDialog";
import { departmentKeys } from "./query-keys";
import { useDepartmentMutations } from "./useDepartmentMutations";
import { isDepartmentAccessDenied } from "./write-errors";

const MISSING_DEPARTMENT =
  "対象の部署が見つからないか、無効になりました。一覧を確かめてください";

// 資格喪失の知らせは共通（#506）。部署の画面の呼び出し元のために名前を残す。
export const DepartmentAccessDeniedNotice = ManagementAccessLostNotice;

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

// signal は画面全体の喪失で止まる合図。書き込みごとの合図は、これにつないで作る。
type DepartmentManagementAccess = Pick<
  ManagementAccess,
  "userId" | "onForbidden" | "signal"
>;
type DepartmentGuardProps = {
  children: (access: DepartmentManagementAccess) => ReactNode;
  fallback?: ReactNode;
};

// 画面全体を失ったときに捨てるもの（管理の取得と書き込み）
const forgetDepartment: AccessForget = (userId) => ({
  queries: [{ queryKey: departmentKeys.management(userId) }],
  mutations: { mutationKey: departmentKeys.write(userId), exact: true },
});

export function DepartmentManagementGuard(props: DepartmentGuardProps) {
  return (
    <ManagementAccessGuard
      permission="perm.workspace.create"
      kind="department"
      accessKey={departmentKeys.managementAccess}
      forget={forgetDepartment}
      {...props}
    />
  );
}

export function DepartmentManagement({
  userId,
  onForbidden,
  signal,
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
    queryFn: ({ signal }) =>
      reportForbiddenRead(fetchDepartments(cursor, signal), onForbidden),
    retry: false,
  });
  const forbidden = isDepartmentAccessDenied(departments.error);
  const ownerTarget =
    departments.data?.items.find((item) => item.id === changingOwnerId) ?? null;

  async function reloadTarget(): Promise<Department | null> {
    const result = await departments.refetch({ throwOnError: true });
    return (
      result.data?.items.find((item) => item.id === changingOwnerId) ?? null
    );
  }

  async function saveName(department: Department, name: string) {
    const operation = linkAbort(signal);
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
          signal={signal}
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
          signal={signal}
        />
      )}
    </section>
  );
}
