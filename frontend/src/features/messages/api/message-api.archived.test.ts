// #500 AC-1：一覧の応答の archived（アーカイブ中のチャンネルだけに付く、任意の印）を受け取る。
// true 以外の値は契約違反として失敗にする（返信の応答と同じ扱い）。API は MSW、データは架空。
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import {
  ROOM_ID,
  message,
  respondMessages,
} from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { fetchLatestMessages, fetchMessagesAfter } from "./message-api";

describe("#500 AC-1: 一覧の応答の archived", () => {
  it("#500 AC-1: アーカイブ中の最新の一覧と新着は archived が真で、使用中は付かない", async () => {
    const state = respondMessages([message(1), message(2)]);
    await expect(fetchLatestMessages(ROOM_ID)).resolves.toMatchObject({
      archived: false,
    });
    await expect(
      fetchMessagesAfter(ROOM_ID, message(1).id),
    ).resolves.not.toHaveProperty("archived");
    state.archived = true;
    const latest = await fetchLatestMessages(ROOM_ID);
    expect(latest.archived).toBe(true);
    expect(latest.messages.map((m) => m.id)).toEqual([
      message(1).id,
      message(2).id,
    ]);
    await expect(
      fetchMessagesAfter(ROOM_ID, message(1).id),
    ).resolves.toMatchObject({ archived: true });
  });

  it.each([false, "true", null])(
    "#500 AC-1: archived が %s の応答は契約違反として失敗にする",
    async (archived) => {
      server.use(
        http.get("/api/rooms/:roomId/messages", () =>
          HttpResponse.json({
            items: [],
            nextCursor: null,
            hasMore: false,
            archived,
          }),
        ),
      );
      await expect(fetchLatestMessages(ROOM_ID)).rejects.toBeDefined();
      await expect(fetchMessagesAfter(ROOM_ID, "0")).rejects.toBeDefined();
    },
  );
});
