import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { message, reply } from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { newClient, SELF } from "../../../test/thread-harness";
import { authKeys, type SessionInfo } from "../../auth";
import { ReauthContext } from "../../auth/ReauthProvider";
import { messageKeys } from "../api/query-keys";
import type { ThreadRepliesData } from "./useThreadReplies";
import { useDirectDeleteMessage } from "./useDirectDeleteMessage";

const parent = message(480);
const child = reply(parent, 1);
const thread: ThreadRepliesData = {
  parent,
  replies: [child],
  replyBlockedReason: null,
  joined: true,
  roomWritable: true,
  caseRoom: false,
  caseId: null,
};

function pending() {
  let resolve!: () => void;
  const wait = new Promise<void>((done) => {
    resolve = done;
  });
  return { wait, resolve };
}

it("#480: 対象の行に反映できなければ完了を出さず現在の状態を確かめる", async () => {
  const client = newClient();
  client.setQueryData(messageKeys.room(parent.roomId), [message(479)]);
  server.use(
    http.delete(
      "/api/messages/:messageId",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  function wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <ReauthContext
          value={{ withReauth: (_title, operation) => operation() }}
        >
          {children}
        </ReauthContext>
      </QueryClientProvider>
    );
  }
  const { result } = renderHook(() => useDirectDeleteMessage(), { wrapper });
  await expect(
    result.current(
      {
        messageId: parent.id,
        parentMessageId: null,
        roomId: parent.roomId,
      },
      "[UNIT_TEST_480]理由",
    ),
  ).resolves.toMatchObject({ kind: "check" });
});

it.each(["reauth", "parent", "reply", "cache"] as const)(
  "#480 7-2 AC-3: 利用者が %s の待ちの間に替わっても続きの送信やキャッシュ反映をしない",
  async (when) => {
    const client = newClient();
    const roomKey = messageKeys.room(parent.roomId);
    const threadKey = messageKeys.thread(parent.id);
    const afterReauth = pending();
    const deleteStarted = pending();
    const deleteResponse = pending();
    const cacheStarted = pending();
    const cacheResponse = pending();
    if (when === "cache")
      vi.spyOn(client, "cancelQueries").mockImplementation(async () => {
        cacheStarted.resolve();
        await cacheResponse.wait;
      });
    let sent = 0;
    client.setQueryData(roomKey, [parent]);
    client.setQueryData(threadKey, thread);
    server.use(
      http.delete("/api/messages/:messageId", async () => {
        sent += 1;
        deleteStarted.resolve();
        await deleteResponse.wait;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    async function withReauth<T>(
      ...[, operation]: [string, () => Promise<T>]
    ): Promise<T> {
      await afterReauth.wait;
      return operation();
    }
    function wrapper({ children }: { children: ReactNode }) {
      return (
        <QueryClientProvider client={client}>
          <ReauthContext value={{ withReauth }}>{children}</ReauthContext>
        </QueryClientProvider>
      );
    }
    const { result } = renderHook(() => useDirectDeleteMessage(), { wrapper });
    const target = when === "reply" ? child : parent;
    const deletion = result.current(
      {
        messageId: target.id,
        roomId: target.roomId,
        parentMessageId: target.parentMessageId,
      },
      "[UNIT_TEST_480]理由",
    );
    if (when !== "reauth") {
      afterReauth.resolve();
      await deleteStarted.wait;
    }
    if (when === "cache") {
      deleteResponse.resolve();
      await cacheStarted.wait;
    }
    await act(async () => {
      client.setQueryData<SessionInfo>(authKeys.session, {
        user: { ...SELF, id: "testuser_480_other" },
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
      afterReauth.resolve();
      deleteResponse.resolve();
      cacheResponse.resolve();
      await expect(deletion).resolves.toEqual({ kind: "notSent" });
    });
    expect(sent).toBe(when === "reauth" ? 0 : 1);
    expect(client.getQueryData(roomKey)).toEqual([parent]);
    expect(client.getQueryData(threadKey)).toEqual(thread);
  },
);
