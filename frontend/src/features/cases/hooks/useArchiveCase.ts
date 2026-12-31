// 案件のアーカイブ（#151。EP-5-21）。再認証（S-26）を挟んで送る。成功したら、その案件の中身と一覧の行（全ページ）を同期で取り除き、通知・未読・一覧を取り直す。
// 理由は mutate の変数に載せず、この部品の中の ref だけに置く：MutationCache の変数・結果に、あとから別の画面の状態として理由が残らないため
// （完了した操作は gcTime: 0 で捨てる）。
// 片付けと画面の移動は分ける：片付けは成功したら必ず行い、移動（onArchived）は呼び出し側が、元の画面がまだ受けられるときだけ行う。
// 本人の成功では、詳細に加えて概要も同期で捨てる（古い件名・番号を開き直しで描かせない）。購読中の概要は取り直しが始まる（アーカイブした案件は 404 になる）が、移動はその完了を待たない。
import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useRef } from "react";
import { useReauth } from "../../auth";
import { notificationKeys } from "../../notifications";
import { unreadKeys } from "../../unread";
import { archiveCase } from "../api/case-api";
import { caseKeys } from "../api/query-keys";
import { beginOwnArchive } from "../case-own-archive";
import {
  forgetArchivedCase,
  forgetCaseSummary,
  invalidateCaseLists,
} from "./useCaseWrites";

type ArchiveBody = { reason?: string };

/**
 * 送る。送った操作を記録しておき、結果（成功・失敗）を知らせる：応答より先に届く 404 を、資格の喪失と読ませないため（case-own-archive.ts）。
 * 時間切れ・通信の失敗など、成功と分からない終わり方はすべて失敗として記録する
 */
async function sendArchive(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  body: ArchiveBody,
) {
  const operation = beginOwnArchive(queryClient, userId, caseId);
  try {
    const result = await archiveCase(caseId, body);
    operation.succeeded();
    return result;
  } catch (error) {
    operation.failed();
    throw error;
  }
}

export function useArchiveCase(
  userId: string,
  caseId: string,
  roomId: string | null,
  onArchived: () => void,
) {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  const body = useRef<ArchiveBody>({});
  const mutation = useMutation({
    gcTime: 0,
    mutationFn: (input: { signal: AbortSignal }) =>
      withReauth(
        "案件のアーカイブ",
        () => sendArchive(queryClient, userId, caseId, body.current),
        input.signal,
      ),
    onSuccess: async () => {
      // 中身・一覧の行と、本人のアーカイブでは概要も、この場で同期に捨てる（開き直したとき、前の件名・案件番号を描かない）。
      // 一覧の取り直しは返らないことがあるので、移動はその完了を待たない
      const forgotten = Promise.all([
        forgetArchivedCase(queryClient, userId, caseId, roomId),
        forgetCaseSummary(queryClient, userId, caseId),
      ]);
      // 取り直す前に移る（移るかどうかは呼び出し側が決める）
      onArchived();
      await Promise.all([
        forgotten,
        queryClient.invalidateQueries({
          queryKey: caseKeys.all,
          refetchType: "none",
        }),
        invalidateCaseLists(queryClient, userId),
        queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
        queryClient.invalidateQueries({ queryKey: unreadKeys.all }),
      ]);
    },
  });
  return {
    isPending: mutation.isPending,
    isError: mutation.isError,
    error: mutation.error,
    /** 送る。signal は、再認証を待っている間に画面・資格がなくなったら中止するためのもの */
    submit(input: ArchiveBody, signal: AbortSignal) {
      body.current = input;
      mutation.mutate({ signal });
    },
  };
}
