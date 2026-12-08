// API通信の共通部分（C-46）。Axiosのインスタンスはここで1つだけ作り、全体で使う。
import axios, {
  AxiosError,
  AxiosHeaders,
  CanceledError,
  type AxiosAdapter,
  type AxiosPromise,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from "axios";
import { z } from "zod";
import { EXPECTED_USER_ID_HEADER } from "../../../shared/session-user-header";

/** immediate：読み取りの失敗の方針に渡さず、すぐに失敗を返す（答えを待って止まってはいけない確かめの取得。#391） */
export type ReadFailureMode = "immediate";

declare module "axios" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- 型の拡張（declaration merging）は元の型と同じ型引数を書く決まりで、使わない型引数が残るため
  interface AxiosRequestConfig<D, P> {
    readFailureMode?: ReadFailureMode;
  }
}

export type ApiError = {
  status: number;
  code: string;
  message: string;
  fields?: string[];
};

const appErrorBodySchema = z.object({
  code: z.string(),
  message: z.string(),
  fields: z.array(z.string()).optional(),
});
const postErrorSchema = appErrorBodySchema.extend({
  status: z.union([z.literal(0), z.number().int().min(400).max(599)]),
});
// 補完前の本文がアプリの形だったかだけを、変換後のエラーにひも付ける。
const errorsWithAppBody = new WeakSet<object>();

/** POST の失敗の形を確かめる。応答なし（status: 0）は成否が分からない。 */
export function readPostError(value: unknown): ApiError | null {
  const result = postErrorSchema.safeParse(value);
  if (!result.success) return null;
  // 検証に通った元のオブジェクトで、変換時に付けた印を確かめる。
  return result.data.status === 0 || errorsWithAppBody.has(value as object)
    ? result.data
    : null;
}

let onUnauthenticated: ((error: ApiError) => void) | undefined;

// 401を受けたときの処理（認証の更新・ログイン画面への遷移）を、認証方式に合わせて登録する（C-15）
export function setUnauthenticatedHandler(handler: (error: ApiError) => void) {
  onUnauthenticated = handler;
}

/** 画面の利用者と、セッションの利用者が食い違ったときに、サーバーが返すエラーのコード（#298・ADR-0035） */
const SESSION_USER_MISMATCH = "SESSION_USER_MISMATCH";

/** 要求ヘッダーに付ける、想定の利用者を決める関数が受け取る、要求の情報 */
export type ExpectedUserIdRequest = { method: string; url: string };

let expectedUserIdProvider:
  ((request: ExpectedUserIdRequest) => string | undefined) | undefined;
let onSessionUserMismatch: ((error: ApiError) => void) | undefined;

// どの利用者として送るかは認証の機能が決める（ここは機能を知らない）。main.tsx が1回だけ登録する（#298）
export function setExpectedUserIdProvider(
  provider: (request: ExpectedUserIdRequest) => string | undefined,
) {
  expectedUserIdProvider = provider;
}

// 409 SESSION_USER_MISMATCH を受けたときの処理（セッションの取り直し）を登録する（#298）
export function setSessionUserMismatchHandler(
  handler: (error: ApiError) => void,
) {
  onSessionUserMismatch = handler;
}

export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? "/api",
  timeout: 10_000,
  withCredentials: true,
});

const REQUEST_ID_HEADER = "X-Request-Id";

// 要求：リクエストIDを付ける（C-30）
apiClient.interceptors.request.use((config) => {
  config.headers.set(REQUEST_ID_HEADER, crypto.randomUUID());
  return config;
});

/** 想定の利用者のヘッダーに、いまの提供元の値を付ける。値が無ければ（付けない要求・未登録）付けない */
function applyExpectedUserId(config: InternalAxiosRequestConfig): void {
  const userId = expectedUserIdProvider?.({
    method: config.method ?? "get",
    url: config.url ?? "",
  });
  if (userId !== undefined) config.headers.set(EXPECTED_USER_ID_HEADER, userId);
}

// 要求：想定の利用者を付ける（#298）。サーバーは、セッションの利用者と違えば断る（認可には使わない）
apiClient.interceptors.request.use((config) => {
  applyExpectedUserId(config);
  return config;
});

// 進行中の書き込みの要求（GET・HEAD・OPTIONS 以外）の数。資格を失ったときの読み込み直しが、MutationCache に載らない
// 直接の送信も待つため（#338）。持つのは数だけ（本文・URL を覚えない）
const READ_METHODS: readonly string[] = ["get", "head", "options"];
let pendingWrites = 0;
const pendingWriteListeners = new Set<() => void>();

function changePendingWrites(delta: number): void {
  pendingWrites += delta;
  pendingWriteListeners.forEach((listener) => listener());
}

export function getPendingWriteCount(): number {
  return pendingWrites;
}

export function subscribePendingWrites(listener: () => void): () => void {
  pendingWriteListeners.add(listener);
  return () => pendingWriteListeners.delete(listener);
}

// アダプター（実際の送信）を包んで数える。数えるのはアダプターの間だけなので、要求のインターセプターの例外・送信の前の取り消しでは
// 増えず、アダプターがどう終わっても finally で必ず減る
apiClient.interceptors.request.use((config) => {
  const method = (config.method ?? "get").toLowerCase();
  if (READ_METHODS.includes(method)) return config;
  const send = axios.getAdapter(config.adapter ?? apiClient.defaults.adapter);
  config.adapter = async (sending) => {
    changePendingWrites(1);
    try {
      return await send(sending);
    } finally {
      changePendingWrites(-1);
    }
  };
  return config;
});

/** 読み取りの失敗の方針に渡す、要求の情報。url は baseURL を除いた、要求に渡した値 */
export type ReadFailureRequest = {
  method: string;
  url: string;
  signal?: AbortSignal;
};

/** retry：新しく1回送り、その結果を返す／rejectOriginal：元の失敗を返す／cancel：送らずに取り消しの失敗を返す */
export type ReadFailureDecision = "retry" | "rejectOriginal" | "cancel";

/** 待たせる失敗の判断を返す。undefined なら待たせない */
export type ReadFailurePolicy = (
  request: ReadFailureRequest,
) => Promise<ReadFailureDecision> | undefined;

/**
 * 送り直しを、実際に送る直前（アダプターに渡す直前）に確かめ直す。undefined なら、いま送る。
 * 約束を返したら、その判断を待つ（retry なら、もう一度確かめてから送る）
 */
export type ReadResendCheck = (
  request: ReadFailureRequest,
) => Promise<ReadFailureDecision> | undefined;

/**
 * 送り直しの最中（送った後・応答の前）に、取りやめるべきになったら withdraw を呼ぶ見張りを登録する。返り値は見張りの解除
 */
export type ReadResendWatch = (
  request: ReadFailureRequest,
  withdraw: () => void,
) => () => void;

type ReadFailureRegistration = {
  policy: ReadFailurePolicy;
  beforeResend: ReadResendCheck | undefined;
  watchResend: ReadResendWatch | undefined;
  /** 登録が終わったか（差し替え・解除） */
  ended: boolean;
  /** 登録が終わったら、待っている要求を、方針の判断を待たずに元の失敗で返すための受け手（待ちが決着したら外す。文書の間ずっと残る約束を作らないため） */
  endReceivers: Set<() => void>;
  /** 最中の送り直しの取りやめ（登録が終わったときに呼ぶ。決着したら外す） */
  resending: Set<() => void>;
  end: () => void;
};

let readFailure: ReadFailureRegistration | null = null;

/**
 * 通常の読み取りの失敗（通信の失敗・時間切れ・5xx）を、待たせるかを決める方針を登録する（どの場面で待たせるかは機能が決める。ここは機能を知らない）。
 * beforeResend を渡すと、送り直しを決めてから実際に送るまでの間の変化も、送る直前に確かめ直せる。
 * watchResend を渡すと、送った後・応答の前の変化でも、送り直しを取りやめられる。
 * 返り値は登録の解除（繰り返し呼べる。差し替えの後に古い解除を呼んでも、新しい登録を外さない）
 */
export function setReadFailurePolicy(
  policy: ReadFailurePolicy,
  options: {
    beforeResend?: ReadResendCheck;
    watchResend?: ReadResendWatch;
  } = {},
): () => void {
  readFailure?.end();
  const endReceivers = new Set<() => void>();
  const resending = new Set<() => void>();
  const registered: ReadFailureRegistration = {
    policy,
    beforeResend: options.beforeResend,
    watchResend: options.watchResend,
    ended: false,
    endReceivers,
    resending,
    end: () => {
      registered.ended = true;
      for (const receive of [...endReceivers]) receive();
      for (const withdraw of [...resending]) withdraw();
    },
  };
  readFailure = registered;
  return () => {
    if (readFailure !== registered) return;
    readFailure = null;
    registered.end();
  };
}

/** 待たせてよい、応答の無い失敗（通信の失敗・時間切れ）。取り消し（ERR_CANCELED）・設定の誤りは含めない */
const HOLDABLE_CODES: readonly string[] = [
  AxiosError.ERR_NETWORK,
  AxiosError.ECONNABORTED,
  AxiosError.ETIMEDOUT,
];

type HoldableError = AxiosError<Partial<ApiError>> & {
  config: InternalAxiosRequestConfig & { url: string; signal?: AbortSignal };
};

/** 変換の前に見分ける（変換した後は、取り消しと通信の失敗が同じ形になるため） */
function isHoldable(
  error: AxiosError<Partial<ApiError>>,
): error is HoldableError {
  if (!axios.isAxiosError(error)) return false;
  const config = error.config;
  if (config?.url === undefined || config.readFailureMode === "immediate")
    return false;
  if ((config.method ?? "get").toLowerCase() !== "get") return false;
  // 方針が中断を見張れる信号でなければ、待たせない（待つ間に取り消せなくなるため）
  if (config.signal !== undefined && !(config.signal instanceof AbortSignal))
    return false;
  const status = error.response?.status;
  if (status !== undefined) return status >= 500 && status <= 599;
  return error.code !== undefined && HOLDABLE_CODES.includes(error.code);
}

// エラーを共通の形に変換する。もみ消さず、必ず失敗として返す（C-71・C-73）
function rejectAsApiError(
  error: AxiosError<Partial<ApiError>>,
): Promise<never> {
  const status = error.response?.status ?? 0;
  const data = error.response?.data;
  const body = data !== null && typeof data === "object" ? data : {};
  const apiError: ApiError = {
    status,
    code: body.code ?? (status === 0 ? "NETWORK_ERROR" : "UNKNOWN_ERROR"),
    message:
      body.message ??
      (status === 0
        ? "通信できませんでした。接続を確かめてください"
        : "エラーが発生しました"),
    fields: body.fields,
  };
  if (appErrorBodySchema.safeParse(data).success)
    errorsWithAppBody.add(apiError);
  if (status === 401) onUnauthenticated?.(apiError);
  if (isSessionUserMismatchError(apiError)) onSessionUserMismatch?.(apiError);
  return Promise.reject(apiError);
}

/** 送る直前の確かめで、送り直しを取りやめた（送っていない）。外側の要求が、元の失敗か取り消しで決着する */
class ResendWithdrawn extends Error {
  constructor(readonly decision: "rejectOriginal" | "cancel") {
    super("送り直しを取りやめた");
  }
}

/**
 * 判断の約束と、登録の終わり（と、渡されていれば中断）のうち、先に決まったほうを返す。
 * 終わりを待つ受け手・中断の聞き手は、この待ちが決着したら（成功も失敗も）外す。外さないと、登録が続く間、決着した待ちの分だけ残るため。
 * 判断の約束を先に並べるのは、同じ同期の処理で判断が先・登録の終わりが後に起きたら、先の判断を使うため
 */
function raceWithEnd(
  registered: ReadFailureRegistration,
  decision: Promise<ReadFailureDecision>,
  cancelSignal?: AbortSignal,
): Promise<ReadFailureDecision> {
  const cleanups: (() => void)[] = [];
  const other = registered.ended
    ? Promise.resolve<ReadFailureDecision>("rejectOriginal")
    : new Promise<ReadFailureDecision>((resolve) => {
        const receive = () => resolve("rejectOriginal");
        registered.endReceivers.add(receive);
        cleanups.push(() => registered.endReceivers.delete(receive));
        if (cancelSignal !== undefined) {
          const onAbort = () => resolve("cancel");
          cancelSignal.addEventListener("abort", onAbort);
          cleanups.push(() =>
            cancelSignal.removeEventListener("abort", onAbort),
          );
          // 聞き手を付ける前に中断済みなら、abort の知らせはもう来ないので、その場で決着させる
          if (cancelSignal.aborted) onAbort();
        }
      });
  const release = () => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  };
  return Promise.race([decision, other]).then(
    (next) => {
      release();
      return next;
    },
    (failure: unknown) => {
      release();
      throw failure;
    },
  );
}

/**
 * 送る直前の確かめと送信：登録が替わっていない・中断されていない・方針がいま送ってよいと答えたら、同じ同期の処理の中で送る
 * （確かめと送信の間に待ちを挟むと、その間の解除・読み込み直しの開始・中断を取りこぼすため）。
 * 方針が待つように答えたときだけ待ち、再開した後に、確かめを最初からやり直す
 */
function sendWhenPermitted(
  registered: ReadFailureRegistration,
  request: ReadFailureRequest,
  sendNow: () => AxiosPromise,
): AxiosPromise {
  if (readFailure !== registered)
    return Promise.reject(new ResendWithdrawn("rejectOriginal"));
  if (request.signal?.aborted === true)
    return Promise.reject(new ResendWithdrawn("cancel"));
  const waiting = registered.beforeResend?.(request);
  if (waiting === undefined) return sendNow();
  return raceWithEnd(registered, waiting, request.signal).then((next) =>
    next === "retry"
      ? sendWhenPermitted(registered, request, sendNow)
      : Promise.reject(new ResendWithdrawn(next)),
  );
}

/**
 * 取りやめた送り直しの信号。取りやめた後に、その送り直しの応答（401・409 など）が届いても、
 * 外側が既に決着しているので、401・409 の処理を動かさないための印（通常の要求・取りやめていない送り直しには付かない）
 */
const withdrawnResends = new WeakSet<object>();

/** 包んだアダプター → 包む前のアダプター（送り直しをさらに送り直すときに、確かめを重ねないため） */
const unguardedAdapters = new WeakMap<AxiosAdapter, AxiosAdapter>();

/**
 * 送り直す要求の設定。リクエストIDは、要求のインターセプターで新しく付け直す。
 * アダプターを包み、インターセプターを通った後、実際に送る直前に確かめ直す（決めてから送るまでの間の変化を取りこぼさないため）。
 * 想定の利用者のヘッダーは、その送る直前に、送る時点の提供元の値で付け直す（確かめで待つ間に、提供元の値が替わりうるため）
 */
function retryConfigOf(
  registered: ReadFailureRegistration,
  error: HoldableError,
  signal: AbortSignal,
): AxiosRequestConfig {
  const { config } = error;
  const headers = new AxiosHeaders(config.headers);
  headers.delete(REQUEST_ID_HEADER);
  const given = config.adapter ?? apiClient.defaults.adapter;
  const send = axios.getAdapter(
    typeof given === "function"
      ? (unguardedAdapters.get(given) ?? given)
      : given,
  );
  const request: ReadFailureRequest = {
    method: config.method ?? "get",
    url: config.url,
    signal,
  };
  const adapter: AxiosAdapter = (sending) =>
    sendWhenPermitted(registered, request, () => {
      sending.headers.delete(EXPECTED_USER_ID_HEADER);
      applyExpectedUserId(sending);
      return send(sending);
    });
  unguardedAdapters.set(adapter, send);
  return { ...config, headers, adapter, signal };
}

function rejectAsCanceled(error: HoldableError): Promise<never> {
  return rejectAsApiError(
    new CanceledError<Partial<ApiError>>(undefined, undefined, error.config),
  );
}

/**
 * 送り直す。送り直しには、取りやめに使う自前の信号を渡す（呼び出し元の信号の中断も、これに伝える）。
 * 送った後でも、方針の見張り・登録の終わり・呼び出し元の中断で取りやめたら、送り直しを中断し、その応答を待たずに、元の失敗（中断なら取り消し）で決着する。
 * 決着の後に届いた送り直しの応答は使わない（見張り・聞き手は、決着のときに外す）
 */
function resendHeld(
  registered: ReadFailureRegistration,
  error: HoldableError,
): Promise<unknown> {
  const caller = error.config.signal;
  if (caller?.aborted === true) return rejectAsCanceled(error);
  const resend = new AbortController();
  return new Promise<unknown>((resolve) => {
    let settled = false;
    const cleanups: (() => void)[] = [];
    const finish = (outcome: Promise<unknown>) => {
      if (settled) return;
      settled = true;
      for (const cleanup of cleanups.splice(0)) cleanup();
      resolve(outcome);
    };
    const withdraw = (decision: "rejectOriginal" | "cancel") => {
      if (settled) return;
      withdrawnResends.add(resend.signal);
      resend.abort();
      finish(
        decision === "cancel"
          ? rejectAsCanceled(error)
          : rejectAsApiError(error),
      );
    };
    const onCallerAbort = () => withdraw("cancel");
    const onEnded = () => withdraw("rejectOriginal");
    caller?.addEventListener("abort", onCallerAbort);
    cleanups.push(() => caller?.removeEventListener("abort", onCallerAbort));
    registered.resending.add(onEnded);
    cleanups.push(() => registered.resending.delete(onEnded));
    const unwatch = registered.watchResend?.(
      {
        method: error.config.method ?? "get",
        url: error.config.url,
        signal: caller,
      },
      onEnded,
    );
    // 見張りを付けている途中で取りやめた（決着した）なら、すぐ外す
    if (unwatch !== undefined) {
      if (settled) unwatch();
      else cleanups.push(unwatch);
    }
    // 見張りを付けた時点で、もう取りやめるべきだった（読み込み直しの最中・登録の終わりの後）なら、送らない
    if (readFailure !== registered) onEnded();
    if (settled) return;
    // 同じ apiClient で送る（要求・応答のインターセプターを通るので、401・409 の処理は内側で1回だけ動く。外側では変換し直さない）
    const retrying = apiClient
      .request(retryConfigOf(registered, error, resend.signal))
      .catch((failure: unknown) => {
        if (!(failure instanceof ResendWithdrawn)) throw failure;
        return failure.decision === "cancel"
          ? rejectAsCanceled(error)
          : rejectAsApiError(error);
      });
    retrying.then(
      () => finish(retrying),
      () => finish(retrying),
    );
  });
}

function settleHeld(
  registered: ReadFailureRegistration,
  decision: ReadFailureDecision,
  error: HoldableError,
): Promise<unknown> {
  if (decision === "rejectOriginal") return rejectAsApiError(error);
  if (decision === "cancel") return rejectAsCanceled(error);
  return resendHeld(registered, error);
}

// 応答：失敗は、登録された方針が待たせるもの以外、すぐに共通の形に変換して返す
apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError<Partial<ApiError>>) => {
    // 取りやめた送り直しの失敗は、変換も 401・409 の処理もせず、そのまま返す（外側が既に決着している）
    const signal = error?.config?.signal;
    if (signal !== undefined && withdrawnResends.has(signal))
      return Promise.reject(error);
    // 送り直しの取りやめは、送り直しを始めた外側の要求が、元の失敗で決着させる（ここでは変換しない）
    if (error instanceof ResendWithdrawn) return Promise.reject(error);
    const registered = readFailure;
    if (registered === null || !isHoldable(error))
      return rejectAsApiError(error);
    const { config } = error;
    const decision = registered.policy({
      method: config.method ?? "get",
      url: config.url,
      signal: config.signal,
    });
    if (decision === undefined) return rejectAsApiError(error);
    return raceWithEnd(registered, decision).then((next) =>
      settleHeld(registered, next, error),
    );
  },
);

// 競合（版の衝突・重複）の判定。ステータスだけでなくコードでも見る（409 には、競合ではないコードのものもあるため）
export function isConflictError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 409 &&
    "code" in error &&
    error.code === "CONFLICT"
  );
}

// 画面の利用者と、セッションの利用者の食い違い（#298）。競合（CONFLICT）とは別のものとして扱う
export function isSessionUserMismatchError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 409 &&
    "code" in error &&
    error.code === SESSION_USER_MISMATCH
  );
}
