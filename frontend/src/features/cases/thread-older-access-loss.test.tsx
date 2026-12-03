import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { caseId, caseRoomId, outsiderSummary } from "../../test/case-handlers";
import { apiErrorResponse, message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { newClient, renderPane } from "../../test/thread-harness";
import { requestAccessLossReload } from "../access-loss";
import { installCaseAccessLossMonitor } from "./case-access-loss-monitor";

vi.mock("../access-loss/reload-after-access-loss", async (original) => ({
  ...(await original<
    typeof import("../access-loss/reload-after-access-loss")
  >()),
  requestAccessLossReload: vi.fn(() => Promise.resolve()),
}));

it.each([403, 404])(
  "#436 2-8 AC-3・AC-5 FE-22: 古い側の %s が案件の参加資格の確かめへ届く",
  async (status) => {
    const id = caseId(436);
    const parent = message(1, { roomId: caseRoomId(436) });
    const latest = reply(parent, 20);
    const hidden = reply(parent, 10);
    const client = newClient();
    const stop = installCaseAccessLossMonitor(client);
    let verificationCount = 0;
    let refetchCount = 0;
    vi.mocked(requestAccessLossReload).mockClear();
    respondThreadReadOnly();
    server.use(
      http.get("/api/messages/:messageId/replies", ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.has("cursor"))
          return apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST]閲覧不可");
        if (params.has("after")) {
          refetchCount++;
          return apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST]閲覧不可");
        }
        return HttpResponse.json({
          items: [latest],
          nextCursor: "older",
          hasMore: false,
          parent,
          joined: true,
          roomWritable: true,
          caseId: id,
          caseRoom: true,
          replyBlockedReason: null,
        });
      }),
      http.get(`/api/cases/${id}`, () => {
        verificationCount++;
        return HttpResponse.json(outsiderSummary(436));
      }),
    );
    const { user } = renderPane(parent.id, {
      client,
      path: `/threads?thread=${parent.id}`,
    });
    try {
      await user.click(
        await screen.findByRole("button", { name: "以前の返信を表示" }),
      );
      await waitFor(() =>
        expect(requestAccessLossReload).toHaveBeenCalledTimes(1),
      );
      expect(verificationCount).toBe(1);
      expect(refetchCount).toBe(1);
      expect(
        client.getQueryData(["messages", "thread", parent.id]),
      ).toBeUndefined();
      expect(screen.queryByText(hidden.body ?? "")).toBeNull();
    } finally {
      stop();
    }
  },
);
