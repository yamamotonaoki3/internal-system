import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSession } from "../auth";
import { fetchDepartments, type Department } from "./department-api";
import { reportForbiddenRead } from "../management-access";
import { departmentKeys } from "./query-keys";

async function fetchAllDepartments({
  signal,
}: {
  signal: AbortSignal;
}): Promise<Department[]> {
  const items: Department[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await fetchDepartments(cursor, signal);
    items.push(...page.items);
    if (page.nextCursor === null) return items;
    if (cursors.has(page.nextCursor))
      throw new Error("部署一覧のページ送りが繰り返されています");
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

/**
 * セッションが全体管理者でないと分かったら、全部署の一覧（オーナー・人数など）を中止して捨てる。
 * 部署の管理の画面を開いていなくても残さないため、ログイン後の枠で使う
 */
export function useForgetAllDepartmentsOnRoleLoss() {
  const queryClient = useQueryClient();
  const session = useSession().data;
  const userId = session?.user.id;
  const lost =
    session !== undefined &&
    !session.permissions?.includes("perm.workspace.create");
  useEffect(() => {
    if (!lost) return;
    const filters = {
      queryKey: departmentKeys.allForUser(userId),
      exact: true,
    };
    void queryClient.cancelQueries(filters);
    queryClient.removeQueries(filters);
  }, [lost, queryClient, userId]);
}

/** 全体管理者の選択欄だけで使う。利用者が不明な間や、オーナーの画面では取得しない。 */
export function useAllDepartments(
  userId: string | undefined,
  enabled: boolean,
  /** 部署の管理の画面は、403 を守りへ伝える */
  onForbidden?: () => void,
) {
  return useQuery({
    queryKey: departmentKeys.allForUser(userId),
    queryFn: (context) =>
      reportForbiddenRead(fetchAllDepartments(context), onForbidden),
    enabled: userId !== undefined && enabled,
    retry: false,
  });
}
