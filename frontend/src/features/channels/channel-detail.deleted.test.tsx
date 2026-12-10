import { act, screen, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { Route, Routes } from "react-router";
import { expect, it } from "vitest";
import { deferred } from "../../test/channel-admin-handlers";
import { message } from "../../test/message-handlers";
import { server } from "../../test/server";
import { newClient, renderInApp, respondSelf } from "../../test/thread-harness";
import { messageKeys } from "../messages";
import { channelKeys } from "./api/query-keys";
import { ChannelAccessDeniedNotice, ChannelDetailView } from "./index";

const ROOM = "01JTESTROOM00000000000R498";
const OTHER_ROOM = "01JTESTROOM00000000000R497";
const NAME = "[UNIT_TEST]#498 閲覧中のチャンネル";
const DESCRIPTION = "[UNIT_TEST]#498 閲覧中の説明";
const PARENT = message(1, {
  roomId: ROOM,
  body: "[UNIT_TEST]#498 閲覧中の投稿",
});

it("#498 2-6 AC-7（AC-2）: 普通の閲覧拒否で名前・本文・スレッドを外し、後着の応答を捨てる", async () => {
  respondSelf();
  const threadStarted = deferred<AbortSignal>();
  const threadResponse = deferred<Response>();
  let canRead = true;
  server.use(
    http.get(`/api/channels/${ROOM}`, () =>
      HttpResponse.json({
        id: ROOM,
        roomId: ROOM,
        name: NAME,
        description: DESCRIPTION,
        visibility: "public",
        departmentId: null,
        isCaseChannel: false,
        moderation: null,
        caseId: null,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        readOnly: false,
        joined: false,
        canPost: false,
      }),
    ),
    http.get(`/api/rooms/${ROOM}/messages`, () =>
      canRead
        ? HttpResponse.json({ items: [PARENT], nextCursor: null })
        : HttpResponse.json(
            { code: "NOT_FOUND", message: "チャンネルが見つかりません" },
            { status: 404 },
          ),
    ),
    http.get(`/api/messages/${PARENT.id}/replies`, ({ request }) => {
      threadStarted.release(request.signal);
      return threadResponse.promise;
    }),
  );
  const client = newClient();
  const otherKey = messageKeys.room(OTHER_ROOM);
  const otherMessages = [message(2, { roomId: OTHER_ROOM })];
  client.setQueryData(otherKey, otherMessages);
  const { unmount } = renderInApp(
    <Routes>
      <Route
        path="/channels/:channelId"
        element={<ChannelDetailView channelId={ROOM} />}
      />
      <Route path="/channels" element={<ChannelAccessDeniedNotice />} />
    </Routes>,
    { path: `/channels/${ROOM}?thread=${PARENT.id}`, client },
  );
  try {
    expect(await screen.findByText(PARENT.body)).toBeTruthy();
    expect(screen.getByText(NAME)).toBeTruthy();
    expect(screen.getByText(DESCRIPTION)).toBeTruthy();
    const pending = await threadStarted.promise;

    canRead = false;
    await act(async () => {
      await client.refetchQueries({
        queryKey: messageKeys.room(ROOM),
        exact: true,
      });
    });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "チャンネルが見つかりません",
    );
    expect(screen.getByTestId("url").textContent).toBe("/channels");
    expect(screen.queryByText(NAME)).toBeNull();
    expect(screen.queryByText(DESCRIPTION)).toBeNull();
    expect(screen.queryByText(PARENT.body)).toBeNull();
    expect(screen.queryByRole("region", { name: "スレッド" })).toBeNull();
    expect(pending.aborted).toBe(true);

    await act(async () => {
      threadResponse.release(
        HttpResponse.json({
          parent: PARENT,
          items: [],
          nextCursor: null,
          replyBlockedReason: "not_joined",
          joined: false,
          roomWritable: false,
          caseRoom: false,
          caseId: null,
        }),
      );
    });
    await waitFor(() => {
      expect(client.getQueryState(channelKeys.detail(ROOM))).toBeUndefined();
      expect(client.getQueryState(messageKeys.room(ROOM))).toBeUndefined();
      expect(
        client.getQueryState(messageKeys.thread(PARENT.id)),
      ).toBeUndefined();
    });
    expect(screen.queryByText(PARENT.body)).toBeNull();
    expect(client.getQueryData(otherKey)).toEqual(otherMessages);
  } finally {
    threadResponse.release(new HttpResponse(null, { status: 404 }));
    unmount();
    client.clear();
  }
});
