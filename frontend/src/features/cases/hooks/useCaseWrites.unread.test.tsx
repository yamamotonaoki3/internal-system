import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it } from "vitest";
import { respondUnreadRooms, roomSummary } from "../../../test/unread-handlers";
import { UnreadRoomList, unreadKeys } from "../../unread";
import { forgetCaseContent } from "./useCaseWrites";

it("#240 AC-1-d: S-14 にしか部屋の情報がない案件も隠し、新しい取得では再表示する", async () => {
  const client = new QueryClient();
  const caseId = roomSummary(4).roomId;
  const old = {
    ...roomSummary(1, { name: "資格を失ったテストの案件" }),
    kind: "case",
    caseId,
  } as const;
  const kept = roomSummary(2);
  const otherCase = {
    ...roomSummary(5, { name: "参加を続けるテストの案件" }),
    kind: "case",
    caseId: roomSummary(6).roomId,
  } as const;
  const world = respondUnreadRooms([old, kept, otherCase]);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <UnreadRoomList />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText(old.name);
  const previous = client.getQueryData(unreadKeys.rooms);
  expect(previous).toBeDefined();

  await act(async () => {
    await forgetCaseContent(client, "testuser_240_case", caseId);
  });
  expect(screen.queryByText(old.name)).toBeNull();
  expect(screen.getByText(kept.name)).toBeTruthy();
  expect(screen.getByText(otherCase.name)).toBeTruthy();
  await act(async () => {
    client.setQueryData(unreadKeys.rooms, previous);
  });
  expect(screen.queryByText(old.name)).toBeNull();
  expect(screen.getByText(otherCase.name)).toBeTruthy();

  const regained = {
    ...old,
    roomId: roomSummary(3).roomId,
    name: "再参加したテストの案件",
  };
  world.items = [regained, kept, otherCase];
  await act(async () => {
    await client.refetchQueries({ queryKey: unreadKeys.rooms });
  });
  expect(await screen.findByText(regained.name)).toBeTruthy();
});
