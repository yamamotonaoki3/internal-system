// 申請の承認・却下（再認証が要る操作）。再認証（必要なら）を挟んで書き込む。再認証が完了しなかった場合は、要求を送らずに NotSentError にする。
// 承認では、チャンネルが増え申請者が参加するため、チャンネルの一覧も取り直す。成功しても失敗（すでに処理されていた等）しても、申請の一覧を取り直す。
// 審査の画面（S-11）から使うときは、資格の喪失を扱う（C-240 の 5。#506）。守りの合図か画面の終了で、再認証の待ちと通信の復帰待ちを中止し、
// 403 FORBIDDEN はセッションを取り直して画面全体の資格を確かめ、404 NOT_FOUND はその申請の中身（一覧・理由）を捨てる。
// 404・403 は、決裁を送った画面を離れた後でも、いま開いている審査の画面に伝える。前のセッションで送った決裁の応答は使わない。
// 応答の本文は使わないので、キャッシュに持たない。
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { channelKeys } from "../../channels";
import { channelFolderKeys } from "../../channel-folders/keys";
import { captureSession, isSameSession, useReauth } from "../../auth";
import {
  announceDenial,
  sendWhenOnline,
  useDenialListener,
  useOperationStop,
  WAIT_IN_MUTATION_FN,
  type ManagementAccess,
} from "../../management-access";
import {
  approveChannelRequest,
  rejectChannelRequest,
} from "../api/channel-request-api";
import { channelRequestKeys } from "../api/query-keys";
import { isApiError, NotSentError } from "../describe-error";

export type DecideInput =
  | { kind: "approve"; requestId: string }
  | { kind: "reject"; requestId: string; reason: string };

/** 中止の合図。画面から送るときだけ持つ */
type Stoppable = { stop?: AbortSignal };

/** 審査の画面が渡す、守りの状態と、申請 1 件を失ったときの片付け */
type ReviewScreen = {
  access: ManagementAccess;
  onTargetLost: (requestId: string) => void;
};

const TITLES = {
  approve: "チャンネル作成の承認",
  reject: "チャンネル作成の却下",
};

type WithReauth = <T>(
  title: string,
  operation: () => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

async function sendWithReauth(
  withReauth: WithReauth,
  title: string,
  operation: () => Promise<unknown>,
  stop?: AbortSignal,
): Promise<unknown> {
  let sent = false;
  try {
    return await withReauth(
      title,
      () => {
        sent = true;
        return operation();
      },
      stop,
    );
  } catch (error) {
    if (sent) throw error;
    throw new NotSentError({ cause: error });
  }
}

const isTargetLost = (error: unknown) =>
  isApiError(error) && error.code === "NOT_FOUND";

export function useDecideChannelRequest(screen?: ReviewScreen) {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  // 画面が終わったら、待っている操作を送らない
  const operation = useOperationStop(screen?.access.signal);

  const writeKey = screen && channelRequestKeys.write(screen.access.userId);
  // 通信の復帰待ちは、合図で取り消せるように mutationFn の中で待つ。理由は画面を離れた後に残さない
  const writeOptions = {
    mutationKey: writeKey,
    networkMode: WAIT_IN_MUTATION_FN,
    gcTime: 0,
  };

  /** 通信の復帰と再認証を待ってから送る。待つ間に合図が止まれば送らない */
  function send(
    title: string,
    operation: () => Promise<unknown>,
    stop: AbortSignal | undefined,
  ) {
    return sendWhenOnline(queryClient, [stop], () =>
      sendWithReauth(withReauth, title, operation, stop),
    );
  }

  const decide = useMutation({
    ...writeOptions,
    // 応答は API の層で検証する。本文（却下の理由を含む）は返さず、MutationCache に持たない
    mutationFn: async ({
      stop,
      ...input
    }: DecideInput & Stoppable): Promise<void> => {
      await send(
        TITLES[input.kind],
        () =>
          input.kind === "approve"
            ? approveChannelRequest(input.requestId)
            : rejectChannelRequest(input.requestId, input.reason),
        stop,
      );
    },
    onSuccess: (_result, input) =>
      input.kind === "approve"
        ? Promise.all(
            [channelKeys.all, channelFolderKeys.all].map((queryKey) =>
              queryClient.invalidateQueries({ queryKey }),
            ),
          )
        : undefined,
    // 送ったときのセッション。同じ利用者の入り直しも区別する
    onMutate: () => captureSession(queryClient),
    onError: async (error, { stop, requestId }, session) => {
      if (screen === undefined || !isSameSession(queryClient, session!)) return;
      if (isTargetLost(error)) {
        // 一覧の中身を同期的に消してから取り直す（古い取得の応答は使わない）
        void queryClient.resetQueries({ queryKey: channelRequestKeys.reviews });
        announceDenial(queryClient, writeKey!, {
          code: "NOT_FOUND",
          targetId: requestId,
        });
      } else if (isApiError(error) && error.code === "FORBIDDEN") {
        // 送った画面を離れていたら、今の画面の守りで確かめる
        if (stop!.aborted)
          announceDenial(queryClient, writeKey!, { code: "FORBIDDEN" });
        // 確かめの失敗で、元の拒否と後の取り直しを失わせない
        else await screen.access.recheck().catch(reportError);
      }
    },
    onSettled: (_result, error) =>
      // 対象の喪失では、審査一覧を取り直し済み
      screen !== undefined && isTargetLost(error)
        ? undefined
        : queryClient.invalidateQueries({ queryKey: channelRequestKeys.all }),
  });
  // 却下の理由を入力する前に、再認証だけを済ませる（再認証が要るときは、理由のダイアログより先に出す）
  const confirmReauth = useMutation({
    ...writeOptions,
    mutationFn: ({ stop }: Stoppable) =>
      send(TITLES.reject, () => Promise.resolve(), stop),
  });

  useDenialListener(writeKey, (denial) => {
    if (denial.code === "FORBIDDEN") {
      void screen!.access.recheck().catch(reportError);
      return;
    }
    // この申請の操作を待っていれば送らず、入力（理由）と出ていた文を手放す
    if (operation.stopTarget(denial.targetId)) {
      decide.reset();
      confirmReauth.reset();
    }
    screen!.onTargetLost(denial.targetId);
  });

  return {
    decide,
    confirmReauth,
    /** 操作 1 回分の合図。守りの合図か、画面の終了か、対象の喪失で止まる */
    newStop: operation.start,
  };
}
