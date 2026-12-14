import { useQuery } from "@tanstack/react-query";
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
