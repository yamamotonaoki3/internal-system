import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { message } from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { authKeys, type SessionInfo } from "../../auth";
import { ReauthProvider } from "../../auth/ReauthProvider";
import { messageKeys } from "../../messages";
import {
  canReviewEmergencyDeletions,
  subscribeToEmergencyDeletionDecisions,
  useDecideEmergencyDeletion,
} from "./useDecideEmergencyDeletion";

const endpoint = "*/api/emergency-deletion-requests/:id/reject";
const actor: SessionInfo = {
  user: {
    id: "testuser_482_admin",
    displayName: "決裁の検証用",
    loginId: "testuser_482_admin",
  },
  permissions: ["perm.announcement.edit_delete"],
  mustChangePassword: false,
  reauthenticatedAt: null,
};
const target = {
  id: "test_482_request",
  messageId: "test_482_message",
  roomId: "test_482_room",
  parentMessageId: null,
};

function renderDecision() {
  const client = new QueryClient();
  const session = { ...actor, reauthenticatedAt: new Date().toISOString() };
  client.setQueryData(authKeys.session, session);
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ReauthProvider>{children}</ReauthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  return {
    client,
    session,
    ...renderHook(useDecideEmergencyDeletion, { wrapper: Wrapper }),
  };
}

function rejected() {
  return HttpResponse.json({
    id: target.id,
    status: "rejected",
    decidedBy: actor.user.id,
    decidedAt: "2026-12-10T00:00:00.000Z",
  });
}

describe("#482 承認・却下の送信", () => {
  it("#482 AC-2: セッションを取得できない間は決裁の資格を認めない", () => {
    expect(canReviewEmergencyDeletions(undefined)).toBe(false);
    expect(
      canReviewEmergencyDeletions({ ...actor, permissions: undefined }),
    ).toBe(false);
  });

  it.each([
    { status: 401, code: "UNAUTHENTICATED", kind: "notSent" },
    { status: 409, code: "SESSION_USER_MISMATCH", kind: "notSent" },
    { status: 422, code: "VALIDATION_ERROR", kind: "error" },
    { status: 403, code: "FORBIDDEN_ORIGIN", kind: "error" },
    { status: 403, code: "REAUTH_REQUIRED", kind: "reauth" },
  ] as const)(
    "#482 AC-2: $status $code の処理結果を区別する",
    async ({ status, code, kind }) => {
      const message = "検証用のエラー応答";
      server.use(
        http.post(endpoint, () =>
          HttpResponse.json({ code, message }, { status }),
        ),
      );
      const { result } = renderDecision();
      await act(async () => {
        const outcome = await result.current.submit("reject", target);
        if (kind === "notSent") expect(outcome).toEqual({ kind });
        else
          expect(outcome).toEqual({
            kind,
            message: kind === "reauth" ? "再認証が必要です" : message,
          });
      });
      expect(result.current.pending).toBe(false);
    },
  );

  it("#482 AC-2: 送信を始める直前に権限が消えたら、要求も確定の合図も送らない", async () => {
    const send = vi.fn(rejected);
    server.use(http.post(endpoint, send));
    const { client, session, result } = renderDecision();
    const confirmed = vi.fn();
    const stop = subscribeToEmergencyDeletionDecisions(client, confirmed);
    try {
      await act(async () => {
        const submitting = result.current.submit("reject", target);
        client.setQueryData(authKeys.session, { ...session, permissions: [] });
        expect(await submitting).toEqual({ kind: "notSent" });
      });
      expect(send).not.toHaveBeenCalled();
      expect(confirmed).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("#482 AC-2: 別のクエリの更新で送信を中断せず、利用者が替わると進行中の要求を取り消す", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const aborted = vi.fn();
    const send = vi.fn(
      async ({ request }: { request: { signal: AbortSignal } }) => {
        request.signal.addEventListener("abort", aborted, { once: true });
        await hold;
        return rejected();
      },
    );
    server.use(http.post(endpoint, send));
    const { client, session, result } = renderDecision();
    const confirmed = vi.fn();
    const stop = subscribeToEmergencyDeletionDecisions(client, confirmed);
    let submitting: ReturnType<typeof result.current.submit> | undefined;
    try {
      act(() => {
        submitting = result.current.submit("reject", target);
      });
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      act(() => {
        client.setQueryData(["test_482_other_query"], true);
        client.setQueryData(authKeys.session, session);
      });
      expect(aborted).not.toHaveBeenCalled();
      act(() => {
        client.setQueryData(authKeys.session, {
          ...session,
          user: { ...session.user, id: "testuser_482_next" },
        });
      });
      await waitFor(() => expect(aborted).toHaveBeenCalledOnce());
      await act(async () => {
        expect(await submitting).toEqual({ kind: "notSent" });
      });
      expect(confirmed).not.toHaveBeenCalled();
    } finally {
      stop();
      await act(async () => {
        release();
        await submitting;
      });
    }
  });

  it("#482 AC-2: 決裁の確定は、その QueryClient で購読が有効な画面へだけ知らせる", async () => {
    server.use(http.post(endpoint, rejected));
    const { client, result } = renderDecision();
    const active = vi.fn();
    const removed = vi.fn();
    const other = vi.fn();
    const stopActive = subscribeToEmergencyDeletionDecisions(client, active);
    const stopRemoved = subscribeToEmergencyDeletionDecisions(client, removed);
    const stopOther = subscribeToEmergencyDeletionDecisions(
      new QueryClient(),
      other,
    );
    stopRemoved();
    try {
      await act(async () => {
        expect(await result.current.submit("reject", target)).toEqual({
          kind: "success",
        });
      });
      expect(active.mock.calls).toEqual([[]]);
      expect(removed).not.toHaveBeenCalled();
      expect(other).not.toHaveBeenCalled();
    } finally {
      stopActive();
      stopOther();
    }
  });

  it("#482 AC-2: 購読がないときにも却下を正常に終え、取得済みの投稿を削除扱いにしない", async () => {
    server.use(http.post(endpoint, rejected));
    const { client, result } = renderDecision();
    const room = messageKeys.room(target.roomId);
    const post = message(1, { id: target.messageId, roomId: target.roomId });
    client.setQueryData(room, [post]);
    await act(async () => {
      expect(await result.current.submit("reject", target)).toEqual({
        kind: "success",
      });
    });
    expect(client.getQueryData(room)).toEqual([post]);
  });

  it("#482 AC-2: 離脱した決裁元には結果を返さず、同じセッションの一覧には確定を知らせる", async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const send = vi.fn(async () => {
      await hold;
      return rejected();
    });
    server.use(http.post(endpoint, send));
    const { client, result, unmount } = renderDecision();
    const confirmed = vi.fn();
    const stop = subscribeToEmergencyDeletionDecisions(client, confirmed);
    let submitting: ReturnType<typeof result.current.submit> | undefined;
    try {
      act(() => {
        submitting = result.current.submit("reject", target);
      });
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      unmount();
      release();
      expect(await submitting).toEqual({ kind: "notSent" });
      expect(confirmed.mock.calls).toEqual([[]]);
    } finally {
      release();
      stop();
      await submitting;
    }
  });
});
