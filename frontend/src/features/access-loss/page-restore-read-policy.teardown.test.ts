// #391 AC-8（計画 plan391b の 4 節「登録解除は方針自身の解除を指す」「方針を先に解除し、続いて守りを解除する」、8-1 の「守りだけの解除」「再登録」、8-5 節）：
// 本物の守り（page-restore-guard）と本物の方針をつないだときの、解除の順と、待ちを残さないこと。
//   - 守りだけを解除すると、守りは idle を知らせる。方針は、待たせた GET を送り直す（確かめの成功としては扱わない：守りの確かめは始まらない）
//   - 方針を先に解除すると、待たせた GET は元の失敗で返り、続く守りの解除で送り直さない（後始末の順。test/read-policy-harness.ts と同じ）
//   - 解除の後は、覆っても、通常の GET の失敗を待たせない（前の登録を残さない）。登録し直せば、また待たせる
// 覆いは、本物の守りに架空の対象を持たせ、合成した pagehide で作る（実際の bfcache の証拠ではない）。データはすべて架空（testuser_391_・[UNIT_TEST]）。
// 前提にした口（実装の担当へ）：test/read-policy-harness.ts の冒頭
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "../../services/api-client";
import {
  afterLaterReadRoundTrip,
  coverWithRestoreGuard,
  disposeReadPolicyWorld,
  installReadPolicyLikeMain,
  trackSettled,
} from "../../test/read-policy-harness";
import { server } from "../../test/server";
import { getPageRestoreState } from "./page-restore-guard";

const PATH = "/test-391/teardown-read";

type Answer = "network" | "ok";

function respondRead(answers: Answer[]) {
  const state = { calls: 0, answered: 0 };
  const onEnd = ({ request }: { request: Request }) => {
    if (new URL(request.url).pathname === `/api${PATH}`) state.answered += 1;
  };
  server.events.on("request:end", onEnd);
  stops.push(() => server.events.removeListener("request:end", onEnd));
  server.use(
    http.get(`/api${PATH}`, () => {
      state.calls += 1;
      return (answers.shift() ?? "ok") === "network"
        ? HttpResponse.error()
        : HttpResponse.json({ value: `[UNIT_TEST]391応答${state.calls}` });
    }),
  );
  return state;
}

const stops: (() => void)[] = [];
afterEach(() => {
  disposeReadPolicyWorld();
  for (const stop of stops.splice(0)) stop();
});

async function heldRead(read: { answered: number }) {
  const before = read.answered;
  const request = trackSettled(apiClient.get(PATH));
  await vi.waitFor(() => expect(read.answered).toBe(before + 1));
  await afterLaterReadRoundTrip();
  expect(request.current()).toEqual({ state: "pending" });
  return request;
}

describe("#391 AC-8 計画 8-1 守りだけの解除・8-5 後始末の順", () => {
  it("#391 AC-8: 守りだけを解除すると（idle の知らせ）、待たせた GET を新しく1回送り、その結果を返す（守りの確かめは始まらない）", async () => {
    const read = respondRead(["network", "ok"]);
    const disposeGuard = coverWithRestoreGuard();
    installReadPolicyLikeMain();
    const request = await heldRead(read);
    disposeGuard();
    expect(getPageRestoreState()).toBe("idle");
    expect(await request.done).toMatchObject({
      state: "resolved",
      value: { data: { value: "[UNIT_TEST]391応答2" } },
    });
    expect(read.calls).toBe(2);
  });

  it("#391 AC-8: 方針を先に解除すると、待たせた GET は元の失敗で返り、続けて守りを解除しても送り直さない", async () => {
    const read = respondRead(["network", "ok"]);
    const disposeGuard = coverWithRestoreGuard();
    const disposePolicy = installReadPolicyLikeMain();
    const request = await heldRead(read);
    disposePolicy();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0, code: "NETWORK_ERROR" },
    });
    disposeGuard();
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(1);
  });

  it("#391 AC-8: 方針と守りを解除した後は、新しく覆っても（方針を登録していない）、GET の通信の失敗を待たせない。登録し直せば、また待たせる", async () => {
    const read = respondRead(["network", "network", "ok"]);
    const disposeGuard = coverWithRestoreGuard();
    const disposePolicy = installReadPolicyLikeMain();
    disposePolicy();
    disposeGuard();
    coverWithRestoreGuard();
    await expect(apiClient.get(PATH)).rejects.toMatchObject({
      status: 0,
      code: "NETWORK_ERROR",
    });
    installReadPolicyLikeMain();
    const request = await heldRead(read);
    disposeReadPolicyWorld();
    expect(await request.done).toMatchObject({
      state: "rejected",
      error: { status: 0 },
    });
    await afterLaterReadRoundTrip();
    expect(read.calls).toBe(2);
  });
});
