// 案件の画面（S-17）の外での、資格の喪失の見張り（#339。C-210）。Query の出来事を受ける購読は、QueryClient ごとにこの1つだけ。
// きっかけは3つ：取得済みの返信の 403・404／取得済みの部屋の 403・404／スレッド一覧の行の消失（行の消失だけでは確定しない）。
// 同じ利用者・案件の S-17（useCaseAccessLoss）が担当を登録していれば、きっかけをその担当へ渡し、ここでは確かめ・片付け・入口・合図・下書きの消去をしない
// （同じ出来事を2つの購読で受けて、後から打ち消し合う形にしないため）。担当が無ければ、概要を直接1回取って確かめ、画面の外の確定をする。
// 初回の概要（概要を一度も取得していない画面が、初回に非参加・404 を受ける場合）は、S-17 のフックが扱う（ここでは概要を確かめない）。
// 保つのは、担当・進行中の確かめ・合図を送った印・行の比較の元（{ parentId, caseId, roomId } だけ）。取得の実績は、その場のキャッシュから読む。
import {
  notifyManager,
  type Query,
  type QueryCacheNotifyEvent,
  type QueryClient,
} from "@tanstack/react-query";
import { isTransientReadFailure } from "../../lib/read-failure";
import {
  announceCaseAccessLoss,
  getAccessLossReloadState,
  holdAccessLossReload,
  isUserSwitchReloadRequested,
  noteDraftsRemain,
  requestAccessLossReload,
  withdrawAccessLoss,
} from "../access-loss";
import { captureLoginGeneration, matchLoginGeneration } from "../auth";
import { threadKeys } from "../threads";
import {
  caseIdOfRoom,
  repliesCaseRoom,
  sessionUserId,
  threadListRows,
  type ThreadListRow,
} from "./case-access-evidence";
import {
  verifyBySummaryFetch,
  type CaseAccessVerdict,
} from "./case-access-verification";
import {
  afterOwnArchive,
  hasOwnArchive,
  ownArchiveVerdict,
  resetOwnArchiveForNewParticipation,
} from "./case-own-archive";
import { isApiError } from "./describe-error";
import {
  forgetCaseAfterLeave,
  forgetCaseContent,
  forgetArchivedCase,
  forgetCaseRoomDrafts,
  caseRoomDraftsWrittenAfter,
  forgetCaseSummary,
  resetShownRoomThreads,
} from "./hooks/useCaseWrites";

const ACCESS_LOSS_STATUSES: readonly number[] = [403, 404];
/** S-17 が見ていた、案件ごとの中身のキーの種類（["cases", 種類, 利用者, 案件, …]） */
const CASE_CONTENT_KINDS: readonly unknown[] = [
  "todos",
  "attachments",
  "deletedTodos",
  "todoEvents",
];

/** S-17 の担当。拒否のきっかけを受けて、S-17 の確かめ（概要の取り直し）を始める */
export type CaseAccessLossHandler = {
  userId: string;
  caseId: string;
  /** S-17 が表示している案件の部屋（分からなければ null） */
  roomId: string | null;
  /** content：中身の拒否／list：スレッド一覧の行の消失（確かめられないときの扱いが違う。計画 3 節） */
  onDenied: (route: CaseAccessLossRoute) => void;
};

export type CaseAccessLossRoute = "content" | "list";

/** 進行中の確かめ。経路は、途中に中身の拒否が届けば content に上がる（後から届いたきっかけを失わないため） */
export type CaseVerification = {
  readonly route: CaseAccessLossRoute;
  release: () => void;
};

/** 画面の外の確かめのきっかけ。content：返信・部屋の拒否／list：スレッド一覧の行の消失 */
type Candidate = {
  userId: string;
  caseId: string;
  roomId: string | null;
  route: CaseAccessLossRoute;
  /** 始めた時点の利用者の世代と、参加の期間（終わったときと副作用の直前に照らす） */
  generation: number;
  period: number;
  /**
   * 始めた時点のログインの世代（captureLoginGeneration）。別のタブで同じ利用者がログインし直すと、このタブの利用者・世代・期間は
   * 変わらないので、合図・下書きの消去の直前にこれで照らす（新しいセッションの下書きを消さない。#151 レビュー5回目 重大1）
   */
  login: string | null;
  /**
   * 喪失の根拠を得始めた時刻（Date.now。確かめの取得を始める前に控える）。これより後に書かれた下書きは消さない（#151 再レビュー 重大2：
   * 世代を書き換えられなかったログイン・別の文書・別のタブ・照合と消去の間の書き込みでも、根拠より後の下書きを、その根拠で消さない）
   */
  since: number;
  /** 根拠の番号（確かめを始めるときに振る。同じ時刻・同じ世代の別の根拠と見分ける。#151 再レビュー 550a4bfb ③） */
  evidenceId?: number;
};

/**
 * 利用者・案件ごとの、確定の副作用の印。参加の期間（period）は、参加者に戻ったと分かるたびに進める。
 * rechecking：別のログインと見分けた後の、いまのログインでの確かめ直しが進行中（重ねない。#151 質問48）
 */
type LossMarks = {
  period: number;
  announced: boolean;
  draftsHandled: boolean;
  rechecking: boolean;
  /** 進行中の確かめ直しを始めた根拠（同じ根拠の確定だけを合流させる。#151 再レビュー ab13afc3） */
  recheckEvidence: LossEvidence | null;
  /** 確かめ直しの最中に、別の根拠の確定が届いた（参加者の答えで取り下げず、もう一度確かめ直す） */
  reevaluate: boolean;
  /**
   * 確かめ直しの最中に合流した、別の根拠（#151 再レビュー 4878420a ④）。再参加の取得がこれらすべてより後に始めたものなら、
   * その取得で暫定の喪失を取り下げられる。参加の期間を進めるまで持つ
   */
  conflicts: LossEvidence[];
  /**
   * 参加者に戻ったと分かったが、暫定の喪失を決着させられず、参加の期間の更新を待たせている（#151 再レビュー 4878420a ④）。
   * 進行中の確かめ直し（必要なら競合の後に始め直したもの）の答えで決着させてから、期間を進める
   */
  deferredRejoin: boolean;
  /**
   * サーバーの答えを待っている確かめ直しの印（答えが届いたら外す）。答えの後の本人の操作の結果待ちの間は、再参加を待たせない
   * （従来どおり期間を進めて待ちを破棄する）
   */
  awaitingRecheck: object | null;
  /** 最後に始めた確かめ直しの番号（根拠の番号と同じ採番。参加者の取得がそれより後に始めたかを比べる。#151 再レビュー 1f93afbd ④） */
  recheckStartId: number | undefined;
  /**
   * 確かめ直しの最中に取得で届いた参加者の答えのうち、最後に始めた取得の開始の組（世代を読めないものも含む）。
   * これより前に始めた確かめ直しの喪失の答えでは、合図・消去をしない（後の参加を古い答えで覆さない。#151 再レビュー 1f93afbd ④）
   */
  latestParticipant: LossEvidence | null;
  /**
   * いまの参加の期間へ進めるときに、参加の証明に使った取得（確かめ直しを含む）の番号。前の期間で始めたが、これより後に始めた喪失の根拠は、
   * いまの期間へ引き継ぐ（期間の更新で捨てない。#151 再レビュー 1f93afbd ④）。分からなければ引き継がない
   */
  proofId: number | undefined;
  // 期間更新時点の採番位置（受理と重なる判定の識別用）
  acceptSeq: number | undefined;
  /**
   * 進行中の確かめ直しの最中に、取得の参加者の答えが届いた（開始の順に関わらない。#151 再レビュー 8ff1e9aa ②）。サーバーが読んだ順は
   * 開始の順からは決められないので、確かめ直しの喪失の答えでは合図・消去をせず、暫定の喪失として残す。確かめ直しを始めるたびに外す
   */
  participantDuringRecheck: boolean;
  /**
   * 確かめ直しの答えと参加者の答えのどちらが新しいか決められず、暫定の喪失を残したまま確かめ直しを終えた（#151 再レビュー 8ff1e9aa ②）。
   * 確かめ直しの根拠・番号・競合を持ち続け、後に届いた、それらすべてより後に始めたいまのログインの参加者の取得で、その案件の暫定の喪失だけを
   * 取り下げる（回答50A）。合図・消去も、旧方式の「残っている」の印も行わない（回答49D・51・63）
   */
  undecided: boolean;
  afterProofPending: boolean;
  recheckAcceptSeq: number | undefined;
  /**
   * 確かめが処理した概要の取得の番号（LossEvidence の id。#151 再レビュー 550a4bfb ①）。画面ではなく見張りが持つ：
   * 開き直した画面が同じ取得の答えに合流して描いても、別の根拠として確定し直さない（見分けられなかった事実を上書きしない）。
   * 番号は取得ごとに一度だけ振るので、参加の期間を進めても捨てない（前の期間で処理した取得の答えが、期間の更新の後に描かれても、
   * 新しい根拠にしない。後の別の取得は番号が替わるので処理済みにならない。#151 再レビュー 8ff1e9aa ①）
   */
  settledFetches: Set<number>;
  /** 処理した答えのうち、取得の番号をたどれないもの（確定の後に手で書いた非参加・開始を見ていない取得の答え） */
  settledAnswers: WeakSet<object>;
};

type MonitorState = {
  handlers: Set<CaseAccessLossHandler>;
  /** 進行中の確かめ（利用者・案件ごと。持ち主は始めた側〔S-17 か、この見張り〕で、終わるまで外さない） */
  verifying: Map<string, { route: CaseAccessLossRoute }>;
  /** 合図・下書きの処理の印（読み込み直しの印とは別。参加者に戻ったと分かったときだけ外す） */
  marks: Map<string, LossMarks>;
  /** 利用者の世代：セッションの利用者が、別の利用者に替わるたびに進める（A → B → A でも、古い確かめを捨てるため） */
  generation: number;
  knownUserId: string | undefined;
  installs: number;
  stop: (() => void) | null;
};

type ListAction = Extract<QueryCacheNotifyEvent, { type: "updated" }>["action"];

const states = new WeakMap<QueryClient, MonitorState>();

/**
 * 喪失の根拠を得始めた時点のログインの世代と時刻（Candidate の login・since）。id は概要の取得ごとの番号（取得の開始で振る。
 * 同じ時刻・同じ世代・同じ値の別の取得を、1件にまとめないため。#151 再レビュー 550a4bfb ①③）。端末のメモリだけに持つ
 */
export type LossEvidence = { login: string | null; since: number; id?: number };

/** 根拠の番号の採番（概要の取得の開始・見張りの直接の確かめの開始ごとに1つ進める） */
let lossEvidenceSeq = 0;

function nextLossEvidenceId(): number {
  lossEvidenceSeq += 1;
  return lossEvidenceSeq;
}

/**
 * 概要の取得を始めた時点のログインの世代と時刻（Query ごと。見張りの購読が、取得の開始の出来事で控える。#151 静的レビュー 重大1・再レビュー 重大2）。
 * 応答の後に控えた世代は、その応答のログインの証拠にならない（応答を待つ間に、別のタブでログインし直しうるため）
 */
const summaryFetchEvidence = new WeakMap<Query, LossEvidence>();

/** その概要の Query の、最後の取得を始めた時点の世代と時刻。見張りが開始を見ていなければ null（見分けられない） */
export function evidenceAtSummaryFetch(query: Query): LossEvidence | null {
  return summaryFetchEvidence.get(query) ?? null;
}

/**
 * 取得で届いた概要の答え（データかエラーのオブジェクト）ごとの、その取得を始めた時点の世代と時刻（#151 再レビュー 指摘1）。
 * 答えが届いてから画面へ配る前に、同じ Query の次の取得が始まることがある（配布は次のタスク）。画面は前の答えを描くので、
 * 最後の取得の開始ではなく、描いた答えに結び付いた組で照らす。同じ内容の答えは Query が前のオブジェクトを使い回すので、
 * 後の取得の組で上書きされるが、その取得も同じ答えを返している
 */
const summaryAnswerEvidence = new WeakMap<object, LossEvidence>();

/** 画面が描いた概要の答えの、取得を始めた時点の世代と時刻。手で書いた・開始を見ていない答えは null（結び付けられない） */
export function evidenceOfSummaryAnswer(answer: unknown): LossEvidence | null {
  return typeof answer === "object" && answer !== null
    ? (summaryAnswerEvidence.get(answer) ?? null)
    : null;
}

/**
 * 手で書いた概要の答え（setQueryData）。取得の答えで同じオブジェクトが使い回されたら外す（#151 再レビュー ab13afc3）。
 * 取得の開始を見ていない答え（見張りの登録の前に始まった取得）とは分ける：そちらは取得の根拠なので、画面が確定に進む
 */
const manualSummaryAnswers = new WeakSet<object>();

/**
 * 画面が描いた概要の答えが、手で書いたものか。手で書いた側（見張りの確定・退出・S-17 の片付け）が、入口・合図・消去・確かめ直しを
 * それぞれの根拠で受け持つので、画面はこの答えだけで喪失を入口に登録しない（取り下げた喪失を登録し直さない）
 */
export function isManualSummaryAnswer(answer: unknown): boolean {
  return (
    typeof answer === "object" &&
    answer !== null &&
    manualSummaryAnswers.has(answer)
  );
}

function bindSummaryAnswer(query: Query, action: ListAction): void {
  // 手で書いた答えは、取得の根拠ではない。同じ内容で前の答えのオブジェクトが使い回されても、手で書いた後は結び付けを外す
  // （#151 再レビュー：見張りが手で書いた非参加を、S-17 が新しい喪失の根拠にしない）
  if (
    action.type === "success" &&
    action.manual === true &&
    typeof action.data === "object" &&
    action.data !== null
  ) {
    summaryAnswerEvidence.delete(action.data);
    manualSummaryAnswers.add(action.data);
    return;
  }
  const answer =
    action.type === "success" && action.manual !== true
      ? action.data
      : action.type === "error"
        ? action.error
        : undefined;
  if (typeof answer !== "object" || answer === null) return;
  manualSummaryAnswers.delete(answer);
  const evidence = summaryFetchEvidence.get(query);
  if (evidence !== undefined) summaryAnswerEvidence.set(answer, evidence);
}

function stateOf(queryClient: QueryClient): MonitorState {
  let state = states.get(queryClient);
  if (state === undefined) {
    state = {
      handlers: new Set(),
      verifying: new Map(),
      marks: new Map(),
      generation: 0,
      knownUserId: undefined,
      installs: 0,
      stop: null,
    };
    states.set(queryClient, state);
  }
  return state;
}

const markOf = (userId: string, caseId: string) =>
  JSON.stringify([userId, caseId]);

/** S-17 の担当を登録する。返り値は解除の関数（画面を外したときに呼ぶ。始めた確かめは、解除の後も最後まで続く） */
export function registerCaseAccessLossHandler(
  queryClient: QueryClient,
  handler: CaseAccessLossHandler,
): () => void {
  const { handlers } = stateOf(queryClient);
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}

/**
 * 確かめを始める担当になる。同じ利用者・案件の確かめが進行中なら null（重ねない）。そのとき、後から届いたのが中身の拒否なら、
 * 進行中の確かめの経路を content に上げる（始めた担当が、終わったときに、上がった経路で処理する）
 */
export function claimCaseVerification(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  route: CaseAccessLossRoute,
): CaseVerification | null {
  const { verifying } = stateOf(queryClient);
  const mark = markOf(userId, caseId);
  const running = verifying.get(mark);
  if (running !== undefined) {
    if (route === "content") running.route = "content";
    return null;
  }
  const entry = { route };
  verifying.set(mark, entry);
  return {
    get route() {
      return entry.route;
    },
    release: () => {
      if (verifying.get(mark) === entry) verifying.delete(mark);
    },
  };
}

function marksOf(state: MonitorState, mark: string): LossMarks {
  let marks = state.marks.get(mark);
  if (marks === undefined) {
    marks = {
      period: 0,
      announced: false,
      draftsHandled: false,
      rechecking: false,
      recheckEvidence: null,
      reevaluate: false,
      conflicts: [],
      deferredRejoin: false,
      awaitingRecheck: null,
      recheckStartId: undefined,
      latestParticipant: null,
      proofId: undefined,
      acceptSeq: undefined,
      participantDuringRecheck: false,
      recheckAcceptSeq: undefined,
      undecided: false,
      afterProofPending: false,
      settledFetches: new Set(),
      settledAnswers: new WeakSet(),
    };
    state.marks.set(mark, marks);
  }
  return marks;
}

/** いまの参加の期間。確かめを始めるときに控え、確定の副作用に渡す */
export function currentLossPeriod(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): number {
  return marksOf(stateOf(queryClient), markOf(userId, caseId)).period;
}

/** いまの利用者の世代。確かめを始めるときに控え、終わったときに照らす */
export function currentUserGeneration(queryClient: QueryClient): number {
  return stateOf(queryClient).generation;
}

/** 確定した喪失の副作用に要る文脈（login・since は、喪失の根拠を得る前に控えたログインの世代と時刻。Candidate の説明） */
export type CaseLossEffectContext = {
  userId: string;
  caseId: string;
  roomId: string | null;
  period: number;
  login: string | null;
  since: number;
  /**
   * 根拠の番号（概要の取得・見張りの直接の確かめの開始ごと）。同じ取得に合流した確定は同じ番号、別の取得は同じ時刻・同じ世代でも
   * 別の番号（#151 再レビュー 550a4bfb ③）。たどれない根拠は省く（時刻と世代で照らす）
   */
  evidenceId?: number;
};

/**
 * 同じログインで確定した喪失の副作用：ほかのタブへの合図（入口の後・下書きの消去の前。送る処理は投げない）と、その部屋の下書きの消去。
 * どちらも同じ参加の期間で1回だけ（C-207(5)〜(9)）：消去は呼んだ時点の保存の内容を消すため、1回目の後に同じ持ち主が書いた新しい下書きを、
 * 同じ喪失の2回目の確定・遅れて届いた古い確定で消さない。部屋が分からないときは消さない（処理済みにもしない）
 */
function applyLossEffects(
  queryClient: QueryClient,
  marks: LossMarks,
  context: CaseLossEffectContext,
  /** いまのログインで確かめ直した後の効果か（確かめ直しを重ねない） */
  rechecked: boolean,
): void {
  const { userId, caseId, roomId, since } = context;
  // 読み込み直しを始めた後に、この文書へ届いた答え（#551 回答76）：下書きを消さず、合図も送らない（処理済みの印も付けない）。
  // 新しい文書の画面が参加状況を取り直してから判断する。保留の解除・例外の報告は呼ぶ側のまま行う
  if (getAccessLossReloadState() === "reloading") return;
  // 同じ参加の期間で、いまのログインの確かめ直しが進んでいる：その答えに任せ、別の経路から合図・消去へ進まない（#151 再レビュー）。
  // 合流するのは、確かめ直しを始めた根拠と同じ根拠の確定だけ。別の根拠（独立した取得の非参加・404）なら、確かめ直しの答えが
  // 参加者でも取り下げず、もう一度確かめ直す（#151 再レビュー ab13afc3：古い参加者の答えで、後から外された本当の喪失を消さない）
  if (!rechecked && marks.rechecking) {
    noteIndependentEvidence(marks, context);
    return;
  }
  if (
    !rechecked &&
    roomId !== null &&
    !marks.draftsHandled &&
    caseRoomDraftsWrittenAfter(userId, roomId, since) !== "none"
  ) {
    // 根拠より後に書かれた下書きがある：同じログインかを世代だけでは確かめきれない（前の世代を消せなかったログイン・別の文書・
    // 第3のタブ）ので、合図・消去の前に、いまのログインで確かめ直す（#151 再レビュー 重大2）。
    // 有無を読めないときも同じ（「無い」にしない。#151 再レビュー 指摘2）
    recheckInCurrentLogin(queryClient, marks, context);
    return;
  }
  if (!marks.announced) {
    marks.announced = true;
    announceCaseAccessLoss({ userId, caseId });
  }
  if (roomId === null || marks.draftsHandled) return;
  marks.draftsHandled = true;
  // 消すのは、根拠を得始めた時刻までに書かれた下書きだけ（照らした後・消すまでの間に書かれた分も残る）。
  // 消せなかった・残した下書きがあれば、消さずに、残っている可能性を知らせる（質問48 A）
  if (forgetCaseRoomDrafts(userId, roomId, since) !== "removed")
    noteDraftsRemain(userId);
}

/**
 * 確かめ直しの最中に届いた確定が、確かめ直しを始めた根拠と別の根拠なら、もう一度確かめ直す印を付ける（同じ根拠は合流するだけ）。
 * 別のログインの根拠（changed の経路）も同じ（#151 再レビュー 9baf8eb8 重大2）
 */
function noteIndependentEvidence(
  marks: LossMarks,
  context: CaseLossEffectContext,
): void {
  if (isSameEvidence(marks.recheckEvidence, context)) return;
  marks.reevaluate = true;
  marks.conflicts.push({
    login: context.login,
    since: context.since,
    id: context.evidenceId,
  });
}

/**
 * 確かめ直しを始めた根拠と、届いた確定の根拠が同じか。どちらも番号を持てば番号で（同じ時刻・同じ世代の別の取得を1つにしない。
 * #151 再レビュー 550a4bfb ③）、どちらかがたどれなければ時刻と世代で照らす
 */
function isSameEvidence(
  started: LossEvidence | null,
  { since, login, evidenceId }: CaseLossEffectContext,
): boolean {
  if (started === null) return false;
  if (started.id !== undefined && evidenceId !== undefined)
    return started.id === evidenceId;
  return started.since === since && started.login === login;
}

/**
 * 再ログインの前後を見分けられないとき（質問48 の利用者の回答 A）：下書きを消さず、合図も送らず、読み込み直した後の知らせで、
 * 残っている可能性を持ち主にだけ伝える（#340 Q3 の仕組み。知らせは種類だけで、本文を持たない）。中身の片付けと読み込み直しは呼ぶ側が済ませている。
 * 同じ参加の期間で既に消した後なら知らせない（その後に書いた下書きは、C-207 で消さない新しいもの）
 */
function noteUndecidedDrafts(
  marks: LossMarks,
  { userId, roomId }: CaseLossEffectContext,
): void {
  if (roomId !== null && !marks.draftsHandled) noteDraftsRemain(userId);
}

/**
 * 別のログインと見分けた（確かめを始めた後に、別のタブで同じ利用者がログインし直した）とき：いまのログインで概要を直接確かめ直す（質問48）。
 * 答えまで、同じ持ち主の読み込み直しを待たせる（読み込み直すと、確かめ直しが途切れる）。
 * いまのログインのまま喪失（非参加・404）が確定したら、既存の保護どおり合図・下書きの消去をする。参加者なら、この案件の喪失の知らせを取り下げる
 * （ほかの確定した喪失・退出の知らせは残す。質問50 A）。アーカイブ・切り替えなら何もしない。
 * 確かめられない・確かめ直しの間にまたログインし直した・想定外の失敗なら、消さずに残っている可能性を知らせる（想定外の失敗は標準の報告にも渡す）。
 * 別の利用者に替わった・参加者に戻った（期間が進んだ）後の答えは使わない
 */
function recheckInCurrentLogin(
  queryClient: QueryClient,
  marks: LossMarks,
  context: CaseLossEffectContext,
  // 重複による再確認では旧式の残存印を付けず未決に留める
  overlap = false,
): void {
  if (marks.rechecking) {
    // 進行中の再確認へ合流しても証明待ちの重なりは持ち越す
    if (overlap) marks.afterProofPending = true;
    noteIndependentEvidence(marks, context);
    return;
  }
  const { userId, caseId, period } = context;
  // 証明待ちの重なりは後続の再確認・再判定へ引き継ぐ
  if (overlap) marks.afterProofPending = true;
  const pending = () => marks.afterProofPending;
  // いまのログインで得る根拠の時刻と世代（消すのは、この時刻までに書かれた下書きだけ。#151 再レビュー 重大2）。
  // 保留・印を持つ前に控える：世代の取得の想定外の例外は標準の報告に渡し、保留も印も残さない（次の確定で確かめ直せる。
  // 消さず、旧方式の「残っている」の印も付けない。質問59 A：本人への注意は #555 の仕組みで行う）
  let login: string | null;
  try {
    login = captureLoginGeneration();
  } catch (error) {
    reportError(error);
    if (pending()) {
      marks.recheckEvidence = {
        login: context.login,
        since: context.since,
        id: context.evidenceId,
      };
      marks.undecided = true;
    }
    return;
  }
  const recheckId = nextLossEvidenceId();
  const recheckContext = {
    ...context,
    since: Date.now(),
    login,
    evidenceId: recheckId,
  };
  marks.recheckStartId = recheckId;
  marks.rechecking = true;
  marks.recheckEvidence = {
    login: context.login,
    since: context.since,
    id: context.evidenceId,
  };
  marks.reevaluate = false;
  marks.participantDuringRecheck = false;
  marks.undecided = false;
  const release = holdAccessLossReload(userId);
  /** 確かめ直しの最中に別の根拠の確定が届き、参加者の答えを使わずに、もう一度確かめ直す */
  let again = false;
  // 証明待ちの経路だけ照合例外を報告して未決に残す
  const sameLogin = (): boolean => {
    if (!pending()) return matchLoginGeneration(login) === "same";
    try {
      return matchLoginGeneration(login) === "same";
    } catch (error) {
      reportError(error);
      return false;
    }
  };
  /**
   * この確かめ直しの答えで、いまのログインの合図・消去を済ませた（合流した別の根拠も喪失なので処理済み。
   * もう一度確かめ直して保留を作り直さない。#151 再レビュー 550a4bfb ③）
   */
  let applied = false;
  /**
   * 喪失・確かめられない答えだったが、参加者の答えと競合しているので採らなかった（#151 再レビュー 1f93afbd ④・8ff1e9aa ②）。
   * 競合の後に確かめ直すなら、その答えに任せ、確かめ直さないときは、暫定の喪失を未決のまま残す（消さず、合図せず、旧方式の印も足さない）
   */
  let overtaken = false;
  const stillThisLoss = () =>
    marks.period === period && sessionUserId(queryClient) === userId;
  /**
   * 喪失の答えが、参加者の答えと競合している：この確かめ直しより後に始めた取得の参加者の答えか、この確かめ直しの最中に届いた参加者の答え
   * （開始の順に関わらない。サーバーが読んだ順は決められない）がある（#151 再レビュー 1f93afbd ④・8ff1e9aa ②）。
   * この確かめ直しを始める前に届いた参加者の答えは、この答えより前に読まれたものなので競合にしない
   */
  const contested = () =>
    laterParticipant(marks, recheckId) || marks.participantDuringRecheck;
  // 答えの後の処理。いまのログインの本人の操作の結果を待つときは、その結果で処理を終えるまで解けない（#151 再レビュー 指摘3：
  // それまで読み込み直しの保留を持ち続ける。上限の5秒に達したら、入口が「残っている」の知らせにする）
  const settle = (verdict: CaseAccessVerdict): Promise<void> | undefined => {
    if (!stillThisLoss()) return;
    if (verdict === "unverified") {
      // 競合の後にもう一度確かめ直す（finally）：その答えで決める。先に旧方式の印を立てない（#151 再レビュー 8ff1e9aa ②）
      if (marks.reevaluate) return;
      // 確かめられない答えで、参加者の答え（期間の更新を待たせているものを含む）を覆せない：暫定の喪失を未決のまま残す
      // （旧方式の印を足さない。回答49D・51・63）
      if (contested() || marks.deferredRejoin) {
        overtaken = true;
        return;
      }
      if (pending()) marks.undecided = true;
      else noteUndecidedDrafts(marks, context);
      return;
    }
    // いまのログインのまま参加者と分かった：この案件の喪失の知らせを取り下げる（読み込み直しは行う。質問50 A）。
    // 確かめ直しの間にまたログインし直したなら、誰の答えか見分けられないので、取り下げずに残っている可能性を知らせる
    if (verdict === "participant") {
      if (marks.reevaluate) {
        again = true;
        return;
      }
      if (sameLogin()) {
        withdrawAccessLoss(userId, caseId);
        // 期間を進めず受理した位置を記録し、それ以前の遅着を確かめ直す
        if (pending()) {
          marks.recheckAcceptSeq = lossEvidenceSeq;
          marks.afterProofPending = false;
        }
      } else if (pending()) marks.undecided = true;
      else noteUndecidedDrafts(marks, context);
      return;
    }
    if (verdict !== "lost" && verdict !== "notFound") return;
    // いまのログインで得た根拠なので、前のログインの本人の操作は待たない（#151 再レビュー 重大4。前の操作の結果をもう一度待たない）。
    // 決着まで解けない。例外は失敗として伝える。いまのログインの本人の操作が成功していたら、その案件の喪失の知らせだけを取り下げる
    // （本人のアーカイブは喪失ではない。ほかの案件の喪失・退出は残す。破棄・別のセッションでは取り下げない。#151 再レビュー）。
    // 成功は、記録を始めたセッションの本人の操作の答えなので、世代を読まずに取り下げる（読めない・読み取りの例外で未決のまま残さない。ab13afc3）
    return new Promise<void>((resolve, reject) => {
      afterOwnArchive(
        queryClient,
        userId,
        caseId,
        () => {
          if (!stillThisLoss()) return;
          // この確かめ直しより後に始めた取得・最中に届いた取得が参加者を返していた（いまのログインと見分けられず取り下げられなかったもの）：
          // どちらが新しいか決められないので、喪失の答えで覆さない。下書きを消さず、合図もしない（#151 再レビュー 1f93afbd ④・8ff1e9aa ②）
          if (contested()) {
            overtaken = true;
            return;
          }
          if (sameLogin()) {
            applied = true;
            marks.afterProofPending = false;
            applyLossEffects(queryClient, marks, recheckContext, true);
          } else if (pending()) marks.undecided = true;
          else noteUndecidedDrafts(marks, context);
        },
        login,
        (settlement) => {
          // 答えの後の処理の想定外の例外は、失敗として伝える（すぐ行った場合も、本人の操作の結果を待ってから行った場合も同じ）。
          // 消せたか分からないときの本人への注意は、#555 の本人だけの仕組みで行う。#551 だけで、宛先も期限もない旧方式の印へ広げない
          // （質問59 A。直接の確定と同じ）。決着の処理そのものの例外も、待ち手の外へ投げずに失敗として伝え、保留を必ず1回だけ解く
          try {
            if (settlement.kind === "threw") {
              reject(settlement.error);
              return;
            }
            // 本人の成功で取り下げるのは、その操作で説明できる暫定の喪失だけ。待つ間に独立した喪失の根拠が届いていたら、
            // 取り下げず、いまのログインで確かめ直す（#151 再レビュー 9baf8eb8 重大2）
            if (settlement.kind === "succeeded" && stillThisLoss()) {
              if (marks.reevaluate) again = true;
              else withdrawAccessLoss(userId, caseId);
            }
            resolve();
          } catch (error) {
            reject(error);
          }
        },
      );
    });
  };
  const awaiting = {};
  marks.awaitingRecheck = awaiting;
  const answered = () => {
    if (marks.awaitingRecheck === awaiting) marks.awaitingRecheck = null;
  };
  // 確かめ直しの失敗は、消さずに残っている可能性を知らせる。答えの後の処理の例外も含め、標準の報告に渡す
  verifyBySummaryFetch(caseId)
    .then(
      (verdict) => {
        answered();
        return settle(verdict);
      },
      (error: unknown) => {
        answered();
        if (stillThisLoss()) {
          if (pending()) marks.undecided = true;
          else noteUndecidedDrafts(marks, context);
        }
        throw error;
      },
    )
    .finally(() => {
      if (marks.period === period) {
        marks.rechecking = false;
        // もう一度確かめ直すときは、新しい保留を持ってから前の保留を解く（読み込み直しの待ちを途切れさせない）。
        // 答えで取り下げを決めた後から、ここまでの間に届いた別の根拠（reevaluate）も見落とさない（#151 再レビュー 436c94cc ③）。
        // この答えで合図・消去を済ませたなら、合流した根拠は処理済み（550a4bfb ③）
        if ((again || (marks.reevaluate && !applied)) && stillThisLoss())
          recheckInCurrentLogin(
            queryClient,
            marks,
            context,
            marks.afterProofPending,
          );
        // 待たせていた再参加（#151 再レビュー 4878420a ④）：確かめ直しを続けないなら、ここで決着済み。いまのログインの喪失として
        // 合図・消去を済ませたときは、古い参加者の答えで期間を進めない（読み込み直しで終わる）。
        // 参加者の答えと競合して決められなかったときは、期間を進めず、暫定の喪失を未決のまま残す（後のいまのログインの参加者の取得で、
        // その案件の分だけ取り下げる。旧方式の印は足さない。#151 再レビュー 8ff1e9aa ②）。それ以外は、待たせていた期間の更新を行う
        if (!marks.rechecking && overtaken) marks.undecided = true;
        if (!marks.rechecking && marks.deferredRejoin) {
          marks.deferredRejoin = false;
          if (!applied && !overtaken)
            advanceParticipationPeriod(
              queryClient,
              marks,
              context,
              recheckId,
              pending() && marks.undecided,
            );
        }
      }
      release();
    })
    .catch((error: unknown) => reportError(error));
}

/**
 * 確定した喪失の、ほかのタブへの合図と、その部屋の下書きの消去（入口の後に呼ぶ。C-207・#341）。古い参加の期間の確定では何もしない。
 * 戻せない処理の直前に、喪失の根拠を得る前に控えたログインの世代と、いまの世代を照らす（#151 レビュー5回目 重大1・質問48）：
 * 同じなら行う／別のログインと見分けたら、いまのログインで確かめ直す／見分けられなければ、消さずに残っている可能性を知らせる。
 * 同じ端末の保存先を共有する、新しいセッションの下書きを消さないため
 */
export function confirmCaseAccessLossOnce(
  queryClient: QueryClient,
  context: CaseLossEffectContext,
): void {
  const { userId, caseId, period, login } = context;
  // 本人のアーカイブの結果を待っているときは、結果が出てから（成功なら何もしない。#151 レビュー2回目 S3）
  afterOwnArchive(
    queryClient,
    userId,
    caseId,
    () => {
      const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
      const accepted = acceptedPeriod(marks, period, context.evidenceId);
      if (accepted === null) return;
      const current =
        accepted === period ? context : { ...context, period: accepted };
      const carried = accepted !== period;
      const overlapping =
        context.evidenceId !== undefined &&
        ((carried &&
          marks.acceptSeq !== undefined &&
          context.evidenceId <= marks.acceptSeq) ||
          (marks.recheckAcceptSeq !== undefined &&
            context.evidenceId <= marks.recheckAcceptSeq));
      if (overlapping) {
        recheckInCurrentLogin(queryClient, marks, current, true);
        return;
      }
      let match: ReturnType<typeof matchLoginGeneration>;
      try {
        match = matchLoginGeneration(login);
      } catch (error) {
        if (!carried) throw error;
        reportError(error);
        leaveProvisionalLoss(marks, current);
        return;
      }
      if (match === "same")
        applyLossEffects(queryClient, marks, current, false);
      else if (match === "changed")
        recheckInCurrentLogin(queryClient, marks, current, carried);
      else if (carried) leaveProvisionalLoss(marks, current);
      else noteUndecidedDrafts(marks, current);
    },
    login,
  );
}

/**
 * 喪失の根拠を始めた時点の参加の期間を、いまの期間で使えるか（#151 再レビュー 1f93afbd ④）。同じ期間ならそのまま。
 * 1つ前の期間で始めたが、いまの期間へ進めた参加の証明（取得・確かめ直し）より後に始めた根拠なら、いまの期間へ引き継ぐ
 * （期間の更新の前に始まった新しい拒否を捨てない）。それ以外（証明より前・たどれない・2つ以上前）は使わない（null）
 */
function acceptedPeriod(
  marks: LossMarks,
  period: number,
  evidenceId: number | undefined,
): number | null {
  if (period === marks.period) return period;
  if (
    period === marks.period - 1 &&
    evidenceId !== undefined &&
    marks.proofId !== undefined &&
    evidenceId > marks.proofId
  )
    return marks.period;
  return null;
}

/** 画面の確かめの答えを、いまの期間の喪失として扱えるか（扱えない古い答えには、いまの期間の処理済みの印を付けない） */
export function acceptedLossPeriod(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  period: number,
  evidenceId: number | undefined,
): number | null {
  return acceptedPeriod(
    marksOf(stateOf(queryClient), markOf(userId, caseId)),
    period,
    evidenceId,
  );
}

/** その確かめ直しより後に始めた取得の、参加者の答えを受けている */
function laterParticipant(marks: LossMarks, recheckId: number): boolean {
  const id = marks.latestParticipant?.id;
  return id !== undefined && id > recheckId;
}

/**
 * 参加者の取得が、喪失の根拠より後に始めたものか（#151 再レビュー 4878420a ④）。どちらも取得の番号を持てば番号（同じ文書の1つの採番の
 * 開始の順。時計の同値・後退に左右されない）で比べる。根拠の番号をたどれないときだけ、時刻が厳密に後かで比べる。
 * 番号は取得を始めた順で、サーバーが読んだ順の証明ではない。答えが届いた順では比べない
 */
function startedAfter(participant: LossEvidence, loss: LossEvidence): boolean {
  if (participant.id !== undefined && loss.id !== undefined)
    return participant.id > loss.id;
  return participant.since > loss.since;
}

/**
 * 参加の期間を進める前に、前の期間の暫定の喪失（いまのログインで確かめ直している最中で、まだ合図していない）を決着させる
 * （#151 再レビュー 550a4bfb ④・4878420a ④）。期間を進めると確かめ直しの答えは捨てられるので、決着を期間の更新と分ける。
 * none：暫定の喪失はない（期間を進める）／withdrawn：参加者の答えが、いまのログインで、確かめ直しを始めた根拠と、合流したすべての根拠より
 * 後に始めた実際の取得のもの。その案件の喪失の知らせだけを取り下げた（質問50 A）／deferred：そう言えない（取得をたどれない・手で書いた・
 * 世代を読めない・別のログイン・競合より前に始めた取得）。確かめ直しがサーバーの答えを待っていれば、期間を進めず、その答えで決着させる
 * （答えの後の本人の操作の結果待ちなら none：従来どおり期間を進めて待ちを破棄する）。
 * 合図した確定した喪失（#308）は取り下げない
 */
function settleProvisionalLossOnRejoin(
  marks: LossMarks,
  userId: string,
  caseId: string,
  participant: LossEvidence | null,
): "none" | "withdrawn" | "deferred" {
  const started = marks.recheckEvidence;
  // 確かめ直しの最中か、確かめ直しの後に未決のまま残した暫定の喪失（#151 再レビュー 8ff1e9aa ②）だけを決着させる
  if (
    (!marks.rechecking && !marks.undecided) ||
    marks.announced ||
    started === null
  )
    return "none";
  // 確かめ直しより前に始めた参加者の取得は、確かめ直しの答えを覆せない（開始の番号だけでサーバーの状態を決めない。1f93afbd ④-3）
  if (
    participant?.id === undefined ||
    !startedAfter(participant, started) ||
    !marks.conflicts.every((conflict) => startedAfter(participant, conflict)) ||
    (marks.recheckStartId !== undefined &&
      participant.id <= marks.recheckStartId)
  )
    return undecided(marks);
  let match: ReturnType<typeof matchLoginGeneration>;
  try {
    match = matchLoginGeneration(participant.login);
  } catch (error) {
    // 世代を読めない：取り下げず、確かめ直しの答えで決着させる
    reportError(error);
    return undecided(marks);
  }
  if (match !== "same") return undecided(marks);
  withdrawAccessLoss(userId, caseId);
  return "withdrawn";
}

/** 参加者の答えで取り下げられないとき：確かめ直しがサーバーの答えを待っていれば、その答えで決着させる。答えの後（本人の操作の結果待ち）なら待たせない */
function undecided(marks: LossMarks): "none" | "deferred" {
  return marks.awaitingRecheck === null ? "none" : "deferred";
}

/** 参加の期間を進め、次の喪失で、また知らせ・下書きを消せるようにする */
function advanceParticipationPeriod(
  queryClient: QueryClient,
  marks: LossMarks,
  { userId, caseId }: Pick<CaseLossEffectContext, "userId" | "caseId">,
  /** 参加の証明に使った取得・確かめ直しの番号（それより後に始めた前の期間の喪失を引き継ぐ） */
  proofId: number | undefined,
  // 未決の取り下げ根拠を保持する
  keepUndecided = false,
): void {
  marks.period += 1;
  marks.proofId = proofId;
  marks.acceptSeq = lossEvidenceSeq;
  marks.recheckAcceptSeq = undefined;
  if (!keepUndecided) {
    marks.recheckStartId = undefined;
    marks.recheckEvidence = null;
    marks.conflicts = [];
    marks.undecided = false;
    marks.afterProofPending = false;
  }
  marks.latestParticipant = null;
  marks.announced = false;
  marks.draftsHandled = false;
  marks.rechecking = false;
  marks.reevaluate = false;
  marks.deferredRejoin = false;
  marks.awaitingRecheck = null;
  marks.participantDuringRecheck = false;
  // 処理済みの取得の番号（settledFetches）は捨てない（取得ごとに一度だけ振る番号なので、後の別の取得を処理済みにしない。8ff1e9aa ①）
  marks.settledAnswers = new WeakSet();
  resetOwnArchiveForNewParticipation(queryClient, userId, caseId);
}

/**
 * 参加者に戻ったと分かったとき：参加の期間を進める。暫定の喪失を決着させられないときは、期間の更新を待たせ、確かめ直しの答えの後に進める
 * （未処理の根拠を、期間の更新で捨てない。#151 再レビュー 4878420a ④）
 */
export function startCaseParticipationPeriod(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  /** 参加者と分かった取得の、開始の組（画面が描いた参加者の答え・見張りの直接の確かめのもの。分からなければ省く） */
  participantEvidence: LossEvidence | null = null,
): void {
  const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
  // 確かめ直しの最中に届いた参加者の答え：確かめ直しの喪失の答えと、どちらが新しいか決められない（#151 再レビュー 8ff1e9aa ②）
  if (marks.rechecking) marks.participantDuringRecheck = true;
  const settled = settleProvisionalLossOnRejoin(
    marks,
    userId,
    caseId,
    participantEvidence,
  );
  if (settled === "deferred") {
    marks.deferredRejoin = true;
    return;
  }
  // 未決のままでも期間は進め、取り下げ根拠だけ残す
  const keepUndecided =
    settled === "none" &&
    marks.undecided &&
    !marks.rechecking &&
    !marks.announced;
  advanceParticipationPeriod(
    queryClient,
    marks,
    { userId, caseId },
    participantEvidence?.id,
    keepUndecided,
  );
}

/**
 * 取得で届いた参加者の答え（画面の概要の Query の出来事。描き直しの有無・参加の変化に関わらず、取得ごと）。確かめ直しの最中なら控え、
 * 期間の更新を待たせているなら、この取得で暫定の喪失を決着させられるかを見直す（#151 再レビュー 1f93afbd ④-1：世代を読めない参加者の後の、
 * 読める参加者の取得 B2 で決着させる）。確かめ直しの後に未決のまま残した暫定の喪失も、同じ条件で決着させる（8ff1e9aa ②：決着の後・
 * 入口の終了の前に届いた B2 で、その案件の分だけ取り下げる）
 */
export function noteParticipantAnswer(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  evidence: LossEvidence | null,
): void {
  const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
  // 開始をたどれない取得の参加者の答えも、確かめ直しの喪失の答えと競合させる（消さない側。8ff1e9aa ②）
  if (marks.rechecking) marks.participantDuringRecheck = true;
  if ((!marks.rechecking && !marks.undecided) || evidence?.id === undefined)
    return;
  if (marks.rechecking) {
    const latest = marks.latestParticipant?.id;
    if (latest === undefined || evidence.id > latest)
      marks.latestParticipant = evidence;
  }
  if (!marks.deferredRejoin && !marks.undecided) return;
  if (
    settleProvisionalLossOnRejoin(marks, userId, caseId, evidence) ===
    "withdrawn"
  )
    advanceParticipationPeriod(
      queryClient,
      marks,
      { userId, caseId },
      evidence.id,
    );
}

/**
 * 確かめられない拒否（概要の取り直しが 5xx 等）：喪失の確定ではないが、確かめ直しの最中なら未解決の競合として合流させる
 * （古い参加者の答えで取り下げず、競合の後にいまのログインで確かめ直す。#151 再レビュー 1f93afbd ④-2）
 */
export function noteUnresolvedDenial(
  queryClient: QueryClient,
  context: CaseLossEffectContext,
): void {
  const marks = marksOf(
    stateOf(queryClient),
    markOf(context.userId, context.caseId),
  );
  if (marks.period !== context.period || !marks.rechecking) return;
  noteIndependentEvidence(marks, context);
}

/**
 * 確かめ（S-17 の確かめ・取り直し）が処理した概要の答えを、いまの参加の期間の処理済みとして控える（#151 再レビュー 550a4bfb ①）。
 * 取得の番号をたどれれば番号で（同じ値の後の別の取得は、同じオブジェクトでも番号が替わるので処理済みにならない）、たどれなければ答えのオブジェクトで
 */
export function markSummaryAnswerSettled(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  answer: unknown,
): void {
  if (typeof answer !== "object" || answer === null) return;
  const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
  const id = summaryAnswerEvidence.get(answer)?.id;
  if (id !== undefined) marks.settledFetches.add(id);
  else marks.settledAnswers.add(answer);
}

/** 画面が描いた概要の答えが、いまの参加の期間に確かめが処理した取得のものか（画面の作り直しをまたいで見る） */
export function isSummaryAnswerSettled(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
  answer: unknown,
): boolean {
  if (typeof answer !== "object" || answer === null) return false;
  const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
  const id = summaryAnswerEvidence.get(answer)?.id;
  return id !== undefined
    ? marks.settledFetches.has(id)
    : marks.settledAnswers.has(answer);
}

/** 拒否のきっかけを受ける S-17 の担当（中身のキー・部屋・その案件の返信） */
function handlersFor(
  state: MonitorState,
  queryKey: readonly unknown[],
  data: unknown,
): CaseAccessLossHandler[] {
  const handlers = [...state.handlers];
  if (queryKey[0] === "cases" && CASE_CONTENT_KINDS.includes(queryKey[1]))
    return handlers.filter(
      (h) => h.userId === queryKey[2] && h.caseId === queryKey[3],
    );
  if (queryKey[0] !== "messages") return [];
  if (queryKey[1] === "room")
    return handlers.filter(
      (h) => h.roomId !== null && h.roomId === queryKey[2],
    );
  const replies = queryKey[1] === "thread" ? repliesCaseRoom(data) : null;
  return replies === null
    ? []
    : handlers.filter((h) => h.caseId === replies.caseId);
}

/** 画面の外で確かめる対象：成功のデータが残っている、案件の対応が分かる部屋・返信だけ（初回からの失敗・通常の部屋・DM は対象にしない） */
function outsideTarget(
  queryClient: QueryClient,
  userId: string,
  queryKey: readonly unknown[],
  data: unknown,
): { caseId: string; roomId: string } | null {
  if (queryKey[0] !== "messages" || data === undefined) return null;
  if (queryKey[1] === "thread") return repliesCaseRoom(data);
  if (queryKey[1] !== "room" || typeof queryKey[2] !== "string") return null;
  const caseId = caseIdOfRoom(queryClient, userId, queryKey[2]);
  return caseId === null ? null : { caseId, roomId: queryKey[2] };
}

/** 確定の副作用に要る文脈（確かめを始める直前に控える） */
export type CaseAccessContext = Omit<Candidate, "route">;

/** 返り値は、この場で読み込み直しを求めたか（本人の結果待ち・成功なら偽。復元の守りへの答えに使う。#151 再レビュー 重大3） */
function requestLostReload(
  queryClient: QueryClient,
  { userId, caseId, login }: CaseAccessContext,
): boolean {
  let requested = false;
  // 本人のアーカイブの結果を待っているときは、結果が出てから（成功なら求めない。#151 レビュー2回目 S3）
  afterOwnArchive(
    queryClient,
    userId,
    caseId,
    () => {
      requested = true;
      void requestAccessLossReload(queryClient, {
        ownerId: userId,
        reason: "lost",
        caseId,
      });
    },
    login,
  );
  return requested;
}

/**
 * 本人のアーカイブの記録がある案件では、片付けで取り除く前に、表示中のこの部屋の返信を初期の状態に戻す（#151 静的レビュー K3）。
 * 本人の成功で読み込み直しを行わないとき、取り除いた返信の前の本文が、表示中の画面に残らないように。記録がなければ従来どおり（読み込み直しで消える）。
 * 見張りと S-17 の片付けの両方が使う（#151 再レビュー ab13afc3 K3：S-17 を離れた後の遅い 404 と本人の成功の順）
 */
export function resetShownThreadsBeforeOwnArchive(
  queryClient: QueryClient,
  {
    userId,
    caseId,
    roomId,
    login,
  }: Pick<CaseAccessContext, "userId" | "caseId" | "roomId" | "login">,
): void {
  if (roomId !== null && hasOwnArchive(queryClient, userId, caseId, login))
    void resetShownRoomThreads(queryClient, roomId);
}

/** 確かめられないまま、拒否を受けた中身を隠して読み込み直す。参加者のままかもしれないので、合図・下書きの消去はしない */
function hideUnconfirmedContent(
  queryClient: QueryClient,
  context: CaseAccessContext,
): boolean {
  const { userId, caseId, roomId } = context;
  resetShownThreadsBeforeOwnArchive(queryClient, context);
  void forgetCaseContent(queryClient, userId, caseId, roomId, "room");
  return requestLostReload(queryClient, context);
}

/**
 * 確定した喪失（非参加・404）。スレッドは、別の部屋の表示中のものを巻き込まないよう、この部屋のものだけ（"room"）。
 * 順序は、片付け → 入口 → 合図 → 下書きの消去。部屋の ID は、片付けの前に決めておく（片付けで返信・詳細が消えるため）。
 * 確かめの後に別のタブでログインし直していたら、合図・下書きの消去は、いまのログインで確かめ直してから（confirmCaseAccessLossOnce）
 */
function confirmLoss(
  queryClient: QueryClient,
  context: CaseAccessContext,
  verdict: "lost" | "notFound",
): boolean {
  const { userId, caseId, roomId, period, login, since, evidenceId } = context;
  resetShownThreadsBeforeOwnArchive(queryClient, context);
  if (verdict === "lost")
    void forgetCaseAfterLeave(queryClient, userId, caseId, roomId, "room");
  // 404 は、概要・案件一覧を非参加に書き換えない
  else void forgetCaseContent(queryClient, userId, caseId, roomId, "room");
  const requested = requestLostReload(queryClient, context);
  confirmCaseAccessLossOnce(queryClient, {
    userId,
    caseId,
    roomId,
    period,
    login,
    since,
    evidenceId,
  });
  return requested;
}

/** 画面の外の確定（計画 3 節の表） */
function settleOutside(
  queryClient: QueryClient,
  candidate: Candidate,
  verdict: CaseAccessVerdict,
): void {
  // 利用者の切り替えは、切り替えの入口に任せる
  if (verdict === "switched") return;
  // アーカイブされた案件：資格を失ったのではないので、読み込み直し・合図・下書きの消去はしない。中身と一覧の行だけを取り除く（#151）
  if (verdict === "archived") {
    void forgetArchivedCase(
      queryClient,
      candidate.userId,
      candidate.caseId,
      candidate.roomId,
    );
    return;
  }
  if (verdict === "participant") {
    // 直接の確かめの開始の組（番号・世代・時刻）で、暫定の喪失を取り下げられるかを決める（#151 再レビュー 4878420a ④）
    startCaseParticipationPeriod(
      queryClient,
      candidate.userId,
      candidate.caseId,
      {
        login: candidate.login,
        since: candidate.since,
        id: candidate.evidenceId,
      },
    );
    return;
  }
  // 行の消失から確かめられないときは、何もしない（次のきっかけを受けられる状態に戻る）
  if (verdict === "unverified" && candidate.route === "list") return;
  if (verdict === "unverified") {
    hideUnconfirmedContent(queryClient, candidate);
    return;
  }
  confirmLoss(queryClient, candidate, verdict);
}

/** 復元の守り（#342）が確定の入口に渡す判定。forbidden は概要の 403（一般の unverified は渡さない） */
export type VerifiedCaseAccessVerdict =
  "participant" | "lost" | "notFound" | "switched" | "forbidden";

/**
 * confirmed：参加者を採用できた・本人のアーカイブが成功して中身を描き替えた／handedOff：片付け・入口への引き渡しが成立した／
 * unverified：照合で採用できなかった・本人の結果待ちが破棄されて、読み込み直しを求めていない
 */
export type VerifiedCaseAccessSettlement =
  "confirmed" | "handedOff" | "unverified";

/**
 * 復元の守り（#342）の確定の入口。照合（stillCurrent）が成り立たなければ、副作用なしで unverified を返す（守りは再試行を出す）。
 * participant は確かめの成功だけを返し、参加の期間を進めない（通常の確かめの期間・印を、復元の答えで動かさないため）。
 * forbidden（概要の 403）は、中身の拒否で確かめられないときと同じに、中身を隠して読み込み直す（合図・下書きの消去はしない）
 */
export function settleVerifiedCaseAccess(
  queryClient: QueryClient,
  context: CaseAccessContext,
  verdict: VerifiedCaseAccessVerdict,
): VerifiedCaseAccessSettlement | Promise<VerifiedCaseAccessSettlement> {
  // 別の利用者に替わったときは、セッションの利用者がもう違うので照合せず、切り替えの入口が動いているかだけを見る
  if (verdict === "switched")
    return isUserSwitchReloadRequested() ? "handedOff" : "unverified";
  if (!stillCurrent(queryClient, context)) return "unverified";
  if (verdict === "participant") return "confirmed";
  const requested =
    verdict === "forbidden"
      ? hideUnconfirmedContent(queryClient, context)
      : confirmLoss(queryClient, context, verdict);
  return handOffAfterOwnArchive(queryClient, context, requested);
}

/**
 * 復元の守りへ返す結果。本人のアーカイブの結果を待っている・成功しているときは、読み込み直しは行わないので、覆いを残さないように分ける（T3）：
 * 成功（応答の前後どちらでも）は、表示中の件名・番号・本文を捨てて描き替えてから、参加者と同じに覆いを外す（confirmed。R2）。
 * 失敗・時間切れは、待っていた読み込み直しを求めた後なので handedOff。
 * 待ちが破棄された（参加し直した・セッションが替わった）ときは、読み込み直しを求めていないので unverified（守りが再試行を出す。R1）
 */
function handOffAfterOwnArchive(
  queryClient: QueryClient,
  context: CaseAccessContext,
  /** この確定の中で、読み込み直しを求めたか */
  requested: boolean,
): VerifiedCaseAccessSettlement | Promise<VerifiedCaseAccessSettlement> {
  const verdict = ownArchiveVerdict(
    queryClient,
    context.userId,
    context.caseId,
    context.login,
  );
  // 記録が無いのに読み込み直しを求めていない（判定が食い違った）なら、引き渡しにせず再試行に戻す（#151 再レビュー 重大3）
  if (verdict === null) return requested ? "handedOff" : "unverified";
  if (verdict === "succeeded")
    return releaseAfterOwnArchive(queryClient, context);
  return verdict.then((outcome) => {
    if (outcome === "succeeded")
      return releaseAfterOwnArchive(queryClient, context);
    return outcome === "failed" ? "handedOff" : "unverified";
  });
}

/**
 * 本人のアーカイブの成功で、覆いを外す前の出口（R2）。404 の確定は概要・一覧の行を残し、本人の成功の片付け（useArchiveCase）は
 * この知らせより後に動くので、ここでも同じ片付けを同期で行う（重ねて行っても同じ結果）。
 * キャッシュの変更は、Query の通知の配布（notifyManager の予定）で画面に届き、React はその購読（useSyncExternalStore）を同期の優先度で描く。
 * そのため、通知の配布の列の最後に置いた知らせを待ってから外す：外した最初の時点に、前の件名・番号・本文を描かない
 */
async function releaseAfterOwnArchive(
  queryClient: QueryClient,
  { userId, caseId, roomId }: CaseAccessContext,
): Promise<VerifiedCaseAccessSettlement> {
  // 片付けの完了は待たない（同期の部分で捨てる）。切り離した処理の失敗は、返す Promise の外なので、それぞれ標準の報告へ渡す
  forgetArchivedCase(queryClient, userId, caseId, roomId).catch(
    (error: unknown) => reportError(error),
  );
  forgetCaseSummary(queryClient, userId, caseId).catch((error: unknown) =>
    reportError(error),
  );
  await new Promise<void>((resolve) => {
    notifyManager.schedule(resolve);
  });
  return "confirmed";
}

/**
 * 確かめを始めたときの利用者の世代・参加の期間のままか（古い答えを、新しい世代・期間に作用させない。切り替えは verdict の switched で扱う）。
 * 決定事項の共有の確認画面（#561）も、確定に渡す前に、古い答えかの見分けに使う
 */
export function stillCurrent(
  queryClient: QueryClient,
  candidate: CaseAccessContext,
): boolean {
  return (
    sessionUserId(queryClient) === candidate.userId &&
    currentUserGeneration(queryClient) === candidate.generation &&
    currentLossPeriod(queryClient, candidate.userId, candidate.caseId) ===
      candidate.period
  );
}

async function verifyOutside(
  queryClient: QueryClient,
  candidate: Candidate,
): Promise<void> {
  const verification = claimCaseVerification(
    queryClient,
    candidate.userId,
    candidate.caseId,
    candidate.route,
  );
  if (verification === null) return;
  let verdict: CaseAccessVerdict;
  try {
    verdict = await verifyBySummaryFetch(candidate.caseId);
  } finally {
    verification.release();
  }
  // 確かめの間に利用者が替わった（戻った場合も）・ログアウトした・参加者に戻った：古い答えを作用させない
  if (!stillCurrent(queryClient, candidate)) return;
  settleOutside(
    queryClient,
    { ...candidate, route: verification.route },
    verdict,
  );
}

/** きっかけを、S-17 の担当へ渡すか、画面の外で確かめる */
function dispatchCandidate(
  queryClient: QueryClient,
  state: MonitorState,
  candidate: Candidate,
  handlers: CaseAccessLossHandler[],
): void {
  if (handlers.length > 0) {
    // S-17 の担当に任せる。進行中の確かめがあれば、担当の側で経路だけを引き継ぐ
    for (const handler of handlers) handler.onDenied(candidate.route);
    return;
  }
  verifyOutside(queryClient, candidate).catch((error: unknown) =>
    reportError(error),
  );
}

function rowsLost(
  before: ThreadListRow[],
  after: ThreadListRow[],
): Map<string, string> {
  const remaining = new Set(after.map((row) => row.parentId));
  // 案件ごとにまとめる（同じ案件の行が複数消えても、確かめは1回）。値は、その案件の部屋の ID
  const lost = new Map<string, string>();
  for (const row of before)
    if (row.caseId !== null && !remaining.has(row.parentId))
      lost.set(row.caseId, row.roomId);
  return lost;
}

/** 見張りを登録する。返り値は解除の関数。同じ QueryClient に何回呼んでも、購読は1つ（最後の解除で外れる） */
export function installCaseAccessLossMonitor(
  queryClient: QueryClient,
): () => void {
  const state = stateOf(queryClient);
  state.installs += 1;
  if (state.stop === null) state.stop = subscribe(queryClient, state);
  let uninstalled = false;
  return () => {
    if (uninstalled) return;
    uninstalled = true;
    state.installs -= 1;
    if (state.installs > 0) return;
    state.stop?.();
    state.stop = null;
  };
}

function subscribe(queryClient: QueryClient, state: MonitorState): () => void {
  const cache = queryClient.getQueryCache();
  type ListSnapshot = { generation: number; rows: ThreadListRow[] };
  const snapshots = new WeakMap<Query, ListSnapshot>();
  // 一時エラーで本文を含むキャッシュを失っても、回復後に行を比べられるよう ID だけを覚える。
  let lastLoaded = new WeakMap<Query, ListSnapshot>();
  let listUserId = sessionUserId(queryClient);

  const onListFetched = (query: Query) => {
    const snapshot = snapshots.get(query);
    snapshots.delete(query);
    const userId = sessionUserId(queryClient);
    if (
      snapshot === undefined ||
      userId === undefined ||
      snapshot.generation !== state.generation
    )
      return;
    const rows = threadListRows(query.state.data);
    lastLoaded.set(query, { generation: snapshot.generation, rows });
    for (const [caseId, roomId] of rowsLost(snapshot.rows, rows))
      dispatchCandidate(
        queryClient,
        state,
        {
          userId,
          caseId,
          roomId,
          route: "list",
          generation: state.generation,
          period: currentLossPeriod(queryClient, userId, caseId),
          since: Date.now(),
          login: captureLoginGeneration(),
          evidenceId: nextLossEvidenceId(),
        },
        [...state.handlers].filter(
          (h) => h.userId === userId && h.caseId === caseId,
        ),
      );
  };

  const onListAction = (query: Query, action: ListAction) => {
    if (action.type === "fetch") {
      const previous = lastLoaded.get(query);
      snapshots.set(query, {
        generation: state.generation,
        rows:
          query.state.data === undefined &&
          previous?.generation === state.generation
            ? previous.rows
            : threadListRows(query.state.data),
      });
    } else if (action.type === "success" && action.manual !== true) {
      onListFetched(query);
    } else if (action.type === "success" || action.type === "error") {
      snapshots.delete(query);
      if (action.type === "success" || !isTransientReadFailure(action.error))
        lastLoaded.delete(query);
    }
  };

  /** 別の利用者に替わったら、世代を進める（切り替えの見張りがキャッシュを捨てるのと同じ区切り。比較の元は世代で無効になる） */
  const followUser = () => {
    const next = sessionUserId(queryClient);
    if (next !== listUserId) {
      listUserId = next;
      lastLoaded = new WeakMap();
    }
    if (next === undefined || next === state.knownUserId) return;
    if (state.knownUserId !== undefined) state.generation += 1;
    state.knownUserId = next;
  };

  const onDenied = (query: Query) => {
    const { queryKey } = query;
    const { data } = query.state;
    const handlers = handlersFor(state, queryKey, data);
    if (handlers.length > 0) {
      // S-17 の担当に任せる。進行中の確かめがあれば、その持ち主が、上がった経路で最後まで処理する
      for (const handler of handlers) handler.onDenied("content");
      return;
    }
    const userId = sessionUserId(queryClient);
    if (userId === undefined) return;
    const target = outsideTarget(queryClient, userId, queryKey, data);
    if (target === null) return;
    dispatchCandidate(
      queryClient,
      state,
      {
        userId,
        ...target,
        route: "content",
        generation: state.generation,
        period: currentLossPeriod(queryClient, userId, target.caseId),
        since: Date.now(),
        login: captureLoginGeneration(),
        evidenceId: nextLossEvidenceId(),
      },
      [],
    );
  };

  followUser();
  return cache.subscribe((event: QueryCacheNotifyEvent) => {
    followUser();
    if (event.type === "removed") {
      snapshots.delete(event.query);
      lastLoaded.delete(event.query);
      return;
    }
    if (event.type !== "updated") return;
    const { query, action } = event;
    if (query.queryKey[0] === "cases" && query.queryKey[1] === "summary") {
      if (action.type === "fetch")
        summaryFetchEvidence.set(query, {
          since: Date.now(),
          login: captureLoginGeneration(),
          id: nextLossEvidenceId(),
        });
      else bindSummaryAnswer(query, action);
    }
    // 捨てられた Query に遅れて届いた応答は、使わない
    if (cache.get(query.queryHash) !== query) return;
    const isList =
      query.queryKey.length === threadKeys.list.length &&
      threadKeys.list.every((part, index) => query.queryKey[index] === part);
    if (isList) {
      onListAction(query, action);
      return;
    }
    if (action.type !== "error") return;
    const { error } = action;
    if (!isApiError(error) || !ACCESS_LOSS_STATUSES.includes(error.status))
      return;
    onDenied(query);
  });
}

/**
 * 参加の証明を受理した後に届いた、いまのログインと見分けられない喪失（開始の世代を読めない取得の 404 など。#151 再レビュー 04:07 重大2）：
 * 受理した参加を覆さず、消さず・合図せず・旧方式の印も足さず、暫定の喪失として残す（入口への登録は呼ぶ側が済ませている）。
 * 後に届いた、この根拠より後に始めたいまのログインの参加者の取得で、その案件の分だけ取り下げる（回答50A）。
 * 確かめ直しの最中なら、別の根拠として合流させる（その確かめ直しの後に、もう一度確かめ直して決める）
 */
function leaveProvisionalLoss(
  marks: LossMarks,
  context: CaseLossEffectContext,
): void {
  if (marks.announced) return;
  if (marks.rechecking) {
    marks.afterProofPending = true;
    noteIndependentEvidence(marks, context);
    return;
  }
  const evidence = {
    login: context.login,
    since: context.since,
    id: context.evidenceId,
  };
  if (marks.undecided && marks.recheckEvidence !== null)
    marks.conflicts.push(evidence);
  else {
    marks.recheckEvidence = evidence;
    marks.conflicts = [];
    marks.recheckStartId = undefined;
  }
  marks.undecided = true;
  marks.afterProofPending = true;
}

/**
 * その案件の喪失を、受理した参加の証明の後の確かめ直しで決めている最中か、決められずに未決で残しているか（項目56 重大3）。
 * 画面は、この間に描いた喪失の後も、次の独立した取得の答えを一度受ける
 */
export function isCaseLossUnsettled(
  queryClient: QueryClient,
  userId: string,
  caseId: string,
): boolean {
  const marks = marksOf(stateOf(queryClient), markOf(userId, caseId));
  return (
    !marks.announced &&
    marks.afterProofPending &&
    (marks.rechecking || marks.undecided)
  );
}
