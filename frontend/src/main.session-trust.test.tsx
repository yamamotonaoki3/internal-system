// #355 T6：登録に使う QueryClient は、画面の Provider と同じもの。
import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "./test/server";

const captured = vi.hoisted(() => ({
  client: undefined as unknown,
  root: undefined as Root | undefined,
  busy: false,
}));

vi.mock("./App", async () => {
  const { useQueryClient } = await import("@tanstack/react-query");
  const { useLocation } = await import("react-router");
  const { useLeaveGuard } = await import("./features/leave-guard");
  return {
    App: function TestApp() {
      captured.client = useQueryClient();
      const { pathname } = useLocation();
      useLeaveGuard({
        isDirty: false,
        busy: () => captured.busy,
        onDiscard: () => undefined,
        focus: () => undefined,
      });
      return (
        <>
          <p>[UNIT_TEST]355アプリの代わり</p>
          <output>{pathname}</output>
        </>
      );
    },
  };
});
vi.mock("./features/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  installSessionTrust: vi.fn(() => () => undefined),
}));
// main 自身が作る React の root も、テストの後に解放する。
vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args);
      captured.root = root;
      return root;
    },
  };
});

beforeEach(() => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
  captured.client = undefined;
  captured.busy = false;
});
afterEach(() => {
  act(() => captured.root?.unmount());
  captured.root = undefined;
  document.getElementById("root")?.remove();
  window.history.replaceState(null, "", "/");
});

it("#464 コードレビュー 重大2: 送信中に認証が失効したら、起動時に登録した処理でログイン画面に移る", async () => {
  vi.resetModules();
  captured.busy = true;
  window.history.replaceState(null, "", "/accounts/new");
  server.use(
    http.get("/api/test-session-expiry", () =>
      HttpResponse.json(
        { code: "UNAUTHENTICATED", message: "認証が失効しました" },
        { status: 401 },
      ),
    ),
  );
  await act(async () => {
    await import("./main");
  });
  await screen.findByText("[UNIT_TEST]355アプリの代わり");
  const { apiClient } = await import("./services/api-client");
  await act(async () => {
    await expect(apiClient.get("/test-session-expiry")).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
  });
  expect(await screen.findByText("/login")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

describe("#355 T6 起動時の見張りの登録", () => {
  it("#355 AC-2: 起動のときに installSessionTrust を 1 回だけ、画面に渡す QueryClient と同じもので呼ぶ", async () => {
    vi.resetModules();
    const auth = await import("./features/auth");
    const install = vi.mocked(auth.installSessionTrust);
    install.mockClear();
    await act(async () => {
      await import("./main");
    });
    await screen.findByText("[UNIT_TEST]355アプリの代わり");
    expect(install).toHaveBeenCalledTimes(1);
    expect(captured.client).not.toBeUndefined();
    expect(install.mock.calls[0]?.[0]).toBe(captured.client);
  });
});
