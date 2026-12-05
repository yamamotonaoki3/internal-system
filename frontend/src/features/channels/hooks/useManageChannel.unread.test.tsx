import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PropsWithChildren } from "react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { server } from "../../../test/server";
import {
  deferUnreadResponse,
  respondUnreadRooms,
  roomSummary,
} from "../../../test/unread-handlers";
import { channelFolderKeys } from "../../channel-folders/keys";
import { UnreadRoomList, unreadKeys } from "../../unread";
import { channelKeys } from "../api/query-keys";
import { useArchiveChannel, useRestoreChannel } from "./useManageChannel";

vi.mock("../../auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth")>()),
  useReauth: () => ({
    withReauth: <T,>(_title: string, send: () => Promise<T>) => send(),
  }),
}));

it("#240 AC-1-d: アーカイブした部屋は取得が済む前にも描かず、復元後の取得では表示する", async () => {
  const room = roomSummary(1, { name: "アーカイブするテストの部屋" });
  const kept = roomSummary(2);
  const client = new QueryClient();
  const world = respondUnreadRooms([room, kept]);
  const held = deferUnreadResponse();
  const at = "2026-12-05T00:00:00.000Z";
  server.use(
    http.post(`/api/channels/${room.roomId}/delete`, () => {
      world.items = [kept];
      return HttpResponse.json({ id: room.roomId, version: 2, deletedAt: at });
    }),
    http.post(`/api/channels/${room.roomId}/restore`, () => {
      world.items = [room, kept];
      return HttpResponse.json({ id: room.roomId, version: 3, restoredAt: at });
    }),
  );
  function wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={client}>
        <MemoryRouter>{children}</MemoryRouter>
      </QueryClientProvider>
    );
  }
  const initial = render(<UnreadRoomList />, { wrapper });
  await screen.findByText(room.name);
  initial.unmount();

  const archivedDetail = channelKeys.detail(room.roomId);
  const keptDetail = channelKeys.detail(kept.roomId);
  const unrelated = ["test-240-unrelated"];
  client.setQueryData(archivedDetail, { name: room.name });
  client.setQueryData(keptDetail, { name: kept.name });
  client.setQueryData(channelFolderKeys.all, []);
  client.setQueryData(unrelated, []);
  const mutations = renderHook(
    () => ({
      archive: useArchiveChannel(room.roomId),
      restore: useRestoreChannel(room.roomId),
    }),
    { wrapper },
  );
  await act(async () => {
    await mutations.result.current.archive.mutateAsync({ version: 1 });
  });
  expect(client.getQueryState(archivedDetail)?.isInvalidated).toBe(false);
  expect(client.getQueryState(keptDetail)?.isInvalidated).toBe(true);
  expect(client.getQueryState(channelFolderKeys.all)?.isInvalidated).toBe(true);
  expect(client.getQueryState(unrelated)?.isInvalidated).toBe(false);
  world.holdList = held.promise;
  render(<UnreadRoomList />, { wrapper });
  try {
    await waitFor(() => expect(world.listRequests).toHaveLength(2));
    expect(screen.queryByText(room.name)).toBeNull();
    expect(screen.getByText(kept.name)).toBeTruthy();
  } finally {
    world.holdList = null;
    held.resolve();
  }
  await waitFor(() =>
    expect(client.getQueryState(unreadKeys.rooms)?.fetchStatus).toBe("idle"),
  );
  await act(async () => {
    await mutations.result.current.restore.mutateAsync(2);
  });
  expect(await screen.findByText(room.name)).toBeTruthy();
});
