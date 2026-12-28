// スレッドの領域 S-07。見出し・閉じる・返信（messages の ThreadReplies）・既読の失敗の表示を持つ。パソコンでは横に並べ、スマートフォンでは全画面にする。
// 見出し「スレッド」は、読み込み中・失敗でも出し、開いたときにフォーカスする。離脱の確認で留まると閉じるボタンへ戻し、閉じると開いた要素へ戻す。
// 参加者として最新の返信が表示されたら、スレッドの既読を送る（参加していない公開チャンネルでは ThreadReplies が知らせない）。
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation } from "react-router";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { useQueryNavigationOpener } from "../../leave-guard";
import {
  ThreadReplies,
  type AttachmentPublicationConfig,
  type RenderReplyAction,
} from "../../messages";
import { threadKeys } from "../api/query-keys";
import { describeError } from "../describe-error";
import { useMarkThreadRead } from "../hooks/useMarkThreadRead";
import { forgetThreadListRows } from "../hooks/useMyThreads";
import { useThreadParam } from "../hooks/useThreadParam";

type ThreadPaneProps = {
  parentMessageId: string;
  /** 今開いている部屋（チャンネル・DM の画面）。その部屋のスレッドでなければ「見つかりません」を出す。スレッド一覧では渡さない */
  roomId?: string;
  markRead?: boolean;
  /** 本体の側がアーカイブを確かめた。返信欄を読むだけにする */
  roomArchived?: boolean;
  /** 返信の取得がアーカイブを伝えた */
  onRoomArchived?: () => void;
  /** 表示名に「退職者」を併記する投稿者の利用者ID（DM の相手が無効のとき） */
  retiredAuthorIds?: readonly string[];
  /** 自分の返信が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onReplied?: () => void;
  /** 返信の削除が成功したあとに呼ぶ（画面ごとの取り直しのため。省略できる） */
  onDeleted?: () => void;
  /** 案件のスレッドの返信の入力欄で、添付ごとに公開範囲を選ばせる設定 */
  publication?: AttachmentPublicationConfig;
  /** 返信の行ごとに足す操作（#561。案件の「案件全体に共有」） */
  renderReplyAction?: RenderReplyAction;
  notice?: ReactNode;
  closeOnAccessLoss?: boolean;
};

function OpenThreadPane({
  parentMessageId,
  roomId,
  markRead = true,
  roomArchived = false,
  onRoomArchived,
  retiredAuthorIds,
  onReplied,
  onDeleted,
  publication,
  renderReplyAction,
  notice,
  closeOnAccessLoss,
  openerRef,
}: ThreadPaneProps & { openerRef: RefObject<HTMLElement | null> }) {
  const {
    close,
    closeAfterAccessLoss,
    parentMessageId: urlParentId,
    replyId,
  } = useThreadParam();
  const location = useLocation();
  const takeOpener = useQueryNavigationOpener();
  const queryClient = useQueryClient();
  const [archiveSeen, setArchiveSeen] = useState(false);
  const read = useMarkThreadRead(
    parentMessageId,
    markRead && !roomArchived && !archiveSeen,
  );
  const headingRef = useRef<HTMLHeadingElement>(null);
  const opened = useRef(false);
  const pendingTarget = useRef<HTMLLIElement | null>(null);
  const forgetSummaryRow = useCallback(
    () => forgetThreadListRows(queryClient, { parentMessageId }),
    [parentMessageId, queryClient],
  );

  const focusTarget = useCallback((element: HTMLLIElement) => {
    if (!opened.current) {
      pendingTarget.current = element;
      return;
    }
    if (document.activeElement !== headingRef.current || !element.isConnected)
      return;
    element.focus();
    element.scrollIntoView?.({ block: "nearest" });
  }, []);

  // 開いた要素を覚えて、見出しへフォーカスを移す（外部の DOM のフォーカスとの同期）
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    const active = takeOpener?.(location) ?? document.activeElement;
    openerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
    headingRef.current?.focus();
    const target = pendingTarget.current;
    pendingTarget.current = null;
    if (target !== null) focusTarget(target);
  }, [focusTarget, location, openerRef, takeOpener]);

  function handleClose() {
    // ルーターは同期で離脱を判定する。止めた場合は閉じるボタンを覚える。
    close();
    openerRef.current?.focus();
  }

  return (
    <section
      aria-label="スレッド"
      className="fixed inset-0 z-20 overflow-y-auto bg-surface p-4 md:static md:z-auto md:w-96 md:shrink-0 md:rounded-lg md:p-6"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-xl font-bold">
          スレッド
        </h2>
        <Button
          variant="secondary"
          aria-label="スレッドを閉じる"
          onClick={handleClose}
        >
          閉じる
        </Button>
      </div>
      {notice}
      <ThreadReplies
        parentMessageId={parentMessageId}
        targetReplyId={
          urlParentId === parentMessageId ? (replyId ?? undefined) : undefined
        }
        onTargetSettled={focusTarget}
        roomId={roomId}
        retiredAuthorIds={retiredAuthorIds}
        onLatestReplyIdChange={markRead ? read.markRead : undefined}
        roomArchived={roomArchived}
        onRoomArchived={
          archiveSeen
            ? undefined
            : () => {
                setArchiveSeen(true);
                onRoomArchived?.();
              }
        }
        onDeleted={onDeleted}
        onConfirmedDenial={closeOnAccessLoss ? forgetSummaryRow : undefined}
        onAccessLost={closeOnAccessLoss ? closeAfterAccessLoss : undefined}
        publication={publication}
        renderReplyAction={renderReplyAction}
        // 自分の返信で、スレッド一覧（件数・並び）をすぐ取り直す
        onReplied={() => {
          void queryClient.invalidateQueries({ queryKey: threadKeys.all });
          onReplied?.();
        }}
      />
      {read.error !== null && (
        <Alert tone="error" role="alert">
          既読の状態を更新できませんでした。{describeError(read.error)}
        </Alert>
      )}
    </section>
  );
}

export function ThreadPane(props: ThreadPaneProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(
    () => () => {
      // 破棄を選んだあとに確認とスレッドが閉じると、フォーカスが失われる。
      const active = document.activeElement;
      const opener = openerRef.current;
      if (
        (active === document.body || active === null) &&
        opener?.isConnected &&
        (typeof opener.checkVisibility !== "function" ||
          opener.checkVisibility())
      ) {
        opener.focus();
      }
    },
    [],
  );
  // 別のスレッドへ替わったら作り直す（開いた要素・フォーカス・既読の状態を持ち越さない）
  return (
    <OpenThreadPane
      key={props.parentMessageId}
      {...props}
      openerRef={openerRef}
    />
  );
}
