// #355 T1：表示の判定と、確かめ由来の取得を決着まで追う見張り。期待は計画5節・8節から独立に置く。
import { onlineManager, type QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { AxiosError, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  apiClient,
  setExpectedUserIdProvider,
  setSessionUserMismatchHandler,
  setUnauthenticatedHandler,
} from "../../services/api-client";
import {
  deferred355,
  failureOf355,
  newSessionClient355,
  respondSession355,
  SESSION_355,
  type SessionAnswer355,
} from "../../test/session-refetch-harness";
import { fetchSession } from "./api/auth-api";
import {
  beginSessionConfirmation,
  installSessionTrust,
  isSessionTrusted,
  isTransientSessionFailure,
  sessionGateOf,
  subscribeSessionTrust,
} from "./session-trust";
import {
  confirmSessionUserAfterMismatch,
  createSessionUserMismatchHandler,
} from "./session-user-mismatch-handler";

const KEY = ["auth", "session"] as const;
const clients: QueryClient[] = [];
const mountedClients = new Set<QueryClient>();
const stops: (() => void)[] = [];
const releases: (() => void)[] = [];

function client355() {
  const client = newSessionClient355();
  clients.push(client);
  return client;
}

function watch(client: QueryClient) {
  const stop = installSessionTrust(client);
  stops.push(stop);
  return stop;
}

function hold355() {
  const gate = deferred355();
  releases.push(gate.release);
  return gate;
}

function mountClient(client: QueryClient) {
  client.mount();
  mountedClients.add(client);
}

async function fetched() {
  const world = respondSession355();
  const client = client355();
  await client.fetchQuery({ queryKey: KEY, queryFn: fetchSession });
  return { client, world };
}

function registerConfirmation(client: QueryClient) {
  return createSessionUserMismatchHandler({
    queryClient: client,
    onOtherUser: vi.fn(),
  });
}

async function pausedConfirmation() {
  const t = await fetched();
  // Provider のない単体テストでも、再接続を QueryClient が受けられるようにする。
  mountClient(t.client);
  watch(t.client);
  registerConfirmation(t.client);
  onlineManager.setOnline(false);
  expect(await confirmSessionUserAfterMismatch()).toBe("unknown");
  expect(t.client.getQueryState(KEY)?.fetchStatus).toBe("paused");
  expect(isSessionTrusted()).toBe(true);
  return t;
}

beforeEach(() => {
  onlineManager.setOnline(true);
  setExpectedUserIdProvider(() => undefined);
  setUnauthenticatedHandler(() => undefined);
  setSessionUserMismatchHandler(() => undefined);
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  for (const client of clients) await client.cancelQueries();
  for (const stop of stops.splice(0).reverse()) stop();
  for (const client of clients.splice(0)) {
    if (mountedClients.has(client)) client.unmount();
    client.clear();
  }
  mountedClients.clear();
  onlineManager.setOnline(true);
});

describe("#355 T1 一時的な失敗と表示の判定", () => {
  it.each([401, 403, 404, 409, 429])(
    "#355 変異 T1 AC-3: HTTP %s は NETWORK_ERROR の印があっても、一時的な失敗ではない",
    (status) => {
      expect(isTransientSessionFailure({ status, code: "NETWORK_ERROR" })).toBe(
        false,
      );
    },
  );

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["文字列", "[UNIT_TEST]355不明な失敗"],
  ])(
    "#355 変異 T2 AC-3: データと信頼があっても、失敗が %s なら例外を投げず隠す",
    (_label, error) => {
      expect(
        sessionGateOf({
          isError: true,
          error,
          data: SESSION_355,
          trusted: true,
        }),
      ).toEqual({ kind: "unconfirmed" });
    },
  );

  it.each([
    ["通信の失敗・時間切れ", { status: 0, code: "NETWORK_ERROR" }],
    ["500", { status: 500, code: "INTERNAL_ERROR" }],
    ["503", { status: 503, code: "UNKNOWN_ERROR" }],
    ["599", { status: 599, code: "UNKNOWN_ERROR" }],
  ])(
    "#355 AC-2: isTransientSessionFailure は、%s を一時的な失敗とする",
    (_label, error) => {
      expect(isTransientSessionFailure(error)).toBe(true);
    },
  );

  it.each([
    ...[401, 403, 404, 422, 429, 499, 600].map((status): [string, unknown] => [
      String(status),
      { status, code: "UNKNOWN_ERROR" },
    ]),
    [
      "409 SESSION_USER_MISMATCH",
      { status: 409, code: "SESSION_USER_MISMATCH" },
    ],
    ["status 0 の別コード", { status: 0, code: "UNKNOWN_ERROR" }],
    ["文字列の status", { status: "500", code: "INTERNAL_ERROR" }],
    ["code なし", { status: 500 }],
    ["数値の code", { status: 500, code: 355 }],
    ["例外", new Error("x")],
    ["null", null],
    ["undefined", undefined],
    ["文字列", "x"],
  ])(
    "#355 AC-3: isTransientSessionFailure は、%s を一時的な失敗としない",
    (_label, error) => {
      expect(isTransientSessionFailure(error)).toBe(false);
    },
  );

  it.each(["ERR_NETWORK", "ECONNABORTED", "ETIMEDOUT"])(
    "#355 AC-2: apiClient が返す失敗の形（%s）が、一時的な失敗と判定される",
    async (code) => {
      const adapter = (config: InternalAxiosRequestConfig) =>
        Promise.reject(
          new AxiosError("[UNIT_TEST]355通信の失敗", code, config),
        );
      const error = await failureOf355(
        apiClient.get("/auth/session", { adapter }),
      );
      expect(error).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
      expect(isTransientSessionFailure(error)).toBe(true);
    },
  );

  it.each([500, 503])(
    "#355 AC-2: apiClient が返す失敗の形（%s）が、一時的な失敗と判定される",
    async (status) => {
      const world = respondSession355();
      world.answer = status;
      const error = await failureOf355(apiClient.get("/auth/session"));
      expect(error).toMatchObject({ status });
      expect(isTransientSessionFailure(error)).toBe(true);
    },
  );

  it.each([401, 403, 409, 429, "invalid"] as const)(
    "#355 AC-3: apiClient が返す失敗の形（%s）が、一時的な失敗と判定されない",
    async (answer) => {
      const world = respondSession355();
      world.answer = answer;
      const error = await failureOf355(fetchSession());
      expect(isTransientSessionFailure(error)).toBe(false);
    },
  );

  const gates: {
    ac: number;
    label: string;
    isError: boolean;
    error: unknown;
    data: typeof SESSION_355 | undefined;
    trusted: boolean;
    kind: "checking" | "ready" | "unauthenticated" | "unconfirmed";
  }[] = [];
  for (const data of [undefined, SESSION_355]) {
    for (const trusted of [false, true]) {
      gates.push({
        ac: data === undefined ? 4 : 2,
        label: `失敗なし・データ${data === undefined ? "なし" : "あり"}・trusted=${trusted}`,
        isError: false,
        error: null,
        data,
        trusted,
        kind: data === undefined ? "checking" : "ready",
      });
      gates.push({
        ac: 3,
        label: `401・データ${data === undefined ? "なし" : "あり"}・trusted=${trusted}`,
        isError: true,
        error: { status: 401, code: "UNAUTHENTICATED" },
        data,
        trusted,
        kind: "unauthenticated",
      });
      gates.push({
        ac: data !== undefined && trusted ? 2 : 4,
        label: `通信の失敗・データ${data === undefined ? "なし" : "あり"}・trusted=${trusted}`,
        isError: true,
        error: { status: 0, code: "NETWORK_ERROR" },
        data,
        trusted,
        kind: data !== undefined && trusted ? "ready" : "unconfirmed",
      });
      gates.push({
        ac: 3,
        label: `403・データ${data === undefined ? "なし" : "あり"}・trusted=${trusted}`,
        isError: true,
        error: { status: 403, code: "FORBIDDEN" },
        data,
        trusted,
        kind: "unconfirmed",
      });
    }
  }
  it.each(gates)(
    "#355 AC-$ac: sessionGateOf は、$label のとき $kind を返す",
    ({ kind, ...view }) => {
      const gate = sessionGateOf(view);
      expect(gate.kind).toBe(kind);
      if (kind === "ready") {
        expect(gate).toEqual({ kind: "ready", session: view.data });
        if (gate.kind === "ready") expect(gate.session).toBe(view.data);
      } else expect(gate).toEqual({ kind });
    },
  );
});

describe("#355 T1 信頼の見張り", () => {
  it("#355 変異 T3 AC-3: 確かめの処理中に Query を作り直し、成功を書いても、続く確かめの通信の失敗では隠す", async () => {
    const { client, world } = await fetched();
    watch(client);
    const end = beginSessionConfirmation();
    client.removeQueries({ queryKey: KEY, exact: true });
    expect(client.getQueryState(KEY)).toBeUndefined();
    client.setQueryData(KEY, SESSION_355);
    expect(isSessionTrusted()).toBe(true);

    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY, exact: true });
    end();

    expect(client.getQueryState(KEY)).toMatchObject({
      status: "error",
      fetchStatus: "idle",
      data: SESSION_355,
    });
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 変異 T3 AC-3・AC-4: 確かめ終了後の取得を Query ごと取り除くと、作り直した Query の最初の通常取得の失敗には追跡を持ち越さない", async () => {
    const { client, world } = await fetched();
    watch(client);
    const end = beginSessionConfirmation();
    const hold = hold355();
    world.holds.push(hold.promise);
    const pending = client.refetchQueries({ queryKey: KEY, exact: true });
    await waitFor(() => expect(world.holds).toHaveLength(0));
    expect(client.getQueryState(KEY)?.fetchStatus).toBe("fetching");
    end();
    client.removeQueries({ queryKey: KEY, exact: true });
    hold.release();
    await pending;
    expect(client.getQueryState(KEY)).toBeUndefined();

    world.answer = "network";
    expect(
      await failureOf355(
        client.fetchQuery({ queryKey: KEY, queryFn: fetchSession }),
      ),
    ).toMatchObject({ status: 0, code: "NETWORK_ERROR" });

    const state = client.getQueryState(KEY);
    expect(state).toMatchObject({
      status: "error",
      fetchStatus: "idle",
      data: undefined,
    });
    expect(isSessionTrusted()).toBe(true);
    expect(
      sessionGateOf({
        isError: true,
        error: state?.error,
        data: undefined,
        trusted: isSessionTrusted(),
      }),
    ).toEqual({ kind: "unconfirmed" });
  });

  it("#355 変異 T4 AC-3: 別 Query と同じ接頭辞の Query が先にあっても、登録時のセッション取得を決着まで追う", async () => {
    const world = respondSession355();
    const client = client355();
    client.setQueryData(["test", "other"], "[UNIT_TEST]355別Query");
    client.setQueryData([...KEY, "other"], "[UNIT_TEST]355同じ接頭辞");
    await client.fetchQuery({ queryKey: KEY, queryFn: fetchSession });
    const hold = hold355();
    world.answer = "network";
    world.holds.push(hold.promise);
    const pending = client.refetchQueries({ queryKey: KEY, exact: true });
    await waitFor(() => expect(world.holds).toHaveLength(0));
    expect(client.getQueryState(KEY)?.fetchStatus).toBe("fetching");

    watch(client);
    expect(isSessionTrusted()).toBe(true);
    hold.release();
    await pending;

    expect(client.getQueryState(KEY)).toMatchObject({
      status: "error",
      fetchStatus: "idle",
    });
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 変異 T5 AC-3: 登録時から隠す状態なら、通常の403と確かめの通信の失敗では再通知せず、成功で一度だけ通知する", async () => {
    const { client, world } = await fetched();
    world.answer = 403;
    await client.refetchQueries({ queryKey: KEY, exact: true });
    watch(client);
    expect(isSessionTrusted()).toBe(false);
    const listener = vi.fn();
    stops.push(subscribeSessionTrust(listener));

    await client.refetchQueries({ queryKey: KEY, exact: true });
    expect(isSessionTrusted()).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    const end = beginSessionConfirmation();
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY, exact: true });
    end();
    expect(isSessionTrusted()).toBe(false);
    expect(listener).not.toHaveBeenCalled();

    world.answer = "success";
    await client.refetchQueries({ queryKey: KEY, exact: true });
    expect(isSessionTrusted()).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("#355 変異 T6 AC-2・AC-3: 古い登録の解除は、新しい登録の信頼と進行中の確かめを変えず、その後の通常の一時的な失敗では表示を保つ", async () => {
    const { client: first, world } = await fetched();
    const oldStop = watch(first);
    const second = client355();
    second.setQueryData(KEY, SESSION_355);
    watch(second);
    const end = beginSessionConfirmation();
    const hold = hold355();
    world.answer = "network";
    world.holds.push(hold.promise);
    const pending = second.refetchQueries({ queryKey: KEY, exact: true });
    await waitFor(() => expect(world.holds).toHaveLength(0));
    const listener = vi.fn();
    stops.push(subscribeSessionTrust(listener));

    oldStop();
    expect(isSessionTrusted()).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    expect(second.getQueryState(KEY)?.fetchStatus).toBe("fetching");
    hold.release();
    await pending;
    end();
    expect(second.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(false);

    world.answer = "success";
    await second.refetchQueries({ queryKey: KEY, exact: true });
    expect(isSessionTrusted()).toBe(true);
    world.answer = "network";
    await second.refetchQueries({ queryKey: KEY, exact: true });
    expect(second.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 変異 T7 AC-3: 聞き手Aだけを繰り返し解除しても、信頼の変更は聞き手Bだけに一度届く", async () => {
    const { client, world } = await fetched();
    watch(client);
    const listenerA = vi.fn();
    const listenerB = vi.fn();
    const stopA = subscribeSessionTrust(listenerA);
    stops.push(stopA, subscribeSessionTrust(listenerB));

    stopA();
    stopA();
    world.answer = 403;
    await client.refetchQueries({ queryKey: KEY, exact: true });

    expect(isSessionTrusted()).toBe(false);
    expect(listenerA).not.toHaveBeenCalled();
    expect(listenerB).toHaveBeenCalledTimes(1);
  });

  it("#355 変異 T8 AC-3: 再登録の前の確かめの終わりを初めて知らせても、新しい登録の取得を追跡し、その通信の失敗で隠す", async () => {
    const { client: first, world } = await fetched();
    watch(first);
    const oldEnd = beginSessionConfirmation();
    const second = client355();
    second.setQueryData(KEY, SESSION_355);
    watch(second);
    const end = beginSessionConfirmation();
    const hold = hold355();
    world.answer = "network";
    world.holds.push(hold.promise);
    const pending = second.refetchQueries({ queryKey: KEY, exact: true });
    await waitFor(() => expect(world.holds).toHaveLength(0));
    expect(first.getQueryState(KEY)?.fetchStatus).toBe("idle");

    oldEnd();
    expect(second.getQueryState(KEY)?.fetchStatus).toBe("fetching");
    expect(isSessionTrusted()).toBe(true);
    hold.release();
    await pending;
    end();

    expect(second.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(false);
  });

  it.each(["fetching", "paused"] as const)(
    "#355 変異 T9 AC-3: 確かめの終わりでは別 Query の idle を使わず、本物のセッションの %s が通信の失敗で決着するまで追う",
    async (state) => {
      const world = respondSession355();
      const client = client355();
      client.setQueryData(["test", "other"], "[UNIT_TEST]355別Query");
      client.setQueryData([...KEY, "other"], "[UNIT_TEST]355同じ接頭辞");
      await client.fetchQuery({ queryKey: KEY, queryFn: fetchSession });
      mountClient(client);
      watch(client);
      const end = beginSessionConfirmation();
      const hold = hold355();
      world.answer = "network";
      world.holds.push(hold.promise);
      if (state === "paused") onlineManager.setOnline(false);
      const pending = client.refetchQueries({ queryKey: KEY, exact: true });
      expect(client.getQueryState(KEY)?.fetchStatus).toBe(state);

      end();
      expect(isSessionTrusted()).toBe(true);
      onlineManager.setOnline(true);
      await waitFor(() => expect(world.holds).toHaveLength(0));
      hold.release();
      await pending;
      await waitFor(() =>
        expect(client.getQueryState(KEY)).toMatchObject({
          status: "error",
          fetchStatus: "idle",
        }),
      );
      expect(isSessionTrusted()).toBe(false);
    },
  );

  it("#355 変異 T10 AC-4: Query がないまま確かめを始めて終えても、例外を投げず確認中になる", () => {
    const client = client355();
    watch(client);
    const end = beginSessionConfirmation();

    expect(end).not.toThrow();
    expect(client.getQueryState(KEY)).toBeUndefined();
    expect(
      sessionGateOf({
        isError: false,
        error: null,
        data: undefined,
        trusted: isSessionTrusted(),
      }),
    ).toEqual({ kind: "checking" });
  });

  it("#355 変異 T10 AC-2・AC-3: データありの idle で確かめを終えた後は、次の通常取得の通信の失敗でも信頼と表示を保つ", async () => {
    const { client, world } = await fetched();
    watch(client);
    expect(client.getQueryState(KEY)?.fetchStatus).toBe("idle");
    const end = beginSessionConfirmation();
    end();
    world.answer = "network";

    await client.refetchQueries({ queryKey: KEY, exact: true });

    expect(client.getQueryState(KEY)).toMatchObject({
      status: "error",
      fetchStatus: "idle",
      data: SESSION_355,
    });
    expect(isSessionTrusted()).toBe(true);
    expect(
      sessionGateOf({
        isError: true,
        error: client.getQueryState(KEY)?.error,
        data: SESSION_355,
        trusted: isSessionTrusted(),
      }),
    ).toEqual({ kind: "ready", session: SESSION_355 });
  });

  it("#355 AC-3: 見張りを登録していない間、isSessionTrusted は false", () => {
    expect(isSessionTrusted()).toBe(false);
    const stop = watch(client355());
    stop();
    expect(isSessionTrusted()).toBe(false);
    stop();
    expect(isSessionTrusted()).toBe(false);
  });

  it.each(["Query が無い", "成功している"])(
    "#355 AC-2: 登録の直後（セッションの %s）は true",
    async (state) => {
      const client =
        state === "Query が無い" ? client355() : (await fetched()).client;
      watch(client);
      expect(isSessionTrusted()).toBe(true);
    },
  );

  it("#355 AC-3: 登録した時点で、セッションの Query が失敗の状態なら false", async () => {
    const { client, world } = await fetched();
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY });
    expect(client.getQueryState(KEY)?.status).toBe("error");
    watch(client);
    expect(isSessionTrusted()).toBe(false);
  });

  it.each(["fetching", "paused"] as const)(
    "#355 AC-3: 登録時にセッションの取得が %s で残っていたら、決着まで確かめ由来として追い、通信の失敗で false にする（軽微1）",
    async (state) => {
      const { client, world } = await fetched();
      mountClient(client);
      world.answer = "network";
      const hold = hold355();
      world.holds.push(hold.promise);
      if (state === "paused") onlineManager.setOnline(false);
      const pending = client.refetchQueries({ queryKey: KEY });
      await waitFor(() =>
        expect(client.getQueryState(KEY)?.fetchStatus).toBe(state),
      );
      watch(client);
      expect(isSessionTrusted()).toBe(true);
      onlineManager.setOnline(true);
      hold.release();
      await pending;
      await waitFor(() =>
        expect(client.getQueryState(KEY)?.fetchStatus).toBe("idle"),
      );
      expect(client.getQueryState(KEY)?.status).toBe("error");
      expect(isSessionTrusted()).toBe(false);
    },
  );

  it.each(["network", 500] as const)(
    "#355 AC-2: 取得済みの後の取り直しが、%s で終わっても true のまま",
    async (answer) => {
      const { client, world } = await fetched();
      watch(client);
      const listener = vi.fn();
      stops.push(subscribeSessionTrust(listener));
      world.answer = answer;
      await client.refetchQueries({ queryKey: KEY });
      expect(client.getQueryState(KEY)?.status).toBe("error");
      expect(isSessionTrusted()).toBe(true);
      expect(listener).not.toHaveBeenCalled();
    },
  );

  it.each([403, 429, "invalid"] as const)(
    "#355 AC-3: 取り直しが %s で終わると false になり、その後の通信の失敗でも false のまま、成功で true に戻る",
    async (answer) => {
      const { client, world } = await fetched();
      watch(client);
      const listener = vi.fn();
      stops.push(subscribeSessionTrust(listener));
      world.answer = answer;
      await client.refetchQueries({ queryKey: KEY });
      expect(isSessionTrusted()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(1);
      world.answer = "network";
      await client.refetchQueries({ queryKey: KEY });
      expect(isSessionTrusted()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(1);
      world.answer = "success";
      await client.refetchQueries({ queryKey: KEY });
      expect(isSessionTrusted()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["network", 500] as const)(
    "#355 AC-3: 409 の後の確かめの取り直しが、%s で終わると、失敗が一時的でも false になる",
    async (answer) => {
      const { client, world } = await fetched();
      watch(client);
      registerConfirmation(client);
      world.answer = answer;
      expect(await confirmSessionUserAfterMismatch()).toBe("unknown");
      expect(isSessionTrusted()).toBe(false);
      world.answer = "network";
      await client.refetchQueries({ queryKey: KEY });
      expect(isSessionTrusted()).toBe(false);
      world.answer = "success";
      await client.refetchQueries({ queryKey: KEY });
      expect(isSessionTrusted()).toBe(true);
    },
  );

  it.each(["network", 500] as const)(
    "#355 AC-3: 409 の後の確かめの取得が一時停止したまま確かめが終わり、再開した取得が %s で終わると false になる",
    async (answer) => {
      const { client, world } = await pausedConfirmation();
      world.answer = answer;
      onlineManager.setOnline(true);
      await waitFor(() =>
        expect(client.getQueryState(KEY)?.status).toBe("error"),
      );
      expect(client.getQueryState(KEY)?.fetchStatus).toBe("idle");
      expect(isSessionTrusted()).toBe(false);
    },
  );

  it("#355 AC-3: 一時停止から再開した確かめの取得が成功すると true のまま、その後の通常の取り直しの通信の失敗では true のまま", async () => {
    const { client, world } = await pausedConfirmation();
    const before = world.calls;
    onlineManager.setOnline(true);
    await waitFor(() => {
      expect(world.calls).toBe(before + 1);
      expect(client.getQueryState(KEY)?.fetchStatus).toBe("idle");
    });
    expect(client.getQueryState(KEY)?.status).toBe("success");
    expect(isSessionTrusted()).toBe(true);
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(true);
  });

  it.each([
    { label: "合流（cancelRefetch: false）", cancelRefetch: false },
    { label: "置き換え（cancelRefetch: true）", cancelRefetch: true },
  ])(
    "#355 AC-3: 一時停止した確かめの取得に通常の取り直しが $label し、通信の失敗で終わると false になる（軽微3）",
    async ({ cancelRefetch }) => {
      const { client, world } = await pausedConfirmation();
      world.answer = "network";
      await client.refetchQueries({ queryKey: KEY }, { cancelRefetch });
      expect(client.getQueryState(KEY)?.fetchStatus).toBe("paused");
      onlineManager.setOnline(true);
      await waitFor(() =>
        expect(client.getQueryState(KEY)?.status).toBe("error"),
      );
      expect(isSessionTrusted()).toBe(false);
    },
  );

  it("#355 AC-3: 一時停止した確かめの取得が、取り消されて前の状態に戻ると true のまま。その後の通常の取り直しの通信の失敗でも true のまま", async () => {
    const { client, world } = await pausedConfirmation();
    await client.cancelQueries({ queryKey: KEY });
    expect(client.getQueryState(KEY)).toMatchObject({
      status: "success",
      fetchStatus: "idle",
    });
    world.answer = "network";
    onlineManager.setOnline(true);
    await client.refetchQueries({ queryKey: KEY });
    expect(client.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-3: 一時停止した確かめの取得の決着の前に、セッションの Query が取り除かれると、true に戻り、追跡も外れる", async () => {
    const { client, world } = await pausedConfirmation();
    client.removeQueries({ queryKey: KEY });
    expect(client.getQueryState(KEY)).toBeUndefined();
    expect(isSessionTrusted()).toBe(true);
    onlineManager.setOnline(true);
    await client.fetchQuery({ queryKey: KEY, queryFn: fetchSession });
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-3: 409 の処理を登録し直しても、前の確かめの終わりで、新しい確かめの追跡は外れない", async () => {
    const { client, world } = await fetched();
    mountClient(client);
    watch(client);
    registerConfirmation(client);
    onlineManager.setOnline(false);
    const first = confirmSessionUserAfterMismatch();
    expect(client.getQueryState(KEY)?.fetchStatus).toBe("paused");
    registerConfirmation(client);
    const hold = hold355();
    world.answer = 500;
    world.holds.push(hold.promise);
    onlineManager.setOnline(true);
    const second = confirmSessionUserAfterMismatch();
    expect(second).not.toBe(first);
    expect(await first).toBe("unknown");
    await waitFor(() => expect(world.calls).toBe(2));
    hold.release();
    expect(await second).toBe("unknown");
    expect(client.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 AC-2: beginSessionConfirmation は、見張りが未登録なら何もしない。終わりの知らせを 2 回呼んでも、2 回目は何もしない", async () => {
    const untrackedEnd = beginSessionConfirmation();
    untrackedEnd();
    expect(isSessionTrusted()).toBe(false);
    const { client, world } = await fetched();
    watch(client);
    const firstEnd = beginSessionConfirmation();
    firstEnd();
    const secondEnd = beginSessionConfirmation();
    firstEnd();
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY });
    secondEnd();
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 AC-3: 409 の後の確かめで、同じ利用者が 3 回続くと false になる", async () => {
    const { client } = await fetched();
    watch(client);
    registerConfirmation(client);
    expect(await confirmSessionUserAfterMismatch()).toBe("same");
    expect(await confirmSessionUserAfterMismatch()).toBe("same");
    expect(isSessionTrusted()).toBe(true);
    expect(await confirmSessionUserAfterMismatch()).toBe("unknown");
    expect(client.getQueryState(KEY)?.status).toBe("error");
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 AC-3: 409 の後の確かめが取り消され、Query に失敗が書かれなければ、true のまま", async () => {
    const { client, world } = await fetched();
    watch(client);
    registerConfirmation(client);
    const hold = hold355();
    world.holds.push(hold.promise);
    const pending = confirmSessionUserAfterMismatch();
    await waitFor(() => expect(world.calls).toBe(2));
    await client.cancelQueries({ queryKey: KEY });
    hold.release();
    expect(await pending).toBe("unknown");
    expect(client.getQueryState(KEY)).toMatchObject({
      status: "success",
      fetchStatus: "idle",
    });
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-2: 一時的な失敗で保っている間に、取り直しが取り消されても true のまま", async () => {
    const { client, world } = await fetched();
    watch(client);
    world.answer = "network";
    await client.refetchQueries({ queryKey: KEY });
    const error = client.getQueryState(KEY)?.error;
    const hold = hold355();
    world.holds.push(hold.promise);
    const pending = client.refetchQueries({ queryKey: KEY });
    await waitFor(() => expect(world.calls).toBe(3));
    await client.cancelQueries({ queryKey: KEY });
    hold.release();
    await pending;
    expect(client.getQueryState(KEY)).toMatchObject({
      status: "error",
      fetchStatus: "idle",
      error,
    });
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-3: セッションの Query が取り除かれると true に戻り、取り除かれた Query への遅れた書き込みでは、false にならない", async () => {
    const { client, world } = await fetched();
    watch(client);
    world.answer = 403;
    await client.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(false);
    const old = client.getQueryCache().find({ queryKey: KEY, exact: true });
    if (old === undefined)
      throw new Error("[UNIT_TEST]355セッションがありません");
    client.removeQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(true);
    old.setState({
      status: "error",
      error: new Error("[UNIT_TEST]355古い参照"),
    });
    expect(isSessionTrusted()).toBe(true);
    old.setState({
      status: "error",
      error: Object.assign(new Error("[UNIT_TEST]355拒否"), {
        status: 403,
        code: "FORBIDDEN",
      }),
    });
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-3: 手での書き込み（setQueryData）で、false から true に戻る", async () => {
    const { client, world } = await fetched();
    watch(client);
    world.answer = 403;
    await client.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(false);
    client.setQueryData(KEY, SESSION_355);
    expect(isSessionTrusted()).toBe(true);
  });

  it("#355 AC-2: 登録し直すと、前の登録は働かない。古い解除を後から呼んでも、新しい登録は外れない", async () => {
    const { client: first, world } = await fetched();
    const oldStop = watch(first);
    const second = client355();
    await second.fetchQuery({ queryKey: KEY, queryFn: fetchSession });
    watch(second);
    world.answer = 403;
    await first.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(true);
    oldStop();
    await second.refetchQueries({ queryKey: KEY });
    expect(isSessionTrusted()).toBe(false);
  });

  it("#355 AC-2: 見張りは、セッションの Query に書き込まない", async () => {
    async function events(withWatch: boolean) {
      const { client, world } = await fetched();
      const seen: string[] = [];
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (event.type === "updated") {
          const manual =
            event.action.type === "success" && event.action.manual === true;
          seen.push(`${event.action.type}:${manual}`);
        } else seen.push(event.type);
      });
      const stop = withWatch ? watch(client) : () => undefined;
      const answers: SessionAnswer355[] = [403, "network", "success"];
      for (const answer of answers) {
        world.answer = answer;
        await client.refetchQueries({ queryKey: KEY });
      }
      client.removeQueries({ queryKey: KEY });
      stop();
      unsubscribe();
      return seen;
    }
    const without = await events(false);
    const withWatch = await events(true);
    expect(without.length).toBeGreaterThan(0);
    expect(withWatch).toEqual(without);
  });
});
