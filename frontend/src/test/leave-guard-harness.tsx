import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { createMemoryRouter, Link, Outlet, RouterProvider } from "react-router";
import { LeaveGuardProvider } from "../features/leave-guard";

export const leaveDialogName = /入力した内容は失われます/;

export function renderLeaveGuard(element: ReactNode, entry = "/form") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      {
        element: (
          <LeaveGuardProvider>
            <Link to="/other">別の画面</Link>
            <Outlet />
          </LeaveGuardProvider>
        ),
        children: [
          { path: "/form", element },
          { path: "/other", element: <h1>別の画面です</h1> },
        ],
      },
    ],
    { initialEntries: [entry] },
  );
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { client, router, user };
}

export function leaveLink() {
  return screen.getByRole("link", { name: "別の画面" });
}

export function continueEditing() {
  return screen.findByRole("button", { name: "編集を続ける" });
}

export function discardAndLeave() {
  return screen.findByRole("button", { name: "破棄して離れる" });
}

export function cancelDialog(dialog: HTMLElement) {
  // jsdom では Escape の既定の動作で cancel が発生しない。
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
}

export function holdResponse() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}
