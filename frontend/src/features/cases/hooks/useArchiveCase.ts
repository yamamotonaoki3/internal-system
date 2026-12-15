// 案件のアーカイブ（#151。EP-5-21）。再認証（S-26）を挟んで送る。成功したら、その案件の中身と一覧の行（全ページ）を同期で取り除き、通知・未読・一覧を取り直す。
// 理由は mutate の変数に載せず、この部品の中の ref だけに置く：MutationCache の変数・結果に、あとから別の画面の状態として理由が残らないため
// （完了した操作は gcTime: 0 で捨てる）。
// 片付けと画面の移動は分ける：片付けは成功したら必ず行い、移動（onArchived）は呼び出し側が、元の画面がまだ受けられるときだけ行う。
// 概要・詳細は取り直さない（アーカイブした案件は、概要が 404 になる。画面が残っていると、本人の操作を資格の喪失と読み違えるため）。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useReauth } from "../../auth";
import { notificationKeys } from "../../notifications";
import { unreadKeys } from "../../unread";
import { archiveCase } from "../api/case-api";
import { caseKeys } from "../api/query-keys";
import { forgetArchivedCase } from "./useCaseWrites";

type ArchiveBody = { reason?: string };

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
        () => archiveCase(caseId, body.current),
        input.signal,
      ),
    onSuccess: async () => {
      await forgetArchivedCase(queryClient, userId, caseId, roomId);
      // 取り直す前に移る（移るかどうかは呼び出し側が決める）
      onArchived();
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: caseKeys.all,
          refetchType: "none",
        }),
        queryClient.invalidateQueries({
          queryKey: ["cases", "list", userId],
        }),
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
