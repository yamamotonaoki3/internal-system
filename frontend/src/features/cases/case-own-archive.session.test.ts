// #151：本人のアーカイブの記録は、送った時のセッションのものだけが有効。
// 別の利用者のセッションに替わった時点で、その記録は待ちごと捨てる（同じ利用者に戻っても、前の成功で新しい喪失を止めない）。
// 待っている間にセッションが替わった・参加し直したときの決着は「破棄」で、本人の成功とは分けて渡す（成功なら喪失を取り下げるため）。
// データは架空（[UNIT_TEST]）。
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { authKeys } from "../auth";
import {
  afterOwnArchive,
  beginOwnArchive,
  resetOwnArchiveForNewParticipation,
} from "./case-own-archive";

const USER_A = "01JTESTMEMBER5510000000A01";
const USER_B = "01JTESTMEMBER5510000000B01";
const CASE = "01JTESTCASE147A00000000551";

const sessionOf = (id: string) => ({
  user: { id, displayName: "testuser_551", loginId: "testuser_551" },
  permissions: [],
  mustChangePassword: false,
  reauthenticatedAt: null,
});

/** セッションの Query を作り直さずに、中身の利用者だけを替える */
const switchTo = (client: QueryClient, id: string) =>
  client.setQueryData(authKeys.session, sessionOf(id));

function newClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity } },
  });
  switchTo(client, USER_A);
  return client;
}

describe("#151 本人のアーカイブの記録とセッションの切り替え", () => {
  it("#151: 別の利用者に替わった間に照らした前の成功の記録は、同じ利用者に戻っても新しい喪失を止めない", () => {
    const client = newClient();
    beginOwnArchive(client, USER_A, CASE).succeeded();
    switchTo(client, USER_B);
    const duringOther = vi.fn();
    afterOwnArchive(client, USER_A, CASE, duringOther);
    expect(duringOther).toHaveBeenCalledTimes(1);

    switchTo(client, USER_A);
    const afterReturn = vi.fn();
    afterOwnArchive(client, USER_A, CASE, afterReturn);
    expect(afterReturn).toHaveBeenCalledTimes(1);
  });

  it("#151: 待っている間に別の利用者に替わってから失敗しても、処理を行わず、成功ではなく破棄として決着する", () => {
    const client = newClient();
    const operation = beginOwnArchive(client, USER_A, CASE);
    const run = vi.fn();
    const settled = vi.fn();
    afterOwnArchive(client, USER_A, CASE, run, null, settled);
    switchTo(client, USER_B);
    operation.failed();
    expect(run).not.toHaveBeenCalled();
    expect(settled.mock.calls).toEqual([[{ kind: "dropped" }]]);
  });

  it("#151: 待っている間に参加し直したら、処理を行わず、成功ではなく破棄として決着する", () => {
    const client = newClient();
    beginOwnArchive(client, USER_A, CASE);
    const run = vi.fn();
    const settled = vi.fn();
    afterOwnArchive(client, USER_A, CASE, run, null, settled);
    resetOwnArchiveForNewParticipation(client, USER_A, CASE);
    expect(run).not.toHaveBeenCalled();
    expect(settled.mock.calls).toEqual([[{ kind: "dropped" }]]);
  });
});
