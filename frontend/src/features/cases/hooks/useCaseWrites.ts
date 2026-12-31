// 参加者の追加・削除（退出）と納期の変更（#147 の 147-B）、添付の公開範囲の変更（#148）。成功しても失敗しても、案件のキャッシュ（caseKeys.all）を取り直す
// （失敗は、ほかの人の操作で状態が変わったことによる場合があるため）。
import {
  useMutation,
  useQueryClient,
  type InfiniteData,
  type MutationFilters,
  type Query,
  type QueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import type { PublicationVisibility } from "../../../../../shared/attachment-rules";
import type { PersonalItem } from "../../../../../shared/personal-space-rules";
import { setQueryDataUnlessBlocked } from "../../../lib/query-write-guard";
import {
  announceCaseAccessLoss,
  noteDraftsRemain,
  requestAccessLossReload,
} from "../../access-loss";
import { caseRequestKeys } from "../../case-requests/form-parts";
import { channelKeys } from "../../channels";
import {
  DraftStorageUnavailableError,
  hasRoomDraftsWrittenAfter,
  openDraftStorage,
  removeRoomDrafts,
} from "../../drafts";
import { messageKeys, messageMutationKeys } from "../../messages";
import { personalSpaceKeys } from "../../personal-space";
import { searchKeys } from "../../search/keys";
import { threadKeys } from "../../threads";
import { forgetUnreadCaseRows, unreadKeys } from "../../unread";
import {
  addCaseParticipant,
  changeAttachmentVisibility,
  changeCaseDueDate,
  closeCase,
  editCase,
  removeCaseParticipant,
  reopenCase,
  type CaseEditBody,
  type CasePage,
  type CaseDetail,
  type CaseReopenBody,
  type CaseSummary,
} from "../api/case-api";
import {
  CASE_KEY_USER_ID_INDEX,
  caseKeys,
  caseMutationKeys,
} from "../api/query-keys";

export function useAddCaseParticipant(caseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (userId: string) => addCaseParticipant(caseId, userId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  });
}

/** TODO の削除済みの一覧（exact）と履歴（TODO ごとのキーなので案件までの前方一致。ほかの案件の分は残す）。149-C */
function todoHistoryFilters(userId: string, caseId: string): QueryFilters[] {
  return [
    { queryKey: caseKeys.deletedTodos(userId, caseId), exact: true },
    { queryKey: caseKeys.caseTodoEvents(userId, caseId) },
  ];
}

/** 自分のスレッドの一覧の行（親の本文を含む）。ここでは部屋の ID だけを見る */
type ThreadListData = InfiniteData<{ items: { room: { id: string } }[] }>;

/** 自分のスレッドの一覧から、その部屋の行だけを除く（別の部屋の行は残す） */
function stripThreadRows(queryClient: QueryClient, roomId: string): void {
  // 取得エラー中も一覧には取得済みの行が出るため、資格を失った部屋の行はここで取り除く。
  queryClient.setQueryData<ThreadListData>(threadKeys.list, (previous) =>
    previous === undefined
      ? undefined
      : {
          ...previous,
          pages: previous.pages.map((page) => ({
            ...page,
            items: page.items.filter((item) => item.room.id !== roomId),
          })),
        },
  );
}

/** 未読の件数から、その部屋の分だけを除く（ほかの部屋の件数は残す） */
function stripUnreadCount(queryClient: QueryClient, roomId: string): void {
  // 取得エラー中は件数の非表示を保ち、次に成功した取得に表示を委ねる。
  setQueryDataUnlessBlocked<ReadonlyMap<string, number>>(
    queryClient,
    unreadKeys.counts,
    (previous) => {
      if (previous === undefined || !previous.has(roomId)) return previous;
      const counts = new Map(previous);
      counts.delete(roomId);
      return counts;
    },
    { blockWhileFetching: false },
  );
}

/**
 * この案件の、完了した操作を MutationCache から取り除く（応答・変数に、TODO の題名・担当者の名前・説明などを含むため）。
 * 部屋が分かれば、その部屋の投稿・返信・決定事項の共有の記録（変数に本文を含む。#551）も、キーの完全な一致で同じに扱う。
 * 部屋が分からないときは、投稿の記録を回収しない（どの部屋のものか決められず、全部の部屋を対象にしないため）。
 * 進行中の操作は取り消さず残す（ADR-0030。成功の処理も最後まで行う）。ほかの案件・ほかの部屋の操作は残す
 */
function forgetSettledMutations(
  queryClient: QueryClient,
  caseId: string,
  roomId: string | null,
) {
  const mutationCache = queryClient.getMutationCache();
  const pending = new Set<unknown>();
  const filters: MutationFilters[] = [
    { mutationKey: caseMutationKeys.todoWrite(caseId) },
    { mutationKey: caseMutationKeys.write(caseId) },
    ...(roomId === null
      ? []
      : [{ mutationKey: messageMutationKeys.post(roomId), exact: true }]),
  ];
  for (const filter of filters)
    for (const mutation of mutationCache.findAll(filter))
      if (mutation.state.status === "pending") pending.add(mutation);
      else mutationCache.remove(mutation);
  if (pending.size === 0) return;
  // 進行中だった操作は、完了した時点で（後処理が走った後に）取り除く。対象がなくなったら購読を終える
  const unsubscribe = mutationCache.subscribe((event) => {
    if (event.type !== "updated" && event.type !== "removed") return;
    const { mutation } = event;
    if (!pending.has(mutation)) return;
    if (event.type === "updated") {
      if (mutation.state.status === "pending") return;
      mutationCache.remove(mutation);
    }
    pending.delete(mutation);
    if (pending.size === 0) unsubscribe();
  });
}

/**
 * 閲覧の資格を失った（または確かめられない）案件の中身のキャッシュを取り除く（進行中の取得も取り消す）：
 * 詳細・TODO・添付の一覧（外された人にファイル名を残さない）・TODO の履歴・削除済みの TODO・決定事項の共有の確かめと、この案件の完了した操作（MutationCache）。
 * 部屋が分かっていれば、その部屋の投稿・返信・共有の完了した操作の記録、その部屋のメッセージ・スレッド（threads の説明を参照）・
 * メンションの候補とチャンネルの詳細（どちらも部屋の参加者の名前）も取り除き、自分のスレッドの一覧（親の本文）と未読の件数から、その部屋の分だけを除く。
 * 通知一覧の未読の行は、部屋が分からない場合も案件 ID で除く。
 * 開き直したとき、再取得の応答を待つ間に前の説明・参加者・やり取りを出さないため（コードレビュー1回目の重大1・#308 AC-2・#323）
 */
export function forgetCaseContent(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null = null,
  /**
   * スレッドの取り除き方。"all"（表示中から呼ぶとき）：キーで部屋を絞れないので前方一致ですべて（データのない、取得の途中のものも）。
   * "room"（画面を離れた後）：移動先のスレッドを巻き込まないため、データ（親のメッセージ）の部屋がこの部屋のものだけ
   */
  threads: "all" | "room" = "all",
): Promise<void> {
  // 取り除きは、この呼び出しの中で（同期に）済ませる。取り消しの完了は待たない
  const exactKeys: QueryFilters[] = [
    caseKeys.detail(userId, caseId),
    caseKeys.todos(userId, caseId),
    caseKeys.attachments(userId, caseId),
  ].map((queryKey) => ({ queryKey, exact: true }));
  const roomFilters: QueryFilters[] =
    roomId === null
      ? []
      : [
          { queryKey: messageKeys.room(roomId) },
          threads === "all"
            ? { queryKey: ["messages", "thread"] }
            : {
                queryKey: ["messages", "thread"],
                predicate: (query) => isRoomThread(query, roomId),
              },
          // 入力の文字ごとのキーなので、部屋までの前方一致
          { queryKey: messageKeys.roomMentionCandidates(roomId) },
          { queryKey: channelKeys.detail(roomId), exact: true },
        ];
  const cancelled = [
    ...exactKeys,
    ...todoHistoryFilters(userId, caseId),
    ...roomFilters,
  ].map((filters) => {
    const cancelling = queryClient.cancelQueries(filters);
    queryClient.removeQueries(filters);
    return cancelling;
  });
  cancelled.push(forgetSearchResults(queryClient, userId));
  cancelled.push(forgetUnreadCaseRows(queryClient, caseId));
  cancelled.push(forgetDecisionShareChecks(queryClient, userId, caseId));
  forgetSettledMutations(queryClient, caseId, roomId);
  if (roomId === null) return Promise.all(cancelled).then(() => undefined);
  stripUnreadCount(queryClient, roomId);
  // スレッドの一覧は、ほかの部屋の行を残すため取り除かない。取得の途中なら取り消す（後から届いた応答で、この部屋の行を書き戻させない）
  const threadsCancelled = queryClient
    .cancelQueries({ queryKey: threadKeys.list, exact: true })
    .then(() => stripThreadRows(queryClient, roomId));
  stripThreadRows(queryClient, roomId);
  return Promise.all([...cancelled, threadsCancelled]).then(() => undefined);
}

/**
 * 決定事項の共有の確かめ（#561。開くたびの全部の回。案件の件名・番号を持つ）を捨てる（#551）。取得中は取り消し（後から届いた答えを書き戻させない）、
 * 開いている確認画面の値も初期の状態に戻して知らせる（removeQueries だけでは、表示中の画面に件名・番号が残る）。
 * 取り直さない：資格を失った・アーカイブされた案件の確かめを取り直すと、その 404 で確定の入口にもう一度渡るため。
 * 失敗の答え（拒否・404 など）は件名・番号を出さず、確認画面がその答えで中止を伝えるので、状態を変えない（初期に戻すと案内が消える）
 */
function forgetDecisionShareChecks(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): Promise<void> {
  const filters: QueryFilters = {
    queryKey: caseKeys.decisionShareChecks(userId, caseId),
  };
  const cancelling = queryClient.cancelQueries(filters);
  for (const query of queryClient.getQueryCache().findAll(filters))
    if (query.state.status !== "error") query.reset();
  queryClient.removeQueries({ ...filters, type: "inactive" });
  return cancelling;
}

function isRoomThread(query: Query, roomId: string): boolean {
  return (
    (query.state.data as { parent?: { roomId?: unknown } } | undefined)?.parent
      ?.roomId === roomId
  );
}

/**
 * 表示中の、この部屋のスレッドの返信を、進行中の取得ごと取り消して初期の状態に戻す（表示中の購読先に知らせ、前の本文を描かせない。表示中のものは取り直す）。
 * 本人のアーカイブの記録がある案件で、見張りの片付け（forgetCaseContent。取り除く）より先に呼ぶ：取り除いた後では、成功の後片付け
 * （resetArchivedRoomThreads）が対象を見つけられず、読み込み直しも行わないので、前の本文が画面に残るため（#151 静的レビュー K3）。取り消しの完了だけを待つ
 */
export function resetShownRoomThreads(
  queryClient: QueryClient,
  roomId: string,
): Promise<void> {
  const filters: QueryFilters = {
    queryKey: messageKeys.allThreads(),
    predicate: (query) =>
      query.getObserversCount() > 0 && isRoomThread(query, roomId),
  };
  const cancelling = queryClient.cancelQueries(filters);
  void queryClient.resetQueries(filters);
  return cancelling;
}

/** キャッシュにある、この案件の部屋の ID（詳細、なければ概要から）。退出の後片付けで詳細が先に消えるので、その前に求めておく */
export function cachedCaseRoomId(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): string | null {
  return (
    queryClient.getQueryData<CaseDetail>(caseKeys.detail(userId, caseId))
      ?.channelId ??
    queryClient.getQueryData<CaseSummary>(caseKeys.summary(userId, caseId))
      ?.channelId ??
    null
  );
}

/**
 * 検索の結果（#155）の片付け。どの案件の部屋の抜粋が入っているかをキーから決められないため、その利用者の分を全部対象にする。
 * removeQueries はキャッシュから外すだけで、表示中の画面（購読先）に知らせず、前の抜粋が描かれたまま残る。
 * そのため、表示していない分は取り除き、表示中の分は resetQueries でデータを消して購読先に知らせ、いまの資格で取り直す。
 * 取り直しの完了は待たない（取り消しの完了だけを待つ）
 */
function forgetSearchResults(
  queryClient: QueryClient,
  userId: string,
): Promise<void> {
  const filters = { queryKey: searchKeys.user(userId) };
  const cancelling = queryClient.cancelQueries(filters);
  queryClient.removeQueries({ ...filters, type: "inactive" });
  void queryClient.resetQueries(filters);
  return cancelling;
}

/**
 * 閲覧の資格を失った案件のキャッシュを片付ける：概要を非参加に書き換えてから、中身を取り除き（forgetCaseContent）、ほかには古い印だけを付ける。
 * 本人の退出（画面を離れた後に呼ぶ）と、表示中に外されたことを見つけたとき（#308。useCaseAccessLoss）の両方が使う。
 * 概要の書き換えを先にする：表示中でも、表示の部品が非参加の概要で描き、詳細を取りにいかない（空の入れ物は作られうるが、データはない）
 */
export function forgetCaseAfterLeave(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null = null,
  threads: "all" | "room" = "all",
): Promise<void> {
  queryClient.setQueryData<CaseSummary>(
    caseKeys.summary(userId, caseId),
    (previous) =>
      previous === undefined
        ? undefined
        : {
            ...asOutsider(previous),
            participantCount: previous.canManage
              ? previous.participantCount
              : null,
            canEditDueDate: previous.canManage && previous.canEditDueDate,
          },
  );
  const listsCancelled = forgetCaseInLists(queryClient, userId, caseId);
  const removed = forgetCaseContent(
    queryClient,
    userId,
    caseId,
    roomId,
    threads,
  );
  const invalidated = queryClient.invalidateQueries({
    queryKey: caseKeys.all,
    refetchType: "none",
  });
  return Promise.all([listsCancelled, removed, invalidated]).then(
    () => undefined,
  );
}

/** サーバーが非参加者に返す形に合わせ、参加者だけの値（最終更新・部屋の ID）を消す */
function asOutsider(item: CaseSummary): CaseSummary {
  return {
    ...item,
    isParticipant: false,
    lastActivityAt: null,
    channelId: null,
  };
}

/** その利用者の、案件の一覧（参加中・すべての案件、状態ごと）すべて */
function caseListFilters(userId: string): QueryFilters {
  return { queryKey: ["cases", "list", userId] };
}

/**
 * その利用者の案件の一覧に、古い印だけを付ける（行は書き換えず、進行中の取得も取り消さない）。
 * 表示中の一覧は取り直され、表示していない一覧は次に開いたときに取り直される
 */
export function invalidateCaseLists(
  queryClient: QueryClient,
  userId: string,
): Promise<void> {
  // 進行中の取得は取り消さず、その結果を待つ（cancelRefetch: false）
  return queryClient.invalidateQueries(caseListFilters(userId), {
    cancelRefetch: false,
  });
}

/**
 * その利用者の一覧のキャッシュから、資格を失った案件の参加者だけの値を、同期で消す：「参加中」の一覧（サイドバーも同じ一覧）からは行を除き、
 * 「すべての案件」の一覧では非参加の形にする。進行中の取得は先に取り消す（後から古い行を書き戻させないため）。取り直しは古い印に任せる
 */
export function forgetCaseInLists(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  /** "outsider"（既定）：すべての案件の行は非参加の形にする。"remove"：どの一覧からも行ごと外す（アーカイブ：件名・番号も残さない） */
  mode: "outsider" | "remove" = "outsider",
): Promise<void> {
  const filters = caseListFilters(userId);
  // まだデータのない一覧は、取り消すと読み込み中のまま止まるので、表示中なら取り直す（取り消した古い応答は書き戻されない）
  const cancelling = queryClient.cancelQueries(filters).then(() =>
    queryClient.refetchQueries({
      ...filters,
      predicate: (query) =>
        query.state.data === undefined && query.getObserversCount() > 0,
    }),
  );
  for (const [queryKey] of queryClient.getQueriesData(filters)) {
    const joined =
      mode === "remove" || queryKey[CASE_KEY_USER_ID_INDEX + 1] === "joined";
    queryClient.setQueryData<InfiniteData<CasePage>>(queryKey, (previous) =>
      previous === undefined
        ? undefined
        : {
            ...previous,
            pages: previous.pages.map((page) => ({
              ...page,
              items: joined
                ? page.items.filter((item) => item.id !== caseId)
                : page.items.map((item) =>
                    item.id === caseId ? asOutsider(item) : item,
                  ),
            })),
          },
    );
  }
  return cancelling;
}

/**
 * アーカイブされた部屋のスレッドの返信を、確定の前の本文ごと戻さない（#151 レビュー5回目 重大2・表K3）：
 * データの部屋がこの部屋のもの（取得済み）と、まだデータが無く部屋が分からない取得の途中のものを、進行中の取得ごと取り消して初期の状態に戻す。
 * 取り消した取得の応答（確定の前の本文）は書き戻されない。resetQueries は表示中の購読先にも知らせ、表示中のものは取り直す
 * （removeQueries では、表示中の画面に前の本文が残る）。別の部屋の取得済みのスレッドには触れない。取り消しの完了だけを待つ
 */
function resetArchivedRoomThreads(
  queryClient: QueryClient,
  roomId: string | null,
): Promise<void> {
  if (roomId === null) return Promise.resolve();
  const targets = new Set(
    queryClient
      .getQueryCache()
      .findAll({ queryKey: messageKeys.allThreads() })
      .filter((query) => {
        const data = query.state.data as
          { parent?: { roomId?: unknown } } | undefined;
        return data === undefined
          ? query.state.fetchStatus === "fetching"
          : data.parent?.roomId === roomId;
      }),
  );
  if (targets.size === 0) return Promise.resolve();
  const filters: QueryFilters = {
    queryKey: messageKeys.allThreads(),
    predicate: (query) => targets.has(query),
  };
  const cancelling = queryClient.cancelQueries(filters);
  void queryClient.resetQueries(filters);
  return cancelling;
}

type PersonalItemPages = { items: PersonalItem[]; hasMore: boolean };

/** 整理スペースの項目が、アーカイブされた案件そのもの、またはその部屋のメッセージ・ファイルか（取得済みで表示できる状態のものだけ） */
function isArchivedPersonalItem(
  item: PersonalItem,
  caseId: string,
  roomId: string | null,
): boolean {
  if (item.sourceStatus !== "available") return false;
  if (item.targetType === "case") return item.destination.caseId === caseId;
  if (item.targetType === "message" || item.targetType === "file")
    return roomId !== null && item.destination.roomId === roomId;
  return false;
}

/** サーバーがアーカイブされた部屋の項目に返すのと同じ形（表示の内容・移動先なし） */
function asArchivedPersonalItem(item: PersonalItem): PersonalItem {
  const { itemId, targetId, folderId, registeredAt, targetType } = item;
  return {
    itemId,
    targetId,
    folderId,
    registeredAt,
    targetType,
    sourceStatus: "archived",
    display: null,
    destination: null,
  };
}

/**
 * 整理スペースに、アーカイブされた案件の件名・案件番号・リンクと、その部屋のメッセージ・ファイルの内容を残さない（#151 レビュー5回目 重大3・表K12）。
 * 進行中の取得（確定の前の内容を返しうる）を取り消してから、取得済みの一覧の該当する項目をサーバーと同じ「アーカイブされた」形に書き換えて、
 * 表示中の購読先に知らせる。取得が失敗した状態の一覧は、書き換えで成功に変えず、初期の状態に戻す。そのうえで、表示中のものはサーバーから取り直す。
 * 別の案件・別の部屋の項目はそのまま残す
 */
function hideArchivedPersonalItems(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null,
): Promise<void> {
  const filters: QueryFilters = {
    queryKey: personalSpaceKeys.itemsAll(userId),
  };
  const cancelling = queryClient.cancelQueries(filters);
  const failed: unknown[] = [];
  for (const query of queryClient.getQueryCache().findAll(filters)) {
    const data = query.state.data as PersonalItemPages | undefined;
    if (
      data === undefined ||
      !data.items.some((item) => isArchivedPersonalItem(item, caseId, roomId))
    )
      continue;
    // 取得が失敗した状態は、手書きで成功に変えない（Issue #431 の守りを通す。進行中の取得は上で取り消し済み）
    const block = setQueryDataUnlessBlocked<PersonalItemPages>(
      queryClient,
      query.queryKey,
      (previous) =>
        previous && {
          ...previous,
          items: previous.items.map((item) =>
            isArchivedPersonalItem(item, caseId, roomId)
              ? asArchivedPersonalItem(item)
              : item,
          ),
        },
      { blockWhileFetching: false },
    );
    if (block !== null) failed.push(query);
  }
  if (failed.length > 0)
    void queryClient.resetQueries({
      ...filters,
      predicate: (query) => failed.includes(query),
    });
  // 取り直しの完了は待たない（取り消しの完了だけを待つ。forgetCaseSummary と同じ）
  void queryClient.invalidateQueries(filters);
  return cancelling;
}

/**
 * アーカイブされた案件（#151）の片付け：中身（forgetCaseContent。スレッドはこの部屋の分だけ）と、一覧の行（参加中・すべての案件の全ページから、件名・番号ごと同期で外す）。
 * 資格を失ったのではないので、読み込み直し・下書きの消去はしない。概要は案内のために残す。呼び出し側は、部屋の ID を
 * 詳細 → 概要の部屋 → 最後に分かった部屋の順で決めて渡す（分からなければ null）
 */
export function forgetArchivedCase(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  roomId: string | null,
): Promise<void> {
  // スレッドは、中身の片付けより先に扱う（中身の片付けは、部屋が分かるデータのあるスレッドを、購読先に知らせずに外すため）
  const threadsReset = resetArchivedRoomThreads(queryClient, roomId);
  return Promise.all([
    threadsReset,
    hideArchivedPersonalItems(queryClient, userId, caseId, roomId),
    forgetCaseContent(queryClient, userId, caseId, roomId, "room"),
    forgetCaseInLists(queryClient, userId, caseId, "remove"),
  ]).then(() => undefined);
}

/**
 * 案件の概要を、進行中の取得ごと取り消して、この呼び出しの中で捨てる（本人のアーカイブの成功。#151 レビュー2回目 S2・3回目 T1）。
 * 取り消した取得の応答は書き戻されない。resetQueries でデータを消して、表示中の購読先にも知らせる
 * （removeQueries では、表示中の画面に前の件名・案件番号が残る）。表示中の取り直しの完了は待たない（取り消しの完了だけを待つ）。
 * 概要は、取得で本物の archived を受けた経路では案内のために残すので、forgetArchivedCase には入れない
 */
export function forgetCaseSummary(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): Promise<void> {
  const filters: QueryFilters = {
    queryKey: caseKeys.summary(userId, caseId),
    exact: true,
  };
  const cancelling = queryClient.cancelQueries(filters);
  // 取り直しの失敗（404）は、画面の側が扱う
  void queryClient.resetQueries(filters);
  return cancelling;
}

/**
 * 資格を失った案件の部屋の、持ち主の端末の下書き（部屋への投稿と、その部屋のスレッドの返信）を消す（#340・C-207）。
 * 下書きは取り直せないので、喪失が確定したときだけ呼ぶ（forgetCaseContent には入れない：確かめられない片付けからも呼ばれるため）。
 * 部屋の ID が分からないときは、何もしない。保存先を開けない・使えないときは、保存した後に使えなくなった可能性があるので failed。
 * ほかの例外は受け止めない
 */
export function forgetCaseRoomDrafts(
  userId: string,
  roomId: string | null,
  /** この時刻より後に書かれた下書きは残す（removeRoomDrafts。省くとすべて消す） */
  writtenUpTo?: number,
): "removed" | "kept" | "failed" {
  if (roomId === null) return "removed";
  const storage = openDraftStorage();
  if (storage === null) return "failed";
  try {
    return removeRoomDrafts(storage, userId, roomId, writtenUpTo) > 0
      ? "kept"
      : "removed";
  } catch (error) {
    if (error instanceof DraftStorageUnavailableError) return "failed";
    throw error;
  }
}

/**
 * その部屋の持ち主の下書きに、その時刻より後に書かれたものがあるか（#151 再レビュー 重大2）。
 * 保存先を開けない・使えないときは unreadable（「無い」にしない。#151 再レビュー 指摘2：一時的な拒否の後に回復すると、
 * 後に書かれた下書きを見落としたまま消してしまうため）。ほかの例外は受け止めない
 */
export function caseRoomDraftsWrittenAfter(
  userId: string,
  roomId: string,
  time: number,
): "some" | "none" | "unreadable" {
  const storage = openDraftStorage();
  if (storage === null) return "unreadable";
  try {
    return hasRoomDraftsWrittenAfter(storage, userId, roomId, time)
      ? "some"
      : "none";
  } catch (error) {
    if (error instanceof DraftStorageUnavailableError) return "unreadable";
    throw error;
  }
}

/** 読み込み直しを求めた後に呼ぶ。消せなかったら、読み込み直した後の知らせで伝える（同じ持ち主の待機にだけ印が付く） */
export function forgetCaseRoomDraftsAfterLoss(
  ownerId: string,
  roomId: string | null,
): void {
  if (forgetCaseRoomDrafts(ownerId, roomId) === "failed")
    noteDraftsRemain(ownerId);
}

/**
 * 削除・本人の退出。退出に成功したら、画面が生きているかに依らず、ここ（定義の側）で forgetCaseAfterLeave を行う
 * （応答の前に画面を離れると、mutate に渡した onSuccess は呼ばれないため。コードレビュー2回目）。対象は、操作したときの利用者（actorId）と案件。
 * 画面が表示中なら、概要が非参加になって前の詳細は出ず、画面が外れるときに useParticipantWrites がもう一度片付ける。失敗したときは消さない
 */
export function useRemoveCaseParticipant(caseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (input: {
      userId: string;
      self: boolean;
      actorId: string;
      /** 退出の前に求めた部屋の ID（cachedCaseRoomId）。部屋のキャッシュも片付ける */
      roomId: string | null;
    }) => removeCaseParticipant(caseId, input.userId),
    onSuccess: (_data, input) => {
      if (!input.self) return undefined;
      // 片付けより先に求める：片付けが概要を非参加に書くと、喪失（lost）としても求められるが、同じ持ち主の待機に合流して left のまま（#338）
      void requestAccessLossReload(queryClient, {
        ownerId: input.actorId,
        reason: "left",
        leftCasePath: `/cases/${encodeURIComponent(caseId)}`,
      });
      // ほかのタブへ知らせる（#341）。送る処理は投げないので、続く下書きの消去を止めない
      announceCaseAccessLoss({ userId: input.actorId, caseId });
      const forgotten = forgetCaseAfterLeave(
        queryClient,
        input.actorId,
        caseId,
        input.roomId,
      );
      // 退出の成功（サーバーの答え）を根拠にした確定なので、その部屋の下書きも消す（利用者の決定 2026-11-22 の Q1）
      forgetCaseRoomDraftsAfterLoss(input.actorId, input.roomId);
      return forgotten;
    },
    onSettled: (_data, error, input) =>
      error === null && input.self
        ? undefined
        : queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  });
}

export function useChangeCaseDueDate(caseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (dueDate: string | null) => changeCaseDueDate(caseId, dueDate),
    onSettled: () => queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  });
}

/**
 * 案件の内容の編集（#150 の 150-C）。成功しても失敗しても案件を取り直す。成功したら、件名・取引先が変わりうるので、
 * 類似件名の確認など申請のキャッシュも取り直す
 */
export function useEditCase(caseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (body: CaseEditBody) => editCase(caseId, body),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: caseRequestKeys.all }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  });
}

/** 添付の公開範囲の変更。1行を書き換えず取り直す（一覧のページと続きの位置を崩さない） */
export function useChangeAttachmentVisibility(caseId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (input: {
      attachmentId: string;
      publicationVisibility: PublicationVisibility;
    }) =>
      changeAttachmentVisibility(
        input.attachmentId,
        input.publicationVisibility,
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: caseKeys.all }),
  });
}

/**
 * 終了・再開（再開は参加者の選び直しの本文つき）。成功しても失敗しても、案件と、その案件の部屋のメッセージ・開いているスレッドを取り直す。
 * スレッドの返信の可否は返信のキャッシュで決まるため、ポーリングを待たずに切り替える（スレッドのキーは部屋で絞れないので前方一致）
 */
export function useCaseStatusChange(caseId: string, roomId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: caseMutationKeys.write(caseId),
    mutationFn: (
      change: { to: "close" } | { to: "reopen"; body: CaseReopenBody },
    ) =>
      change.to === "close"
        ? closeCase(caseId)
        : reopenCase(caseId, change.body),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: caseKeys.all }),
        ...(roomId === null
          ? []
          : [
              queryClient.invalidateQueries({
                queryKey: messageKeys.room(roomId),
              }),
            ]),
        queryClient.invalidateQueries({
          queryKey: ["messages", "thread"],
        }),
      ]),
  });
}
