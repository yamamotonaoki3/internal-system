// #506 AC-2：全部署の取得は、利用者が分かり、使う画面のときだけ行う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { useAllDepartments } from "./useAllDepartments";

describe("#506 AC-2 useAllDepartments", () => {
  it.each([
    ["使わない画面", "01JTEST506ALLDEPTUSER00001", false],
    ["利用者が分からない間", undefined, true],
  ])("#506 AC-2: %sは取得しない", (_, userId, enabled) => {
    const client = new QueryClient();
    const { result } = renderHook(() => useAllDepartments(userId, enabled), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(result.current.fetchStatus).toBe("idle");
  });
});
