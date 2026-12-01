// #355 T5：7つの権限つきガードは、取得済みの権限で表示を続ける。
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installSessionTrust } from "./features/auth";
import {
  installDomStubs,
  renderApp,
  SHELL_USER,
  type DomStubs,
} from "./test/app-shell-harness";
import { respondAuditSearch } from "./test/audit-log-handlers";
import { respondAdminChannels } from "./test/channel-admin-handlers";
import { server } from "./test/server";

const routes = [
  { path: "/clients", heading: "取引先管理", permission: "perm.client.manage" },
  {
    path: "/departments",
    heading: "部署管理",
    permission: "perm.workspace.create",
  },
  {
    path: "/channel-approvals",
    heading: "チャンネル作成の承認",
    permission: "perm.channel.request.approve.owner",
  },
  {
    path: "/case-approvals",
    heading: "案件作成の承認",
    permission: "perm.case.request.approve",
  },
  {
    path: "/audit-logs",
    heading: "監査ログ",
    permission: "perm.audit_log.view",
  },
  {
    path: "/channel-management",
    heading: "チャンネル管理",
    permission: "perm.channel.edit",
  },
  {
    path: "/accounts/new",
    heading: "アカウント登録",
    permission: "perm.account.create",
  },
];
const clients: QueryClient[] = [];
const stops: (() => void)[] = [];
let stubs: DomStubs;

beforeEach(() => {
  stubs = installDomStubs();
  // 計画が指す各ルートの既存テストと同じ、最初の取得の応答。
  for (const path of [
    "/api/admin/clients",
    "/api/admin/departments",
    "/api/admin/departments/owner-candidates",
    "/api/channel-requests",
    "/api/case-requests",
  ]) {
    server.use(
      http.get(path, () => HttpResponse.json({ items: [], nextCursor: null })),
    );
  }
  server.use(
    http.get("/api/admin/accounts/department-options", () =>
      HttpResponse.json({
        items: [
          { id: "01JTESTDEPT355000000000001", name: "[UNIT_TEST]355部署" },
        ],
      }),
    ),
  );
  respondAuditSearch(() => ({ items: [], nextCursor: null }));
  respondAdminChannels(() => ({ items: [], nextCursor: null }));
});
afterEach(async () => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
  for (const client of clients.splice(0)) {
    await client.cancelQueries();
    client.clear();
  }
  stubs.restore();
});

describe("#355 T5 権限つきのルート", () => {
  it.each(routes)(
    "#355 AC-2: $path で、セッションの取り直しが通信の失敗で終わっても、同じ画面の要素が残る",
    async ({ path, heading, permission }) => {
      server.use(
        http.get("/api/auth/session", () =>
          HttpResponse.json({
            user: SHELL_USER,
            permissions: [permission],
            mustChangePassword: false,
            reauthenticatedAt: null,
          }),
        ),
      );
      const { client, user } = renderApp(path);
      clients.push(client);
      stops.push(installSessionTrust(client));
      const title = await screen.findByRole("heading", {
        level: 1,
        name: heading,
      });
      await waitFor(() => expect(client.isFetching()).toBe(0));
      const accountInput =
        path === "/accounts/new"
          ? screen.getByLabelText<HTMLInputElement>(/社員ID/)
          : undefined;
      if (accountInput !== undefined)
        await user.type(accountInput, "testuser_355_new");
      server.use(http.get("/api/auth/session", () => HttpResponse.error()));
      await act(async () => {
        await client.refetchQueries({ queryKey: ["auth", "session"] });
      });
      expect(client.getQueryState(["auth", "session"])?.status).toBe("error");
      await screen.findByText(
        "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。",
      );
      expect(title.isConnected).toBe(true);
      expect(screen.getByRole("heading", { level: 1, name: heading })).toBe(
        title,
      );
      expect(screen.queryByText("ページが見つかりません")).toBeNull();
      if (accountInput !== undefined) {
        expect(accountInput.isConnected).toBe(true);
        expect(screen.getByLabelText(/社員ID/)).toBe(accountInput);
        expect(accountInput.value).toBe("testuser_355_new");
        expect(document.activeElement).toBe(accountInput);
      }
    },
  );
});
