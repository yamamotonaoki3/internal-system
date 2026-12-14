// #499（C-240）：完了の文に出す名前は、今その対象を読めたときのものだけ。データは架空。
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { expect, it } from "vitest";
import { SHELL_USER } from "../../../test/app-shell-harness";
import {
  adminChannel,
  adminChannelId,
  deferred,
  respondAdminChannel,
  respondChannelAdminSession,
} from "../../../test/channel-admin-handlers";
import { newClient } from "../../../test/thread-harness";
import { channelKeys } from "../api/query-keys";
import { useConfirmedChannelName } from "./useConfirmedChannelName";

it("#499 C-240: 利用者と対象ごとに確かめ、別の対象を確かめている間は前の名前を返さない", async () => {
  respondChannelAdminSession();
  const second = deferred();
  const calls = respondAdminChannel(async (id) => {
    if (id === adminChannelId(2)) await second.promise;
    return adminChannel(id === adminChannelId(1) ? 1 : 2);
  });
  const client = newClient();
  const { result, rerender, unmount } = renderHook(
    ({ id }: { id: string | undefined }) => useConfirmedChannelName(id),
    {
      initialProps: { id: undefined as string | undefined },
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  expect(result.current).toBeUndefined();
  expect(calls).toEqual([]);

  rerender({ id: adminChannelId(1) });
  await waitFor(() => expect(result.current).toBe(adminChannel(1).name));
  expect(
    client.getQueryState(
      channelKeys.confirmation(SHELL_USER.id, adminChannelId(1)),
    )?.status,
  ).toBe("success");

  rerender({ id: adminChannelId(2) });
  expect(result.current).toBeUndefined();
  second.release();
  await waitFor(() => expect(result.current).toBe(adminChannel(2).name));
  unmount();
  client.clear();
});
