// C-215・auth-session.md：遅れたセッションの通知と同期IDが揃うまで、前の利用者の中身を出さない。
import {
  QueryClientProvider,
  QueryObserver,
  type QueryClient,
} from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  newSessionClient355,
  SESSION_355,
} from "../../../test/session-refetch-harness";
import type { SessionInfo } from "../api/auth-api";
import { useSession } from "../hooks/useSession";
import { useSignedInUserId } from "../hooks/useSignedInUserId";
import { RequireAuth } from "./RequireAuth";

// 2つのフックの通知のずれを、通信の順序に依存せず境界で再現する。
vi.mock("../hooks/useSession", () => ({ useSession: vi.fn() }));
vi.mock("../hooks/useSignedInUserId", () => ({ useSignedInUserId: vi.fn() }));

const KEY = ["auth", "session"] as const;
const clients: QueryClient[] = [];

function sessionView(client: QueryClient, data?: SessionInfo) {
  if (data !== undefined) client.setQueryData(KEY, data);
  // フックが返す形は本物の QueryObserver から得る。取得は始めない。
  const observer = new QueryObserver<SessionInfo>(client, {
    queryKey: KEY,
    enabled: false,
  });
  const view = observer.getCurrentResult();
  observer.destroy();
  return view;
}

function guarded(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RequireAuth>
          <p>保護された中身</p>
        </RequireAuth>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function expectChecking() {
  expect(screen.getByRole("status").textContent).toBe("確認中です");
  expect(screen.queryByText("保護された中身")).toBeNull();
  expect(
    screen.queryByRole("heading", { name: "パスワードの変更が必要です" }),
  ).toBeNull();
  expect(screen.queryByLabelText("現在のパスワード")).toBeNull();
}

beforeEach(() => {
  vi.mocked(useSession).mockReset();
  vi.mocked(useSignedInUserId).mockReset();
});

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

describe("#355 変異 T11 認証の枠の通知の整合性", () => {
  it("#355 変異 T11 AC-4: データも失敗もなく同期IDだけがある間は、例外を投げず確認中を出し、データが揃うと中身を出す", () => {
    const client = newSessionClient355();
    clients.push(client);
    vi.mocked(useSession).mockReturnValue(sessionView(client));
    vi.mocked(useSignedInUserId).mockReturnValue(SESSION_355.user.id);

    const { rerender } = render(guarded(client));
    expectChecking();

    vi.mocked(useSession).mockReturnValue(sessionView(client, SESSION_355));
    rerender(guarded(client));
    expect(screen.getByText("保護された中身")).toBeTruthy();
    expect(screen.queryByText("確認中です")).toBeNull();
  });

  it.each([false, true])(
    "#355 変異 T11 AC-3: 利用者Aのセッションと同期IDのBが違う間は、初回変更=%sでも確認中だけを出し、一致した後に表示する",
    (mustChangePassword) => {
      const client = newSessionClient355();
      clients.push(client);
      vi.mocked(useSession).mockReturnValue(
        sessionView(client, { ...SESSION_355, mustChangePassword }),
      );
      vi.mocked(useSignedInUserId).mockReturnValue(
        "01JTESTUSER355000000000002",
      );

      const { rerender } = render(guarded(client));
      expectChecking();

      vi.mocked(useSignedInUserId).mockReturnValue(SESSION_355.user.id);
      rerender(guarded(client));
      expect(screen.queryByText("確認中です")).toBeNull();
      if (mustChangePassword) {
        expect(
          screen.getByRole("heading", { name: "パスワードの変更が必要です" }),
        ).toBeTruthy();
        expect(screen.getByLabelText("現在のパスワード")).toBeTruthy();
        expect(screen.queryByText("保護された中身")).toBeNull();
      } else {
        expect(screen.getByText("保護された中身")).toBeTruthy();
        expect(screen.queryByLabelText("現在のパスワード")).toBeNull();
      }
    },
  );
});
