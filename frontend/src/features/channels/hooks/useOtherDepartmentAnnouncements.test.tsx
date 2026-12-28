// #483 AC-1: 「他部署」の欄の取得。本人と所属を確かめる前・利用者の切り替え・資格の喪失で、行を漏らさないことを確かめる。
// データは架空のもの（[UNIT_TEST]、testuser_）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { channelItem } from "../../../test/channel-handlers";
import { server } from "../../../test/server";
import { useOtherDepartmentAnnouncements } from "./useOtherDepartmentAnnouncements";

const OWN = "test_department_own";
const row = (n: string, departmentId: string) => ({
  ...channelItem(n, { name: `[UNIT_TEST]お知らせ${n}`, departmentId }),
  departmentIsActive: true,
});

function respond(answer: () => Response) {
  const calls: URL[] = [];
  server.use(
    http.get("/api/channels", ({ request }) => {
      calls.push(new URL(request.url));
      return answer();
    }),
  );
  return calls;
}

const found = (...items: ReturnType<typeof row>[]) =>
  HttpResponse.json({ items, nextCursor: null });

function render(userId: string | undefined) {
  const client = new QueryClient();
  return renderHook(
    (props: { userId: string | undefined }) =>
      useOtherDepartmentAnnouncements(props.userId, OWN),
    {
      initialProps: { userId },
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

it("#483 AC-1: 本人を確かめる前は、取得せず、行も欄も出さない", async () => {
  const calls = respond(() => found(row("001", "test_department_b")));
  const { result } = render(undefined);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(calls).toHaveLength(0);
  expect(result.current.rows).toEqual([]);
  expect(result.current.visible).toBe(false);
});

it("#483 AC-1: 応答に本人の所属部署の行があっても、行に含めない", async () => {
  respond(() => found(row("001", OWN), row("002", "test_department_b")));
  const { result } = render("testuser_a");
  await waitFor(() => expect(result.current.list.isSuccess).toBe(true));
  expect(result.current.rows.map((item) => item.departmentId)).toEqual([
    "test_department_b",
  ]);
});

it("#483 AC-1: 利用者が替わると取り直し、前の利用者の行を使わない", async () => {
  const calls = respond(() => found(row("001", "test_department_b")));
  const { result, rerender } = render("testuser_a");
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  rerender({ userId: "testuser_b" });
  expect(result.current.rows).toEqual([]);
  await waitFor(() => expect(calls).toHaveLength(2));
});

it("#483 AC-1: 取り直しが 401 になったら、読み込み済みの行を返さない", async () => {
  let signedOut = false;
  respond(() =>
    signedOut
      ? HttpResponse.json(
          {
            code: "UNAUTHENTICATED",
            message: "[UNIT_TEST]ログインしてください",
          },
          { status: 401 },
        )
      : found(row("001", "test_department_b")),
  );
  const { result } = render("testuser_a");
  await waitFor(() => expect(result.current.rows).toHaveLength(1));
  signedOut = true;
  await act(() => result.current.list.refetch());
  await waitFor(() => expect(result.current.list.isError).toBe(true));
  expect(result.current.rows).toEqual([]);
  expect(result.current.visible).toBe(false);
});
