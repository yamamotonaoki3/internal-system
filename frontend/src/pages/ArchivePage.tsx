// S-38 アーカイブ（#499）。全社員が開ける。行と理由の範囲はサーバーが判定する。
// 小見出し「アーカイブしたチャンネル」。並びはアーカイブした日時の新しい順（サーバーが決める）。絞り込みはない。
// 復元のダイアログと対象はページの状態に持ち、表の外に描画する（一覧の取り直しで行が消えても、完了の表示が出るように）。
// 「アーカイブした案件」は #151。
import { useRef, useState } from "react";
import { Alert } from "../components/Alert";
import { Button } from "../components/Button";
import {
  ArchivedChannelTable,
  ChannelPurgeDialog,
  ChannelRestoreDialog,
  describeError,
  isApiError,
  useArchivedChannels,
  useConfirmedChannelName,
  type ArchivedChannel,
} from "../features/channels";

type Notice = {
  text: string;
  tone: "info" | "warning";
  /** 今も見えると確かめられたら、名前を出して文を差し替える対象 */
  restoredId?: string;
  /** 削除の受け付けの時点の名前と、その時点の一覧の失敗の回数 */
  purged?: { name: string; listFailures: number };
};

/** 復元した部屋の名前は今も見えると確かめられたとき、削除した部屋の名前は一覧が失敗していないときだけ出す */
function noticeText(
  { text, purged }: Notice,
  confirmedName: string | undefined,
  listFailures: number,
) {
  if (confirmedName !== undefined)
    return `チャンネル「${confirmedName}」を復元しました`;
  if (purged !== undefined && purged.listFailures === listFailures)
    return `チャンネル「${purged.name}」の削除を始めました。終わったら通知でお知らせします`;
  return text;
}

/** 取り直した一覧で、対象の操作がまだできるか */
function stillAllowed(
  items: ArchivedChannel[] | undefined,
  channelId: string,
  right: "canRestore" | "canPurge",
) {
  return items?.some((item) => item.id === channelId && item[right]) ?? false;
}

export function ArchivePage() {
  const [target, setTarget] = useState<ArchivedChannel | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{
    channel: ArchivedChannel;
    opener: HTMLButtonElement;
  } | null>(null);
  const [purgedIds, setPurgedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const {
    channels,
    listFailures,
    isConfirmedSinceMount,
    watchLoss,
    reloadFromFirstPage,
  } = useArchivedChannels();
  // 取得に失敗した一覧の旧い行は、確認の描画・再認証・送信の可否にも使わない（C-240）。
  const currentItems = channels.isError
    ? undefined
    : channels.data?.pages.flatMap((page) => page.items);
  // 一覧を読めない間は名前の確かめをやめ、読めるようになってから確かめ直す。
  const restoredName = useConfirmedChannelName(
    currentItems === undefined ? undefined : notice?.restoredId,
    listFailures,
  );
  const listError = channels.error;
  const listAccessDenied =
    isApiError(listError) && [401, 403, 404].includes(listError.status);

  /** 完了せずに閉じた（409 などの後を含む）：最新の一覧を取り直す */
  function closeDialog() {
    setTarget(null);
    void channels.refetch();
  }

  /** 開いた復元の確認の対象が、最新の一覧で復元できなくなった（名前は出さない） */
  function handleRestoreLost() {
    setTarget(null);
    // 一時的な取得の失敗は、一覧の場所のエラーで知らせる（復元できないとは限らない）
    if (channels.isError && !listAccessDenied) return;
    setNotice({
      tone: "warning",
      text: "このチャンネルは復元できなくなりました",
    });
  }

  function handleRestoreFailure() {
    setTarget(null);
    setNotice({ tone: "warning", text: "チャンネルを復元できませんでした" });
  }

  function handleRestoreDenial() {
    setTarget(null);
    setNotice({
      tone: "warning",
      text: "チャンネルを復元する権限がありません",
    });
    void reloadFromFirstPage();
  }

  function handlePurgeDenial() {
    setPurgeTarget(null);
    setNotice({
      tone: "warning",
      text: "チャンネルを削除する権限がありません",
    });
    void reloadFromFirstPage();
  }

  function listContent() {
    if (channels.isError)
      return (
        <Alert tone="error" role="alert">
          <p className="mb-2">{describeError(channels.error)}</p>
          <Button
            variant="secondary"
            // 失敗した追加のページだけを取り直すと、資格を失った旧いページが残る（C-240）。
            onClick={() => void reloadFromFirstPage()}
          >
            再読み込み
          </Button>
        </Alert>
      );
    // この画面を開いた後の取得で閲覧資格が確かめられるまで、名前と理由を表示しない。
    if (!isConfirmedSinceMount || currentItems === undefined)
      return <p role="status">読み込み中です</p>;
    const items = currentItems.filter(({ id }) => !purgedIds.has(id));
    if (items.length === 0) return <p>アーカイブしたチャンネルはありません</p>;
    return (
      <>
        <ArchivedChannelTable
          items={items}
          onRestore={(channel) => {
            setNotice(null);
            setTarget(channel);
          }}
          onPurge={(channel, opener) => {
            // 結果を待っている確認がある間は、開き直さない（二重に送らない）
            if (purgeTarget !== null) return;
            setNotice(null);
            setPurgeTarget({ channel, opener });
          }}
        />
        {channels.hasNextPage && (
          <Button
            variant="secondary"
            disabled={channels.isFetchingNextPage}
            onClick={() => void channels.fetchNextPage()}
          >
            さらに読み込む
          </Button>
        )}
      </>
    );
  }

  return (
    <section className="mx-auto max-w-5xl rounded-lg bg-surface p-4 md:p-6">
      <h1 className="mb-4 text-2xl font-bold">アーカイブ</h1>
      {notice !== null && (
        <Alert
          tone={notice.tone}
          role={notice.tone === "warning" ? "alert" : "status"}
        >
          {noticeText(notice, restoredName, listFailures)}
        </Alert>
      )}
      <h2 ref={heading} tabIndex={-1} className="mb-2 text-xl font-bold">
        アーカイブしたチャンネル
      </h2>
      {listContent()}
      {target !== null && (
        <ChannelRestoreDialog
          channelId={target.id}
          channelName={target.name}
          version={target.version}
          eligible={stillAllowed(currentItems, target.id, "canRestore")}
          listFailed={channels.isError}
          onClose={closeDialog}
          onIneligible={handleRestoreLost}
          onForbidden={handleRestoreDenial}
          onFailed={handleRestoreFailure}
          watchLoss={() => watchLoss(target.id, "canRestore")}
          onRestored={(lost) => {
            setNotice({
              tone: "info",
              text: "チャンネルを復元しました",
              restoredId: lost ? undefined : target.id,
            });
            setTarget(null);
          }}
        />
      )}
      {purgeTarget !== null && (
        <ChannelPurgeDialog
          channelId={purgeTarget.channel.id}
          channelName={purgeTarget.channel.name}
          version={purgeTarget.channel.version}
          opener={purgeTarget.opener}
          focusFallback={heading}
          eligible={stillAllowed(
            currentItems,
            purgeTarget.channel.id,
            "canPurge",
          )}
          listFailed={channels.isError}
          watchLoss={() => watchLoss(purgeTarget.channel.id, "canPurge")}
          // 送る前に資格を失った確認は閉じ、資格が戻っても入力を復元しない
          onIneligible={() => setPurgeTarget(null)}
          onForbidden={handlePurgeDenial}
          onFailed={() => {
            setPurgeTarget(null);
            setNotice({
              tone: "warning",
              text: "チャンネルを削除できませんでした",
            });
          }}
          onClose={() => {
            setPurgeTarget(null);
            void channels.refetch();
          }}
          onPurged={(lost) => {
            setPurgedIds(
              (previous) => new Set([...previous, purgeTarget.channel.id]),
            );
            setNotice({
              tone: "info",
              text: "チャンネルの削除を始めました。終わったら通知でお知らせします",
              purged: lost
                ? undefined
                : { name: purgeTarget.channel.name, listFailures },
            });
            setPurgeTarget(null);
          }}
        />
      )}
    </section>
  );
}
