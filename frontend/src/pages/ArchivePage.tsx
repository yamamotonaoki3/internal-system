// S-38 アーカイブ（#143-b。全体管理者は全件、部署のオーナーは自部署の範囲。表示の制御であり、認可はサーバーが毎回行う）。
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
  type ArchivedChannel,
} from "../features/channels";

export function ArchivePage() {
  const [target, setTarget] = useState<ArchivedChannel | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{
    channel: ArchivedChannel;
    opener: HTMLButtonElement;
  } | null>(null);
  const [purgedIds, setPurgedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [notice, setNotice] = useState<{
    text: string;
    tone: "info" | "warning";
  } | null>(null);
  const [waitingForFreshList, setWaitingForFreshList] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const channels = useArchivedChannels();
  const currentItems = channels.data?.pages.flatMap((page) => page.items);
  const listError = channels.error;
  const listAccessDenied =
    isApiError(listError) && [401, 403, 404].includes(listError.status);
  // 再取得で資格が消えた確認は閉じ、資格が戻っても入力を復元しない。
  if (
    purgeTarget !== null &&
    (listAccessDenied ||
      !currentItems?.some(
        ({ id, canPurge }) => id === purgeTarget.channel.id && canPurge,
      ))
  )
    setPurgeTarget(null);

  /** 完了せずに閉じた（409 などの後を含む）：最新の一覧を取り直す */
  function closeDialog() {
    setTarget(null);
    void channels.refetch();
  }

  async function refetchAfterPurgeDenial() {
    if ((await channels.refetch()).isSuccess) setWaitingForFreshList(false);
  }

  function handlePurgeDenial() {
    setPurgeTarget(null);
    setWaitingForFreshList(true);
    setNotice({
      tone: "warning",
      text: "チャンネルを削除する権限がありません",
    });
    void refetchAfterPurgeDenial();
  }

  function listContent() {
    if (channels.isError)
      return (
        <Alert tone="error" role="alert">
          <p className="mb-2">{describeError(channels.error)}</p>
          <Button
            variant="secondary"
            onClick={() => {
              if (waitingForFreshList) void refetchAfterPurgeDenial();
              else if (channels.isFetchNextPageError)
                void channels.fetchNextPage();
              else void channels.refetch();
            }}
          >
            再読み込み
          </Button>
        </Alert>
      );
    if (waitingForFreshList || currentItems === undefined)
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
          {notice.text}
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
          onClose={closeDialog}
          onRestored={() => {
            setNotice({
              tone: "info",
              text: `チャンネル「${target.name}」を復元しました`,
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
          onForbidden={handlePurgeDenial}
          onClose={() => {
            setPurgeTarget(null);
            void channels.refetch();
          }}
          onPurged={() => {
            setPurgedIds(
              (previous) => new Set([...previous, purgeTarget.channel.id]),
            );
            setNotice({
              tone: "info",
              text: `チャンネル「${purgeTarget.channel.name}」の削除を始めました。終わったら通知でお知らせします`,
            });
            setPurgeTarget(null);
          }}
        />
      )}
    </section>
  );
}
