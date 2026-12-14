// #499（C-240）：操作を送った後の、一覧の失敗と対象の消失の見張り。データは架空。
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { HttpResponse } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it } from "vitest";
import {
  archivedItem,
  respondArchivedItems,
  respondChannelAdminSession,
} from "../../../test/channel-admin-handlers";
import { newClient } from "../../../test/thread-harness";
import { useArchivedChannels } from "./useArchivedChannels";

it("#499 C-240: 見張りは、対象の行の資格と、始めた後の一覧の失敗だけを伝える", async () => {
  respondChannelAdminSession();
  const target = archivedItem(1, { canRestore: true, canPurge: false });
  const other = archivedItem(2, { canRestore: true, canPurge: true });
  let fail = false;
  respondArchivedItems(() =>
    fail
      ? HttpResponse.json(
          { code: "INTERNAL_ERROR", message: "x" },
          { status: 500 },
        )
      : { items: [target, other], nextCursor: null },
  );
  const client = newClient();
  const { result } = renderHook(() => useArchivedChannels(), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.channels.data).toBeDefined());

  expect(result.current.watchLoss(target.id, "canRestore").rowLost()).toBe(
    false,
  );
  // 対象の行の資格だけを見る（ほかの行が削除できても、対象はできない）
  expect(result.current.watchLoss(target.id, "canPurge").rowLost()).toBe(true);
  expect(
    result.current.watchLoss(archivedItem(3).id, "canRestore").rowLost(),
  ).toBe(true);

  const watch = result.current.watchLoss(target.id, "canRestore");
  expect(watch.failed()).toBe(false);
  fail = true;
  await act(async () => {
    await result.current.channels.refetch();
  });
  expect(watch.failed()).toBe(true);
  // 見張りを始め直せば、前の失敗は数えない
  expect(result.current.watchLoss(target.id, "canRestore").failed()).toBe(
    false,
  );
  client.clear();
});
