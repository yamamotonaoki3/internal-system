// #499：物理削除の受け付けの後の、一覧のキャッシュの片付け。データは架空。
import { QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { PropsWithChildren } from "react";
import { expect, it, vi } from "vitest";
import { SHELL_USER } from "../../../test/app-shell-harness";
import { archivedItem, deferred } from "../../../test/channel-admin-handlers";
import { server } from "../../../test/server";
import { newClient } from "../../../test/thread-harness";
import { channelFolderKeys } from "../../channel-folders/keys";
import type { ArchivedChannelPage } from "../api/channel-api";
import { channelKeys } from "../api/query-keys";
import { usePurgeChannel } from "./useManageChannel";

vi.mock("../../auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../auth")>()),
  useReauth: () => ({
    withReauth: <T,>(_title: string, send: () => Promise<T>) => send(),
  }),
}));

const TARGET = archivedItem(1);
const KEPT = archivedItem(2);
const listKey = channelKeys.archived(SHELL_USER.id);
const pages = (): InfiniteData<ArchivedChannelPage> => ({
  pages: [
    { items: [TARGET, KEPT], nextCursor: "next" },
    { items: [archivedItem(3)], nextCursor: null },
  ],
  pageParams: [undefined, "next"],
});
const ids = (data: unknown) =>
  (data as InfiniteData<ArchivedChannelPage>).pages.flatMap((page) =>
    page.items.map(({ id }) => id),
  );

function setup() {
  server.use(
    http.post(`/api/admin/channels/${TARGET.id}/purge`, () =>
      HttpResponse.json({ id: TARGET.id, state: "deleting" }, { status: 202 }),
    ),
  );
  const client = newClient();
  client.setQueryData(listKey, pages());
  const hook = renderHook(() => usePurgeChannel(TARGET.id), {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const purge = (control?: Parameters<typeof hook.result.current>[2]) =>
    act(() =>
      hook.result.current(
        { version: 4, reason: "[E2E_TEST] 理由" },
        new AbortController().signal,
        control,
      ),
    );
  return { client, purge };
}

it("#499: 受け付けの後は、対象の行だけを利用者の一覧から外し、関係する表示を取り直す", async () => {
  const { client, purge } = setup();
  const otherKey = channelKeys.archived("testuser_499b_other");
  client.setQueryData(otherKey, pages());
  client.setQueryData(channelKeys.detail(TARGET.id), {});
  client.setQueryData(channelKeys.detail(KEPT.id), {});
  client.setQueryData(channelFolderKeys.all, []);
  client.setQueryData(["test-499b-unrelated"], []);
  // 進行中の取得：対象の一覧のものだけを取り消し、ほかの取得は止めない
  const stale = deferred<InfiniteData<ArchivedChannelPage>>();
  const listFetch = client.fetchQuery({
    queryKey: listKey,
    queryFn: () => stale.promise,
  });
  const elsewhere = deferred<string>();
  const childFetch = client.fetchQuery({
    queryKey: [...listKey, "testuser_499b_child"],
    queryFn: () => elsewhere.promise,
  });
  const order: string[] = [];

  await purge({
    onSend: () => order.push("send"),
    onAccepted: () => order.push("accepted"),
  });
  stale.release(pages());
  elsewhere.release("done");

  await listFetch;
  expect(await childFetch).toBe("done");
  expect(order).toEqual(["send", "accepted"]);
  expect(ids(client.getQueryData(listKey))).toEqual([
    KEPT.id,
    archivedItem(3).id,
  ]);
  expect(ids(client.getQueryData(otherKey))).toContain(TARGET.id);
  expect(
    client.getQueryState(channelKeys.detail(TARGET.id))?.isInvalidated,
  ).toBe(false);
  expect(client.getQueryState(channelKeys.detail(KEPT.id))?.isInvalidated).toBe(
    true,
  );
  expect(client.getQueryState(channelFolderKeys.all)?.isInvalidated).toBe(true);
  expect(client.getQueryState(["test-499b-unrelated"])?.isInvalidated).toBe(
    false,
  );
  client.clear();
});

it("#499 C-240: 一覧が失敗している間は、受け付けの後も書き換えず、失敗のままにする", async () => {
  const { client, purge } = setup();
  await client
    .fetchQuery({
      queryKey: listKey,
      queryFn: () => Promise.reject(new Error("[E2E_TEST] 取得の失敗")),
      staleTime: 0,
    })
    .catch(() => undefined);

  await purge();

  expect(client.getQueryState(listKey)?.status).toBe("error");
  expect(ids(client.getQueryData(listKey))).toContain(TARGET.id);
  client.clear();
});
