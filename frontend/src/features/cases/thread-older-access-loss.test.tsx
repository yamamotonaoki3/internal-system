import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { caseId, caseRoomId, outsiderSummary } from "../../test/case-handlers";
import { apiErrorResponse, message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { deferredPersonalResponse as deferredResponse } from "../../test/personal-space-handlers";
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
    let lost = false;
    vi.mocked(requestAccessLossReload).mockClear();
    respondThreadReadOnly();
    server.use(
      http.get("/api/messages/:messageId/replies", ({ request }) => {
        const params = new URL(request.url).searchParams;
        if (params.has("cursor")) {
          lost = true;
          return apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST]閲覧不可");
        }
        if (params.has("after")) {
          refetchCount++;
          return apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST]閲覧不可");
        }
        if (lost)
          return apiErrorResponse(status, "TEST_ERROR", "[UNIT_TEST]閲覧不可");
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
      await waitFor(() =>
        expect(
          client.getQueryData(["messages", "thread", parent.id]),
        ).toBeUndefined(),
      );
      expect(screen.queryByText(hidden.body ?? "")).toBeNull();
    } finally {
      stop();
    }
  },
);

it("#436 2-8 AC-3・AC-5 FE-16: 案件の参加資格の確かめが続く間、遅れた古い返信を反映しない", async () => {
  const id = caseId(436);
  const parent = message(2, { roomId: caseRoomId(436) });
  const key = ["messages", "thread", parent.id];
  const client = newClient();
  const stop = installCaseAccessLossMonitor(client);
  const summary = deferredResponse();
  const older = deferredResponse();
  const body = "[UNIT_TEST]権限を失った案件の過去の返信436";
  const response = (isOlder: boolean) =>
    HttpResponse.json({
      items: isOlder ? [reply(parent, 10, { body })] : [reply(parent, 20)],
      nextCursor: isOlder ? null : "older",
      hasMore: false,
      parent,
      joined: true,
      roomWritable: true,
      caseId: id,
      caseRoom: true,
      replyBlockedReason: null,
    });
  let olderRequests = 0;
  let summaryRequests = 0;
  vi.mocked(requestAccessLossReload).mockClear();
  respondThreadReadOnly();
  server.use(
    http.get("/api/messages/:messageId/replies", ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.has("cursor")) {
        olderRequests++;
        return older.promise;
      }
      if (params.has("after") || summaryRequests > 0)
        return apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST]閲覧不可");
      return response(false);
    }),
    http.get(`/api/cases/${id}`, () => {
      summaryRequests++;
      return summary.promise;
    }),
  );
  const { user } = renderPane(parent.id, { client });
  try {
    await user.click(
      await screen.findByRole("button", { name: "以前の返信を表示" }),
    );
    await waitFor(() => expect(olderRequests).toBe(1));
    await act(() => client.refetchQueries({ queryKey: key, exact: true }));
    await waitFor(() => expect(summaryRequests).toBe(1));
    await act(async () => older.release(response(true)));
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(client.getQueryState(key)?.status).toBe("error");
    expect(screen.getByText("スレッドが見つかりません")).toBeDefined();
    expect(screen.queryByText(body)).toBeNull();
    expect(summaryRequests).toBe(1);
    summary.release(HttpResponse.json(outsiderSummary(436)));
    await waitFor(() =>
      expect(requestAccessLossReload).toHaveBeenCalledTimes(1),
    );
    expect(client.getQueryData(key)).toBeUndefined();
  } finally {
    older.release(response(true));
    summary.release(HttpResponse.json(outsiderSummary(436)));
    stop();
  }
});
