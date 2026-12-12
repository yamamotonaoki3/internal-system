import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { messageKeys } from "../features/messages";
import { message, reply } from "../test/message-handlers";
import { server } from "../test/server";
import {
  respondMyThreads,
  respondThreadReadOnly,
} from "../test/thread-handlers";
import { renderInApp, respondSelf } from "../test/thread-harness";
import { ThreadsPage } from "./ThreadsPage";

it("#499 レビュー4: S-35 のURLから開いたアーカイブの返信は表示しても既読にしない", async () => {
  const parent = message(1);
  const body = "[E2E_TEST] #499 アーカイブ済みの返信";
  respondSelf();
  respondMyThreads([]);
  const read = respondThreadReadOnly();
  server.use(
    http.get(`/api/messages/${parent.id}/replies`, () =>
      HttpResponse.json({
        parent,
        items: [reply(parent, 1, { body })],
        nextCursor: null,
        joined: true,
        roomWritable: false,
        archived: true,
        replyBlockedReason: "read_only",
        caseRoom: false,
        caseId: null,
      }),
    ),
  );
  renderInApp(<ThreadsPage />, { path: `/threads?thread=${parent.id}` });
  await screen.findByText(body);
  await act(async () => {});
  expect(read).toEqual([]);
});

it("#499 レビュー4: S-35 の選択中にアーカイブが確定したら新しい返信を既読にしない", async () => {
  const parent = message(1);
  const firstBody = "[E2E_TEST] #499 使用中の返信";
  const secondBody = "[E2E_TEST] #499 アーカイブ中の返信";
  const first = reply(parent, 1, { body: firstBody });
  const second = reply(parent, 2, { body: secondBody });
  let archived = false;
  respondSelf();
  respondMyThreads([]);
  const read = respondThreadReadOnly();
  server.use(
    http.get(`/api/messages/${parent.id}/replies`, ({ request }) => {
      const common = {
        parent,
        joined: true,
        roomWritable: !archived,
        caseRoom: false,
        caseId: null,
        replyBlockedReason: archived ? "read_only" : null,
        ...(archived ? { archived: true } : {}),
      };
      return HttpResponse.json(
        new URL(request.url).searchParams.has("after")
          ? { ...common, items: archived ? [second] : [], hasMore: false }
          : { ...common, items: [first], nextCursor: null },
      );
    }),
  );
  const { client } = renderInApp(<ThreadsPage />, {
    path: `/threads?thread=${parent.id}`,
  });
  await screen.findByText(firstBody);
  await waitFor(() =>
    expect(read).toEqual([
      { parentMessageId: parent.id, lastReadMessageId: first.id },
    ]),
  );
  archived = true;
  await act(async () => {
    await client.refetchQueries({
      queryKey: messageKeys.thread(parent.id),
      exact: true,
    });
  });
  await screen.findByText(secondBody);
  await act(async () => {});
  expect(read).toEqual([
    { parentMessageId: parent.id, lastReadMessageId: first.id },
  ]);
});
