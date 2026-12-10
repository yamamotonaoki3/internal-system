import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import {
  apiErrorResponse,
  message,
  respondMessages,
  ROOM_ID,
} from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { renderInApp, SELF } from "../../../test/thread-harness";
import { CaseConversation } from "./CaseConversation";

it("#505 C-240-2（AC-3）: 案件の部屋は定期取得が失敗しても直前の本文を表示し続ける", async () => {
  const body = "[UNIT_TEST_505]案件のやり取り";
  respondMessages([message(1, { body })]);
  server.use(
    http.put(
      "/api/rooms/:roomId/read-position",
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  const { client } = renderInApp(
    <CaseConversation
      caseId="testcase_505"
      roomId={ROOM_ID}
      selfId={SELF.id}
      closed={false}
    />,
  );
  await screen.findByText(body);
  server.use(
    http.get("/api/rooms/:roomId/messages", () =>
      apiErrorResponse(500, "INTERNAL", "[UNIT_TEST_505]取得失敗"),
    ),
  );
  await act(() =>
    client.refetchQueries({ queryKey: ["messages", "room", ROOM_ID] }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "[UNIT_TEST_505]取得失敗",
  );
  expect(screen.getByText(body)).toBeTruthy();
  expect(client.getQueryData(["messages", "room", ROOM_ID])).toBeDefined();
});
