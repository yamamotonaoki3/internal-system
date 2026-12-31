// #151 再レビュー（ab13afc3）K3：S-17（useCaseAccessLoss）で本人のアーカイブの POST の結果を待つ間に確かめを始め、画面を離れて
// S-35 の同じ部屋のスレッド（取得済みの返信）を表示した後に、確かめの遅い 404 が届き、その後に本人の操作が成功した順。
// 本人の成功では読み込み直さないので、S-17 の片付けが表示中の返信を取り除く前に初期化しないと、前の本文が欄に残りうる（見張りの経路は初期化済み）。
// 実際の返信の欄（ThreadPane）と購読を使う。順は応答の門と結果の通知で決め、時間の推測に頼らない。データはすべて架空（[UNIT_TEST]）。
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { beginOwnArchive } from "../features/cases/case-own-archive";
import { useCaseAccessLoss } from "../features/cases/hooks/useCaseAccessLoss";
import { apiErrorResponse, message, reply } from "../test/message-handlers";
import { server } from "../test/server";
import {
  SELF,
  newClient,
  renderPane,
  respondSelf,
} from "../test/thread-harness";

const CASE = "01JTESTCASE5518000000000K3S";
const ROOM = "01JTESTROOM5518000000000K3S";
const OLD_BODY = "[UNIT_TEST]5518アーカイブの前の返信の本文";
const SUMMARY = ["cases", "summary", SELF.id, CASE] as const;
const TODOS = ["cases", "todos", SELF.id, CASE] as const;
const forbidden = { status: 403, code: "FORBIDDEN", message: "forbidden" };

function summary(isParticipant: boolean) {
  return {
    id: CASE,
    title: "[UNIT_TEST]5518件名",
    isParticipant,
    canManage: false,
    canEditDueDate: false,
    participantCount: 2,
    lastActivityAt: isParticipant ? "2026-12-17T00:00:00.000Z" : null,
    channelId: isParticipant ? ROOM : null,
    archived: false,
  };
}

describe("#151 再レビュー（ab13afc3）K3 S-17 の確かめの遅い 404 と本人の成功の間に、同じ部屋の返信を表示している", () => {
  it("#151 K3: 本人の成功で読み込み直さなくても、表示中の同じ部屋の返信に、アーカイブの前の本文を残さない", async () => {
    respondSelf();
    const parent = message(1, { roomId: ROOM, replyCount: 1 });
    let replyCalls = 0;
    server.use(
      http.get(`/api/messages/${parent.id}/replies`, () => {
        replyCalls += 1;
        return replyCalls === 1
          ? HttpResponse.json({
              parent,
              items: [reply(parent, 1, { body: OLD_BODY })],
              nextCursor: null,
              joined: true,
              roomWritable: true,
              replyBlockedReason: null,
              caseRoom: true,
              caseId: CASE,
            })
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5518見つかりません");
      }),
      http.put(
        "/api/messages/:messageId/thread-read-position",
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    const client = newClient();
    // S-17：参加者として表示し、本人のアーカイブの POST の結果を待つ
    let answer: (error: unknown) => void = () => undefined;
    client.setQueryDefaults([...SUMMARY], {
      queryFn: () =>
        new Promise((_resolve, reject) => {
          answer = reject;
        }),
      staleTime: Infinity,
    });
    client.setQueryData([...SUMMARY], summary(true));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const s17 = renderHook(
      () =>
        useCaseAccessLoss({
          caseId: CASE,
          userId: SELF.id,
          roomId: ROOM,
          isParticipant: true,
          onLost: () => undefined,
        }),
      { wrapper },
    );
    const operation = beginOwnArchive(client, SELF.id, CASE);
    // TODO の取り直しが 403 → 概要の確かめが始まる
    await client
      .fetchQuery({
        queryKey: [...TODOS],
        queryFn: () => Promise.reject(forbidden),
        staleTime: 0,
      })
      .catch((error: unknown) => {
        if (error !== forbidden) throw error;
      });
    await waitFor(() =>
      expect(client.isFetching({ queryKey: [...SUMMARY] })).toBe(1),
    );
    // S-17 を離れ、S-35 で同じ部屋のスレッドの返信を表示する
    s17.unmount();
    renderPane(parent.id, { client });
    await screen.findByText(OLD_BODY);
    // 確かめの遅い 404 → 本人の操作の成功（読み込み直さない）
    await act(async () => {
      answer({ status: 404, code: "NOT_FOUND", message: "not found" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      operation.succeeded();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // 取り除いた返信の欄は、取り直し（404）を待たずに前の本文を描かない
    await waitFor(() => expect(screen.queryByText(OLD_BODY)).toBeNull());
  });
});

// #151 再レビュー（9baf8eb8）K3 の補強：上の試験は、取り直しの 404 が即答のため、最後の待ちが「404 の応答で消えた」場合でも通る。
// ここでは、返信の取り直しを門で止めたまま（応答が届かない間に）、本人の成功の後の描画を見る。別の部屋の返信は、取り除かない（対照）。
describe("#151 再レビュー（9baf8eb8）K3 の補強：取り直しの応答を待たずに、前の本文を描かない", () => {
  const OTHER_ROOM = "01JTESTROOM5518000000000K3O";

  async function run(paneRoom: "same" | "other") {
    respondSelf();
    const roomOfPane = paneRoom === "same" ? ROOM : OTHER_ROOM;
    const parent = message(1, { roomId: roomOfPane, replyCount: 1 });
    let replyCalls = 0;
    let releaseRefetch: () => void = () => undefined;
    const refetchGate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    let refetchAnswered = false;
    server.use(
      http.get(`/api/messages/${parent.id}/replies`, async () => {
        replyCalls += 1;
        if (replyCalls === 1)
          return HttpResponse.json({
            parent,
            items: [reply(parent, 1, { body: OLD_BODY })],
            nextCursor: null,
            joined: true,
            roomWritable: true,
            replyBlockedReason: null,
            caseRoom: paneRoom === "same",
            caseId: paneRoom === "same" ? CASE : null,
          });
        await refetchGate;
        refetchAnswered = true;
        return apiErrorResponse(
          404,
          "NOT_FOUND",
          "[UNIT_TEST]5518見つかりません",
        );
      }),
      http.put(
        "/api/messages/:messageId/thread-read-position",
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    const client = newClient();
    let answer: (error: unknown) => void = () => undefined;
    client.setQueryDefaults([...SUMMARY], {
      queryFn: () =>
        new Promise((_resolve, reject) => {
          answer = reject;
        }),
      staleTime: Infinity,
    });
    client.setQueryData([...SUMMARY], summary(true));
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const s17 = renderHook(
      () =>
        useCaseAccessLoss({
          caseId: CASE,
          userId: SELF.id,
          roomId: ROOM,
          isParticipant: true,
          onLost: () => undefined,
        }),
      { wrapper },
    );
    const operation = beginOwnArchive(client, SELF.id, CASE);
    await client
      .fetchQuery({
        queryKey: [...TODOS],
        queryFn: () => Promise.reject(forbidden),
        staleTime: 0,
      })
      .catch((error: unknown) => {
        if (error !== forbidden) throw error;
      });
    await waitFor(() =>
      expect(client.isFetching({ queryKey: [...SUMMARY] })).toBe(1),
    );
    s17.unmount();
    const pane = renderPane(parent.id, { client });
    await screen.findByText(OLD_BODY);
    await act(async () => {
      answer({ status: 404, code: "NOT_FOUND", message: "not found" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      operation.succeeded();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return {
      shown: () => screen.queryByText(OLD_BODY) !== null,
      refetchAnswered: () => refetchAnswered,
      finish: () => {
        releaseRefetch();
        pane.unmount();
      },
    };
  }

  it("#151 K3: 同じ部屋の返信は、取り直しの応答が届く前に、前の本文を描かなくなる", async () => {
    const result = await run("same");
    await waitFor(() => expect(result.shown()).toBe(false));
    expect(result.refetchAnswered()).toBe(false);
    result.finish();
  });

  it("#151 K3 対照（別の部屋の返信）: その案件の部屋でない返信は取り除かず、前の本文を描いたまま", async () => {
    const result = await run("other");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(result.shown()).toBe(true);
    expect(result.refetchAnswered()).toBe(false);
    result.finish();
  });
});
