// 案件の一覧・概要・詳細の取得。利用者の ID が確かめられる前は取得しない（キーに入れる ID がないため）。
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSignedInUserId } from "../../auth";
import {
  fetchCaseDetail,
  fetchCases,
  fetchCaseSummary,
  type CaseListScope,
  type CaseStatus,
  type CaseSummary,
} from "../api/case-api";
import { CASE_KEY_USER_ID_INDEX, caseKeys } from "../api/query-keys";

export function useCases(scope: CaseListScope, status: CaseStatus) {
  const userId = useSignedInUserId();
  return useInfiniteQuery({
    queryKey: caseKeys.list(userId ?? "", scope, status),
    enabled: userId !== undefined,
    queryFn: ({ pageParam }) => fetchCases(scope, status, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    // 切り替えたとき、新しい一覧が届くまで前の一覧を見せる（読み込み中の表示でちらつかせない）。
    // 利用者が替わったときは、前の利用者の一覧を見せない
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[CASE_KEY_USER_ID_INDEX] === (userId ?? "")
        ? previousData
        : undefined,
    retry: false,
  });
}

export function useCaseSummary(caseId: string) {
  const userId = useSignedInUserId();
  return useQuery({
    queryKey: caseKeys.summary(userId ?? "", caseId),
    enabled: userId !== undefined,
    queryFn: () => fetchCaseSummary(caseId),
    retry: false,
  });
}

/** 決定事項の共有の確かめ（#561）の失敗。元の失敗（failure）と、取得を始めた時点の値（start）を組にする */
export class DecisionShareCheckError<Start> extends Error {
  constructor(
    readonly failure: unknown,
    readonly start: Start,
  ) {
    super("共有先の案件を確かめられませんでした", { cause: failure });
    this.name = "DecisionShareCheckError";
  }
}

/** 決定事項の共有の確かめ（#561）の答え。概要と、取得を始めた時点の値（start）を組にする */
export type DecisionShareCheckAnswer<Start> = {
  summary: CaseSummary;
  start: Start;
};

/**
 * 決定事項の共有の確認画面（#561）の、送る前の確かめ。画面の概要（useCaseSummary）とはキャッシュを分け、確認画面を開くたびに取る
 * （確かめの一時的な失敗で、案件の画面を失敗の表示にしない）。自動で再試行せず、確認画面の「確かめ直す」で取り直す。
 * 取得を始める直前に onStart を呼び、その値を答え・失敗の両方と組にする（答えを待つ間に参加の期間・利用者が替わったかを、答えごとに見分けるため）
 */
export function useDecisionShareCheck<Start>(
  userId: string,
  caseId: string,
  opened: number,
  onStart: () => Start,
) {
  return useQuery<
    DecisionShareCheckAnswer<Start>,
    DecisionShareCheckError<Start>
  >({
    queryKey: caseKeys.decisionShareCheck(userId, caseId, opened),
    queryFn: async () => {
      const start = onStart();
      try {
        return { summary: await fetchCaseSummary(caseId), start };
      } catch (error) {
        throw new DecisionShareCheckError(error, start);
      }
    },
    retry: false,
    gcTime: 0,
  });
}

/** 詳細は有効な参加者だけが取れる。概要で参加者と分かったときだけ取る */
export function useCaseDetail(caseId: string, isParticipant: boolean) {
  const userId = useSignedInUserId();
  return useQuery({
    queryKey: caseKeys.detail(userId ?? "", caseId),
    enabled: userId !== undefined && isParticipant,
    queryFn: () => fetchCaseDetail(caseId),
    retry: false,
  });
}
