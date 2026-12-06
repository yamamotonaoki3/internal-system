import { HttpResponse, http } from "msw";
import { expect, it } from "vitest";
import { server } from "../../test/server";
import { fetchAdminAccounts } from "./account-api";

it("#463 AC-1・AC-2: 検索条件とカーソルを送り、省略した項目は送らない", async () => {
  const requests: Record<string, string>[] = [];
  server.use(
    http.get("/api/admin/accounts", ({ request }) => {
      requests.push(Object.fromEntries(new URL(request.url).searchParams));
      return HttpResponse.json({ items: [], nextCursor: null });
    }),
  );
  await expect(
    fetchAdminAccounts(
      { q: "検索語", department: "none", state: "inactive" },
      "second-page",
    ),
  ).resolves.toEqual({ items: [], nextCursor: null });
  await fetchAdminAccounts({ state: "all" });
  expect(requests).toEqual([
    {
      q: "検索語",
      department: "none",
      state: "inactive",
      cursor: "second-page",
    },
    { state: "all" },
  ]);
});

it("#463 AC-1: 契約から外れた応答は失敗になる", async () => {
  server.use(
    http.get("/api/admin/accounts", () =>
      HttpResponse.json({
        items: [{ email: "testuser_463_wrong@example.com" }],
        nextCursor: null,
      }),
    ),
  );
  await expect(fetchAdminAccounts({ state: "all" })).rejects.toHaveProperty(
    "name",
    "ZodError",
  );
});
