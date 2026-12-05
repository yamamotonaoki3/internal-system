import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server";
import { roomSummary } from "../../test/unread-handlers";
import { fetchUnreadRoomSummaries } from "./api/unread-api";

const PATH = "/api/me/unread/rooms";

describe("#240 AC-1-c T-29 未読の部屋のページ送りと検証", () => {
  it("#240 AC-1-c: 空のページでも続きのカーソルを送り、全ページから時刻順・同時刻は部屋 ID 順に返す", async () => {
    const requests: (string | null)[] = [];
    const a = roomSummary(1);
    const b = roomSummary(2);
    const c = roomSummary(3, { latestMessageAt: b.latestMessageAt });
    server.use(
      http.get(PATH, ({ request }) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("limit")).toBe("100");
        const cursor = url.searchParams.get("cursor");
        requests.push(cursor);
        if (cursor === null)
          return HttpResponse.json({ items: [], nextCursor: "next" });
        if (cursor === "next")
          return HttpResponse.json({ items: [a, c], nextCursor: "last" });
        return HttpResponse.json({ items: [b], nextCursor: null });
      }),
    );

    expect(await fetchUnreadRoomSummaries()).toEqual([b, c, a]);
    expect(requests).toEqual([null, "next", "last"]);
  });

  it.each([20, 21])(
    "#240 AC-1-c: 全 %s ページの境界で一部だけを成功にしない",
    async (total) => {
      let requested = 0;
      server.use(
        http.get(PATH, () => {
          requested += 1;
          return HttpResponse.json({
            items: [roomSummary(requested)],
            nextCursor: requested < total ? String(requested) : null,
          });
        }),
      );
      if (total === 20)
        expect(await fetchUnreadRoomSummaries()).toHaveLength(20);
      else await expect(fetchUnreadRoomSummaries()).rejects.toThrow();
      expect(requested).toBe(20);
    },
  );

  it("#240 AC-1-c: 途中で取得に失敗したら、前のページを返さず失敗する", async () => {
    server.use(
      http.get(PATH, ({ request }) =>
        new URL(request.url).searchParams.has("cursor")
          ? HttpResponse.json(
              { message: "テスト用の取得失敗" },
              { status: 500 },
            )
          : HttpResponse.json({ items: [roomSummary(1)], nextCursor: "next" }),
      ),
    );
    await expect(fetchUnreadRoomSummaries()).rejects.toMatchObject({
      status: 500,
    });
  });

  it.each([
    { kind: "unknown" },
    { kind: "case", caseId: null },
    { kind: "direct", caseId: "unexpected" },
    { name: null },
    { count: 0 },
    { latestMessageAt: "bad" },
    { roomId: "91JTEST240RM00000000000001" },
    { latestMessageId: "01JTEST240MS0000000000000I" },
    { kind: "case", caseId: "bad" },
  ])("#240 AC-1-c: 応答の形が不正なら失敗する（%j）", async (invalid) => {
    server.use(
      http.get(PATH, () =>
        HttpResponse.json({
          items: [{ ...roomSummary(1), ...invalid }],
          nextCursor: null,
        }),
      ),
    );
    await expect(fetchUnreadRoomSummaries()).rejects.toThrow();
  });
});
