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

// 要求：想定の利用者を付ける（#298）。サーバーは、セッションの利用者と違えば断る（認可には使わない）
apiClient.interceptors.request.use((config) => {
  const userId = expectedUserIdProvider?.({
    method: config.method ?? "get",
    url: config.url ?? "",
  });
  if (userId !== undefined) config.headers.set(EXPECTED_USER_ID_HEADER, userId);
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

type ReadFailureRegistration = {
  policy: ReadFailurePolicy;
  beforeResend: ReadResendCheck | undefined;
  /** 登録が終わったら（差し替え・解除）、待っている要求を、方針の判断を待たずに元の失敗で返す */
  ended: Promise<"rejectOriginal">;
  end: () => void;
};

let readFailure: ReadFailureRegistration | null = null;

/**
 * 通常の読み取りの失敗（通信の失敗・時間切れ・5xx）を、待たせるかを決める方針を登録する（どの場面で待たせるかは機能が決める。ここは機能を知らない）。
 * beforeResend を渡すと、送り直しを決めてから実際に送るまでの間の変化も、送る直前に確かめ直せる。
 * 返り値は登録の解除（繰り返し呼べる。差し替えの後に古い解除を呼んでも、新しい登録を外さない）
 */
export function setReadFailurePolicy(
  policy: ReadFailurePolicy,
  options: { beforeResend?: ReadResendCheck } = {},
): () => void {
  readFailure?.end();
  let end!: () => void;
  const ended = new Promise<"rejectOriginal">((resolve) => {
    end = () => resolve("rejectOriginal");
  });
  const registered: ReadFailureRegistration = {
    policy,
    beforeResend: options.beforeResend,
    ended,
    end,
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
  return Promise.race([waiting, registered.ended]).then((next) =>
    next === "retry"
      ? sendWhenPermitted(registered, request, sendNow)
      : Promise.reject(new ResendWithdrawn(next)),
  );
}

/** 包んだアダプター → 包む前のアダプター（送り直しをさらに送り直すときに、確かめを重ねないため） */
const unguardedAdapters = new WeakMap<AxiosAdapter, AxiosAdapter>();

/**
 * 送り直す要求の設定。管理しているヘッダー（リクエストID・想定の利用者）は、送る時点の値で付け直す。
 * アダプターを包み、インターセプターを通った後、実際に送る直前に確かめ直す（決めてから送るまでの間の変化を取りこぼさないため）
 */
function retryConfigOf(
  registered: ReadFailureRegistration,
  error: HoldableError,
): AxiosRequestConfig {
  const { config } = error;
  const headers = new AxiosHeaders(config.headers);
  headers.delete(REQUEST_ID_HEADER);
  headers.delete(EXPECTED_USER_ID_HEADER);
  const given = config.adapter ?? apiClient.defaults.adapter;
  const send = axios.getAdapter(
    typeof given === "function"
      ? (unguardedAdapters.get(given) ?? given)
      : given,
  );
  const request: ReadFailureRequest = {
    method: config.method ?? "get",
    url: config.url,
    signal: config.signal,
  };
  const adapter: AxiosAdapter = (sending) =>
    sendWhenPermitted(registered, request, () => send(sending));
  unguardedAdapters.set(adapter, send);
  return { ...config, headers, adapter };
}

function rejectAsCanceled(error: HoldableError): Promise<never> {
  return rejectAsApiError(
    new CanceledError<Partial<ApiError>>(undefined, undefined, error.config),
  );
}

function settleHeld(
  registered: ReadFailureRegistration,
  decision: ReadFailureDecision,
  error: HoldableError,
): Promise<unknown> {
  if (decision === "rejectOriginal") return rejectAsApiError(error);
  if (decision === "cancel") return rejectAsCanceled(error);
  // 同じ apiClient で送る（要求・応答のインターセプターを通るので、401・409 の処理は内側で1回だけ動く。外側では変換し直さない）
  return apiClient
    .request(retryConfigOf(registered, error))
    .catch((failure: unknown) => {
      if (!(failure instanceof ResendWithdrawn)) throw failure;
      return failure.decision === "cancel"
        ? rejectAsCanceled(error)
        : rejectAsApiError(error);
    });
}

// 応答：失敗は、登録された方針が待たせるもの以外、すぐに共通の形に変換して返す
apiClient.interceptors.response.use(
  (response) => response,
  (error: AxiosError<Partial<ApiError>>) => {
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
    return Promise.race([decision, registered.ended]).then((next) =>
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
