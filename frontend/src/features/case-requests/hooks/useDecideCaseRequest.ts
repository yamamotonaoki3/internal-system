// 申請の承認・却下（S-29）。再認証は挟まない（C-81）。
// 成功しても失敗（すでに処理されていた・前提が崩れていた等）しても、申請の一覧を取り直す。
// 承認の成功では案件と参加者ができるため、案件（サイドバーの参加中の案件など）も取り直す。
// 資格の喪失（C-240 の 5。#506）：守りの合図で通信の復帰待ちを中止する。
// 403 FORBIDDEN はセッションを取り直して画面全体の資格を確かめ、404 NOT_FOUND はその申請の中身（一覧・理由・候補）を捨てる。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { caseKeys } from "../../cases";
import {
  sendWhenOnline,
  useManagementAccess,
  WAIT_IN_MUTATION_FN,
} from "../../management-access";
import { approveCaseRequest, rejectCaseRequest } from "../api/case-request-api";
import { caseRequestKeys } from "../api/query-keys";
import { isApiError } from "../describe-error";

export type DecideCaseRequestInput =
  | { kind: "approve"; requestId: string; additionalCandidateIds: string[] }
  | { kind: "reject"; requestId: string; reason: string };

type Decision = { input: DecideCaseRequestInput; stop: AbortSignal };

const isTargetLost = (error: unknown) =>
  isApiError(error) && error.code === "NOT_FOUND";

export function useDecideCaseRequest({
  onTargetLost,
}: {
  onTargetLost: (requestId: string) => void;
}) {
  const queryClient = useQueryClient();
  const access = useManagementAccess();
  const writeKey = caseRequestKeys.write(access.userId);

  function forgetTarget(requestId: string) {
    // 一覧の中身を同期的に消してから取り直す（古い取得の応答は使わない）
    void queryClient.resetQueries({
      queryKey: caseRequestKeys.reviews(access.userId),
    });
    // 理由・候補は、書き込みの結果を手放すと、gcTime: 0 で MutationCache から消える
    decide.reset();
    onTargetLost(requestId);
  }

  const decide = useMutation({
    mutationKey: writeKey,
    // 通信の復帰待ちは、合図で取り消せるように mutationFn の中で待つ
    networkMode: WAIT_IN_MUTATION_FN,
    // 理由・候補は、画面を離れた後に残さない
    gcTime: 0,
    mutationFn: ({ input, stop }: Decision): Promise<unknown> =>
      sendWhenOnline(queryClient, [stop], (): Promise<unknown> => {
        if (stop.aborted)
          return Promise.reject(new DOMException("中止しました", "AbortError"));
        return input.kind === "approve"
          ? approveCaseRequest(input.requestId, input.additionalCandidateIds)
          : rejectCaseRequest(input.requestId, input.reason);
      }),
    onSuccess: (_result, { input }) =>
      input.kind === "approve"
        ? queryClient.invalidateQueries({ queryKey: caseKeys.all })
        : undefined,
    onError: async (error, { input, stop }) => {
      if (stop.aborted) return;
      if (isTargetLost(error)) forgetTarget(input.requestId);
      else if (isApiError(error) && error.code === "FORBIDDEN")
        // 確かめの失敗で、元の拒否と後の取り直しを失わせない
        await access.recheck().catch(reportError);
    },
    onSettled: (_result, error) =>
      // 対象の喪失では、審査一覧を取り直し済み
      isTargetLost(error)
        ? undefined
        : queryClient.invalidateQueries({ queryKey: caseRequestKeys.all }),
  });

  return {
    isPending: decide.isPending,
    isError: decide.isError,
    error: decide.error,
    reset: () => decide.reset(),
    decide: (
      input: DecideCaseRequestInput,
      options: {
        onSuccess: () => void;
        onError: (error: unknown) => void;
      },
    ) => decide.mutate({ input, stop: access.signal }, options),
  };
}
