// #506 AC-2（F-0・F-4・F-8）：喪失の後、書き込みの変数（名前・理由）を MutationCache に残さない
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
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
