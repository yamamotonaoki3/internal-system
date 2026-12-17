// #151（レビュー5回目 重大2・表K3）：S-07（スレッドの返信の欄。S-35 の ?thread= から開く）を表示中に、その案件のアーカイブが確定したとき。
// 確定の後片付け（forgetArchivedCase。本人のアーカイブの成功 useArchiveCase と、見張り・S-17 の archived の答えが呼ぶ）の後に、
// (a) 初回の取得の途中だった返信が、確定の前の本文で遅れて届いても描かない／(b) 表示済みの返信の本文を、取り直しの応答を待たずに消す／
// (c) 別の部屋のスレッドの本文は残し、取り直しもしない。実際の画面部品（ThreadPane）で確かめる。データは架空（[UNIT_TEST]）。
import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { forgetArchivedCase } from "../features/cases/hooks/useCaseWrites";
import { apiErrorResponse, message, reply } from "../test/message-handlers";
import { server } from "../test/server";
import { SELF, renderPane, respondSelf } from "../test/thread-harness";

const CASE = "01JTESTCASE5515000000000K3S";
const ROOM = "01JTESTROOM5515000000000K3S";
const OTHER_ROOM = "01JTESTROOM5515000000000K3T";
const OLD_BODY = "[UNIT_TEST]5515確定の前の返信の本文";
const OTHER_BODY = "[UNIT_TEST]5515別の部屋の返信の本文";

function repliesOf(roomId: string, body: string) {
  const parent = message(1, { roomId, replyCount: 1 });
  return {
    parent,
    response: {
      parent,
      items: [reply(parent, 1, { body })],
      nextCursor: null,
      joined: true,
      roomWritable: true,
      replyBlockedReason: null,
      caseRoom: roomId === ROOM,
      caseId: roomId === ROOM ? CASE : null,
    },
  };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** 返信の取得：answers の順に返す（最後のものを繰り返す）。呼ばれた回数を数える */
function respondReplies(
  parentId: string,
  answers: (() => Promise<Response> | Response)[],
) {
  const state = { calls: 0 };
  server.use(
    http.get(`/api/messages/${parentId}/replies`, () => {
      const answer = answers[Math.min(state.calls, answers.length - 1)];
      state.calls += 1;
      if (answer === undefined) throw new Error("[UNIT_TEST]準備の誤り");
      return answer();
    }),
    http.put(
      "/api/messages/:messageId/thread-read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  return state;
}

const archivedReplies = () =>
  apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]5515見つかりません");

describe("#151 レビュー5回目 重大2 K3 S-07 を表示中に案件のアーカイブが確定した", () => {
  it("#151 重大2 K3 (a): 初回の取得の途中に確定し、その後に確定の前の本文が届いても、返信の欄に描かない", async () => {
    respondSelf();
    const { parent, response } = repliesOf(ROOM, OLD_BODY);
    const first = deferred();
    const replies = respondReplies(parent.id, [
      async () => {
        await first.promise;
        return HttpResponse.json(response);
      },
      archivedReplies,
    ]);
    const { client } = renderPane(parent.id);
    await waitFor(() => expect(replies.calls).toBe(1));
    await act(async () => {
      await forgetArchivedCase(client, SELF.id, CASE, ROOM);
    });
    first.release();
    await waitFor(() => expect(replies.calls).toBeGreaterThan(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByText(OLD_BODY)).toBeNull();
  });

  it("#151 重大2 K3 (b): 表示済みの返信は、確定の時点で欄から消え、取り直しの応答を待つ間も前の本文を描かない", async () => {
    respondSelf();
    const { parent, response } = repliesOf(ROOM, OLD_BODY);
    const refetch = deferred();
    respondReplies(parent.id, [
      () => HttpResponse.json(response),
      async () => {
        await refetch.promise;
        return archivedReplies();
      },
    ]);
    const { client } = renderPane(parent.id);
    await screen.findByText(OLD_BODY);
    await act(async () => {
      await forgetArchivedCase(client, SELF.id, CASE, ROOM);
    });
    // 取り直しの応答（404）はまだ届いていない
    await waitFor(() => expect(screen.queryByText(OLD_BODY)).toBeNull());
    refetch.release();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByText(OLD_BODY)).toBeNull();
  });

  it("#151 重大2 K3 (c): 別の部屋のスレッドを表示中なら、本文は残り、取り直しもしない", async () => {
    respondSelf();
    const { parent, response } = repliesOf(OTHER_ROOM, OTHER_BODY);
    const replies = respondReplies(parent.id, [
      () => HttpResponse.json(response),
    ]);
    const { client } = renderPane(parent.id);
    await screen.findByText(OTHER_BODY);
    const calls = replies.calls;
    await act(async () => {
      await forgetArchivedCase(client, SELF.id, CASE, ROOM);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText(OTHER_BODY)).toBeTruthy();
    expect(replies.calls).toBe(calls);
  });
});
