import type { QueryClient } from "@tanstack/react-query";
import { caseRequestChoiceKeys, caseRequestKeys } from "../case-requests";
import { caseKeys } from "../cases";
import { searchKeys } from "../search";
import { clientKeys } from "./query-keys";

// 取引先の名前・有効の状態は、申請・案件・検索の応答にも入るため、変更の成功後にまとめて取り直す。
export async function invalidateClientDependents(
  queryClient: QueryClient,
  userId: string | undefined,
): Promise<void> {
  const invalidations = [
    queryClient.invalidateQueries({ queryKey: clientKeys.all }),
    queryClient.invalidateQueries({ queryKey: caseRequestChoiceKeys.clients }),
    queryClient.invalidateQueries({ queryKey: caseRequestKeys.all }),
    queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  ];
  if (userId !== undefined) {
    invalidations.push(
      queryClient.invalidateQueries({ queryKey: searchKeys.casesAll(userId) }),
    );
  }
  await Promise.all(invalidations);
}
