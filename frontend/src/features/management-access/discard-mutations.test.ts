// #506 AC-2（F-0・F-4・F-8）：喪失の後、書き込みの変数（名前・理由）を MutationCache に残さない
import {
  MutationObserver,
  onlineManager,
  QueryClient,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discardMutations } from "./discard-mutations";

const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
};

const KEY = ["test-506-write", "testuser_506_owner"] as const;
const OTHER_KEY = ["test-506-write", "testuser_506_other"] as const;

function start(
  client: QueryClient,
  options: {
    key?: readonly unknown[];
    meta?: Record<string, unknown>;
    until?: Promise<void>;
    variables: string;
  },
) {
  const observer = new MutationObserver<string, Error, string>(client, {
    ...(options.key ? { mutationKey: options.key } : {}),
    ...(options.meta ? { meta: options.meta } : {}),
    mutationFn: async (value: string) => {
      await options.until;
      return value;
    },
  });
  return observer.mutate(options.variables);
}

const variables = (client: QueryClient) =>
  client
    .getMutationCache()
    .getAll()
    .map((mutation) => mutation.state.variables);

describe("#506 AC-2 discardMutations", () => {
  it("#506 AC-2: mutationKey が合う終わった書き込みは、すぐ除き、ほかは残す", async () => {
    const client = new QueryClient();
    await start(client, { key: KEY, variables: "[UNIT_TEST_506]消す" });
    await start(client, { key: OTHER_KEY, variables: "[UNIT_TEST_506]残す" });
    discardMutations(client, { mutationKey: KEY, exact: true });
    expect(variables(client)).toEqual(["[UNIT_TEST_506]残す"]);
  });

  it("#506 AC-2: 送信中の書き込みは、終わってから除く", async () => {
    const client = new QueryClient();
    const held = gate();
    const sending = start(client, {
      key: KEY,
      until: held.promise,
      variables: "[UNIT_TEST_506]送信中",
    });
    discardMutations(client, { mutationKey: KEY, exact: true });
    expect(variables(client)).toEqual(["[UNIT_TEST_506]送信中"]);
    held.release();
    await sending;
    expect(variables(client)).toEqual([]);
  });

  describe("通信の復帰を待つ書き込み", () => {
    afterEach(() => onlineManager.setOnline(true));

    it("#506 AC-2: 未発行の分は復帰を待たずに変数ごと除いて送らず、ほかは残して送る", async () => {
      const client = new QueryClient();
      const sent: string[] = [];
      const queue = (key: readonly unknown[], value: string) =>
        new MutationObserver<void, Error, string>(client, {
          mutationKey: key,
          mutationFn: (input) => {
            sent.push(input);
            return Promise.resolve();
          },
        }).mutate(value);
      onlineManager.setOnline(false);
      void queue(KEY, "[UNIT_TEST_506]消す");
      const other = queue(OTHER_KEY, "[UNIT_TEST_506]残す");
      // 画面の喪失は後から分かるので、どちらも復帰の待ちに入ってから除く
      await new Promise((resolve) => setTimeout(resolve, 0));
      discardMutations(client, { mutationKey: KEY, exact: true });
      expect(variables(client)).toEqual(["[UNIT_TEST_506]残す"]);
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
      await other;
      expect(sent).toEqual(["[UNIT_TEST_506]残す"]);
    });

    it("#506 AC-2: 一度送って再試行を待つ分は、終わるまで残して後処理を通す", async () => {
      const client = new QueryClient();
      const settled: string[] = [];
      let attempts = 0;
      const sending = new MutationObserver<void, Error, string>(client, {
        mutationKey: KEY,
        retry: 1,
        retryDelay: 0,
        mutationFn: () => {
          attempts += 1;
          if (attempts > 1) return Promise.resolve();
          onlineManager.setOnline(false);
          return Promise.reject(new Error("[UNIT_TEST_506]失敗"));
        },
        onSettled: (_, __, value) => {
          settled.push(value);
        },
      }).mutate("[UNIT_TEST_506]送信済み");
      await vi.waitFor(() =>
        expect(client.getMutationCache().getAll()[0].state.isPaused).toBe(true),
      );
      discardMutations(client, { mutationKey: KEY, exact: true });
      expect(variables(client)).toEqual(["[UNIT_TEST_506]送信済み"]);
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
      await sending;
      expect(settled).toEqual(["[UNIT_TEST_506]送信済み"]);
      expect(variables(client)).toEqual([]);
    });
  });

  it("#506 AC-2: meta を見る predicate でも絞れる（meta が無い書き込みは残す）", async () => {
    const client = new QueryClient();
    const held = gate();
    const mine = start(client, {
      meta: { managementAccess: "channelManage", userId: "testuser_506_owner" },
      until: held.promise,
      variables: "[UNIT_TEST_506]S-39",
    });
    await start(client, { variables: "[UNIT_TEST_506]S-05" });
    discardMutations(client, {
      predicate: (mutation) =>
        mutation.options.meta?.managementAccess === "channelManage",
    });
    held.release();
    await mine;
    expect(variables(client)).toEqual(["[UNIT_TEST_506]S-05"]);
  });
});
