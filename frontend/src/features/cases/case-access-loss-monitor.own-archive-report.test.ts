// #551（151-b の仕上げ。レビュー1回目 軽微4）：本人のアーカイブが成功した後の確定の出口（見張りの releaseAfterOwnArchive）は、
// 案件の片付け（forgetArchivedCase）と概要の片付け（forgetCaseSummary）を切り離して行う。どちらかの Promise が拒否されたら、
// その例外を標準の報告（reportError）へ1回だけ渡し、確定の結果（confirmed）は変えない（コミット 961762aa）。
// 2つの片付けは、本物のまま呼び出しを数え、1件だけ拒否に差し替える。データは架空（[UNIT_TEST]）。
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEST_USER } from "../../test/auth-handlers";
import { caseId as caseIdOf, caseRoomId } from "../../test/case-handlers";
import { captureLoginGeneration } from "../auth";
import {
  currentLossPeriod,
  currentUserGeneration,
  settleVerifiedCaseAccess,
} from "./case-access-loss-monitor";
import { beginOwnArchive } from "./case-own-archive";
import { forgetArchivedCase, forgetCaseSummary } from "./hooks/useCaseWrites";

vi.mock("./hooks/useCaseWrites", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./hooks/useCaseWrites")>();
  return {
    ...actual,
    forgetArchivedCase: vi.fn(actual.forgetArchivedCase),
    forgetCaseSummary: vi.fn(actual.forgetCaseSummary),
  };
});

const N = 5518;
const USER = TEST_USER.id;
const CASE = caseIdOf(N);
const ROOM = caseRoomId(N);

let client: QueryClient;
let reported: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  reported = vi.spyOn(globalThis, "reportError").mockImplementation(() => {});
  vi.mocked(forgetArchivedCase).mockClear();
  vi.mocked(forgetCaseSummary).mockClear();
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["auth", "session"], {
    user: { id: USER, displayName: "testuser_5518", loginId: "testuser_5518" },
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: null,
  });
});

afterEach(() => {
  reported.mockRestore();
  client.clear();
});

/** 本人のアーカイブが成功した後に、確認画面の確かめの 404 を確定の入口へ渡す */
function settleAfterOwnSuccess() {
  beginOwnArchive(client, USER, CASE).succeeded();
  return settleVerifiedCaseAccess(
    client,
    {
      userId: USER,
      caseId: CASE,
      roomId: ROOM,
      generation: currentUserGeneration(client),
      period: currentLossPeriod(client, USER, CASE),
      login: captureLoginGeneration(),
      since: Date.now(),
    },
    "notFound",
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("#551 軽微4 本人のアーカイブの成功の出口で、切り離した片付けの失敗を報告する", () => {
  it("#551 軽微4: 案件の片付け（forgetArchivedCase）が拒否されたら、その例外を reportError へ1回だけ渡し、結果は confirmed のまま", async () => {
    const failure = new Error("[UNIT_TEST]5518案件の片付けの失敗");
    vi.mocked(forgetArchivedCase).mockImplementationOnce(() =>
      Promise.reject(failure),
    );

    await expect(Promise.resolve(settleAfterOwnSuccess())).resolves.toBe(
      "confirmed",
    );
    await settle();

    expect(forgetArchivedCase).toHaveBeenCalledWith(client, USER, CASE, ROOM);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(failure);
  });

  it("#551 軽微4: 概要の片付け（forgetCaseSummary）が拒否されたら、その例外を reportError へ1回だけ渡し、結果は confirmed のまま", async () => {
    const failure = new Error("[UNIT_TEST]5518概要の片付けの失敗");
    vi.mocked(forgetCaseSummary).mockImplementationOnce(() =>
      Promise.reject(failure),
    );

    await expect(Promise.resolve(settleAfterOwnSuccess())).resolves.toBe(
      "confirmed",
    );
    await settle();

    expect(forgetCaseSummary).toHaveBeenCalledWith(client, USER, CASE);
    expect(reported).toHaveBeenCalledTimes(1);
    expect(reported).toHaveBeenCalledWith(failure);
  });

  it("#551 軽微4 対照: どちらの片付けも成功すれば、reportError には何も渡さない", async () => {
    await expect(Promise.resolve(settleAfterOwnSuccess())).resolves.toBe(
      "confirmed",
    );
    await settle();

    expect(forgetArchivedCase).toHaveBeenCalledTimes(1);
    expect(forgetCaseSummary).toHaveBeenCalledTimes(1);
    expect(reported).not.toHaveBeenCalled();
  });
});
