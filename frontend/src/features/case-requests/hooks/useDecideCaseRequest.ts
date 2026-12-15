// 申請の承認・却下（S-29）。再認証は挟まない（C-81）。
// 成功しても失敗（すでに処理されていた・前提が崩れていた等）しても、申請の一覧を取り直す。
// 承認の成功では案件と参加者ができるため、案件（サイドバーの参加中の案件など）も取り直す。
// 資格の喪失（C-240 の 5。#506）：守りの合図か画面の終了で、通信の復帰待ちを中止する。
// 403 FORBIDDEN はセッションを取り直して画面全体の資格を確かめ、404 NOT_FOUND はその申請の中身（一覧・理由・候補）を捨てる。
// 404・403 は、決裁を送った画面を離れた後でも、いま開いている審査の画面に伝える。前のセッションで送った決裁の応答は使わない。
// 応答の本文は使わないので、キャッシュに持たない。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { captureSession, isSameSession } from "../../auth";
import { caseKeys } from "../../cases";
import {
  announceDenial,
  sendWhenOnline,
  useDenialListener,
  useManagementAccess,
  useOperationStop,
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
  // 画面が終わったら、待っている操作を送らない
  const operation = useOperationStop(access.signal);

  const decide = useMutation({
    mutationKey: writeKey,
    // 通信の復帰待ちは、合図で取り消せるように mutationFn の中で待つ
    networkMode: WAIT_IN_MUTATION_FN,
    // 理由・候補は、画面を離れた後に残さない
    gcTime: 0,
    // 応答は API の層で検証する。本文は返さず、MutationCache に持たない
    mutationFn: async ({ input, stop }: Decision): Promise<void> => {
      await sendWhenOnline(queryClient, [stop], (): Promise<unknown> => {
        if (stop.aborted)
          return Promise.reject(new DOMException("中止しました", "AbortError"));
        return input.kind === "approve"
          ? approveCaseRequest(input.requestId, input.additionalCandidateIds)
          : rejectCaseRequest(input.requestId, input.reason);
      });
    },
    onSuccess: (_result, { input }) =>
      input.kind === "approve"
        ? queryClient.invalidateQueries({ queryKey: caseKeys.all })
        : undefined,
    // 送ったときのセッション。同じ利用者の入り直しも区別する
    onMutate: () => captureSession(queryClient),
    onError: async (error, { input, stop }, session) => {
      if (!isSameSession(queryClient, session!)) return;
      if (isTargetLost(error)) {
        // 一覧の中身を同期的に消してから取り直す（古い取得の応答は使わない）
        void queryClient.resetQueries({
          queryKey: caseRequestKeys.reviews(access.userId),
        });
        announceDenial(queryClient, writeKey, {
          code: "NOT_FOUND",
          targetId: input.requestId,
        });
      } else if (isApiError(error) && error.code === "FORBIDDEN") {
        // 送った画面を離れていたら、今の画面の守りで確かめる
        if (stop.aborted)
          announceDenial(queryClient, writeKey, { code: "FORBIDDEN" });
        // 確かめの失敗で、元の拒否と後の取り直しを失わせない
        else await access.recheck().catch(reportError);
      }
    },
    onSettled: (_result, error) =>
      // 対象の喪失では、審査一覧を取り直し済み
      isTargetLost(error)
        ? undefined
        : queryClient.invalidateQueries({ queryKey: caseRequestKeys.all }),
  });

  useDenialListener(writeKey, (denial) => {
    if (denial.code === "FORBIDDEN") {
      void access.recheck().catch(reportError);
      return;
    }
    // この申請の操作を待っていれば送らず、理由・候補を手放す（gcTime: 0 で MutationCache から消える）
    if (operation.stopTarget(denial.targetId)) decide.reset();
    onTargetLost(denial.targetId);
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
    ) =>
      decide.mutate({ input, stop: operation.start(input.requestId) }, options),
  };
}
