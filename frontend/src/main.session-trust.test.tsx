// #355 T6：登録に使う QueryClient は、画面の Provider と同じもの。
import { act, screen } from "@testing-library/react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({
  client: undefined as unknown,
  root: undefined as Root | undefined,
}));

vi.mock("./App", async () => {
  const { useQueryClient } = await import("@tanstack/react-query");
  return {
    App: () => {
      captured.client = useQueryClient();
      return <p>[UNIT_TEST]355アプリの代わり</p>;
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
});
afterEach(() => {
  act(() => captured.root?.unmount());
  captured.root = undefined;
  document.getElementById("root")?.remove();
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
