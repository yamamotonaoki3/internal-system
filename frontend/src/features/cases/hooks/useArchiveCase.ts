// 案件のアーカイブ（#151。EP-5-21）。再認証（S-26）を挟んで送る。成功したら、その案件の中身と一覧の行を取り除き、通知・未読を取り直す。
// 結果は MutationCache に残さない（gcTime: 0）：アーカイブした案件の件名・理由が、あとから別の画面の状態に残らないため。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useReauth } from "../../auth";
import { notificationKeys } from "../../notifications";
import { unreadKeys } from "../../unread";
import { archiveCase } from "../api/case-api";
import { caseKeys } from "../api/query-keys";
import { forgetCaseContent, forgetCaseInLists } from "./useCaseWrites";

export function useArchiveCase(
  userId: string,
  caseId: string,
  roomId: string | null,
  onArchived: () => void,
) {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  return useMutation({
    gcTime: 0,
    mutationFn: (input: { reason?: string }) =>
      withReauth("案件のアーカイブ", () => archiveCase(caseId, input)),
    onSuccess: async () => {
      await Promise.all([
        forgetCaseContent(queryClient, userId, caseId, roomId),
        forgetCaseInLists(queryClient, userId, caseId),
      ]);
      // 取り直す前に移る：取り直しが 404 を受けて資格の確かめが動くと、ダイアログが先に消え、呼び出し側の onSuccess が呼ばれず移れない
      onArchived();
      await Promise.all(
        [caseKeys.all, notificationKeys.all, unreadKeys.all].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
}
