import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import { message, ROOM_ID } from "../../../test/message-handlers";
import { server } from "../../../test/server";
import { newClient, renderInApp, SELF } from "../../../test/thread-harness";
import { ChangeRequestDetailStore } from "../hooks/change-request-detail-store";
import { PendingMarks } from "./PendingMarks";
import { RoomChangeRequestsProvider } from "./RoomChangeRequestsProvider";

it("#481 7-2 AC-6: 削除済みでも印のある行だけで削除の事実を伝える", async () => {
  const marked = message(481, { deleted: true, body: null });
  const unmarked = message(482, { deleted: true, body: null });
  const client = newClient();
  const confirm = vi.spyOn(
    ChangeRequestDetailStore.prototype,
    "confirmDeleted",
  );
  server.use(
    http.get(`/api/rooms/${ROOM_ID}/change-request-marks`, () =>
      HttpResponse.json({
        items: [{ messageId: marked.id, kind: "edit" }],
        nextCursor: null,
      }),
    ),
  );
  try {
    renderInApp(
      <RoomChangeRequestsProvider
        roomId={ROOM_ID}
        selfId={SELF.id}
        parentMessageId={null}
      >
        <PendingMarks message={unmarked} />
        <PendingMarks message={marked} />
      </RoomChangeRequestsProvider>,
      { client },
    );
    await screen.findByText("編集が依頼されています");
    await waitFor(() => expect(confirm.mock.calls).toEqual([[marked.id]]));
    expect(
      screen.queryByRole("button", { name: "編集が依頼されています" }),
    ).toBeNull();
  } finally {
    confirm.mockRestore();
  }
});
