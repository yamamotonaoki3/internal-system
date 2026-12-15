// #506 AC-2：通信の復帰を待つ未発行の書き込みは、資格の喪失の合図で取り消しとして決着させ、
// 変数（名前・理由）を持つ待ちを残さない。データは架空。
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "./features/auth";
import { useManageChannelFolders } from "./features/channel-folders/hooks/useManageChannelFolders";
import {
  useArchiveChannel,
  useRestoreChannel,
  useUpdateChannel,
} from "./features/channels/hooks/useManageChannel";
import { useDepartmentMutations } from "./features/departments/useDepartmentMutations";
import { discardMutations } from "./features/management-access";
import { server } from "./test/server";

vi.mock("./features/auth/hooks/useReauth", () => ({
  useReauth: () => ({
    withReauth: <T,>(_title: string, send: () => Promise<T>) => send(),
  }),
}));

const ME = "01JTEST506OFFLINEUSER00001";
const meta = { managementAccess: "channelManage", userId: ME };
const NAME = "[UNIT_TEST_506]名前";

/** 合図を受け取り、書き込みを1つ始める関数を返す */
type Operation = (signal: AbortSignal) => () => Promise<unknown>;

const operations: [string, Operation][] = [
  [
    "S-32 のフォルダの改名",
    (signal) => {
      const folders = useManageChannelFolders("01JTEST506OFFLINEDEPT00001", {
        userId: ME,
        onDenied: () => Promise.resolve(),
        stops: () => [signal],
      });
      return () =>
        folders.rename.mutateAsync({
          folderId: "01JTEST506OFFLINEFOLDER001",
          name: NAME,
          version: 1,
        });
    },
  ],
  [
    "S-39 の名前の編集",
    (signal) => {
      const update = useUpdateChannel("c1", meta, signal);
      return () => update.mutateAsync({ name: NAME, version: 1 });
    },
  ],
  [
    "S-39 のアーカイブ",
    (signal) => {
      const archive = useArchiveChannel("c1", undefined, meta);
      return () =>
        archive.mutateAsync({
          version: 1,
          reason: NAME,
          reauthSignal: signal,
        });
    },
  ],
  [
    "S-39 の復元",
    (signal) => {
      const restore = useRestoreChannel(
        "c1",
        {
          reauthSignal: () => signal,
          onSend: () => undefined,
          onAccepted: () => undefined,
        },
        meta,
      );
      return () => restore.mutateAsync(1);
    },
  ],
  [
    "S-24 の部署の改名",
    (signal) => {
      const { rename } = useDepartmentMutations();
      return () =>
        rename.mutateAsync({ id: "d1", name: NAME, version: 1, signal });
    },
  ],
  [
    "S-08 の部署の作成",
    (signal) => {
      const { create } = useDepartmentMutations();
      return () =>
        create.mutateAsync({ name: NAME, description: NAME, signal });
    },
  ],
  [
    "S-24 のオーナー変更",
    (signal) => {
      const { changeOwner } = useDepartmentMutations();
      return () =>
        changeOwner.mutateAsync({
          department: { id: "d1", version: 1 },
          assignment: { ownerUserId: ME },
          signal,
        });
    },
  ],
  [
    "S-24 の無効化",
    (signal) => {
      const { deactivate } = useDepartmentMutations();
      return () => deactivate.mutateAsync({ id: "d1", version: 1, signal });
    },
  ],
  [
    "S-24 の付け替え",
    (signal) => {
      const { reassign } = useDepartmentMutations();
      return () =>
        reassign.mutateAsync({
          id: "d1",
          input: {
            toDepartmentId: "d2",
            version: 1,
            expectedCaseCount: 0,
            expectedRequestCount: 0,
            targetToken: "0".repeat(64),
            overrides: [],
          },
          confirmed: () => true,
          signal,
        });
    },
  ],
];

const sleep = () => new Promise((resolve) => setTimeout(resolve, 100));
const outcomeOf = (operation: Promise<unknown>) =>
  operation.then(
    () => "成功",
    // 再認証を通る書き込みは、送っていない失敗（NotSentError）の原因が取り消しになる
    (error: Error) => ((error.cause as Error | undefined) ?? error).name,
  );

function setup() {
  const client = new QueryClient();
  client.setQueryData(authKeys.session, { user: { id: ME } });
  const sent: string[] = [];
  server.use(
    http.all("/api/*", ({ request }) => {
      sent.push(`${request.method} ${new URL(request.url).pathname}`);
      return HttpResponse.json(
        { code: "NOT_FOUND", message: "[UNIT_TEST_506]なし" },
        { status: 404 },
      );
    }),
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, sent, wrapper };
}

describe("#506 AC-2 通信の復帰を待つ書き込みの取り消し", () => {
  afterEach(() => onlineManager.setOnline(true));

  it.each(operations)(
    "#506 AC-2: %sは、復帰を待たずに取り消しで決着して送らず、ほかは復帰後に送る",
    async (_, useOperation) => {
      const { client, sent, wrapper } = setup();
      const lost = new AbortController();
      const kept = new AbortController();
      const { result } = renderHook(
        () => ({
          lost: useOperation(lost.signal),
          kept: useOperation(kept.signal),
        }),
        { wrapper },
      );
      onlineManager.setOnline(false);
      let outcome!: Promise<string>;
      let other!: Promise<string>;
      await act(async () => {
        outcome = outcomeOf(result.current.lost());
        other = outcomeOf(result.current.kept());
        await sleep();
      });
      const cache = client.getMutationCache();
      const [target, control] = cache.getAll();
      await act(async () => {
        // 守りと同じ順（合図を止めてから、書き込みを捨てる）
        lost.abort();
        discardMutations(client, {
          predicate: (mutation) => mutation === target,
        });
        await expect(
          Promise.race([outcome, sleep().then(() => "決着せず")]),
        ).resolves.toBe("AbortError");
      });
      expect(cache.getAll()).toEqual([control]);
      expect(sent).toEqual([]);
      await act(async () => {
        onlineManager.setOnline(true);
        await other;
      });
      expect(sent).toHaveLength(1);
    },
  );

  it("#506 AC-2: S-32 の喪失の合図が1つでも止まった後の操作は、オンラインでも送らない", async () => {
    const { sent, wrapper } = setup();
    const lost = new AbortController();
    lost.abort();
    const { result } = renderHook(
      () =>
        useManageChannelFolders("01JTEST506OFFLINEDEPT00001", {
          userId: ME,
          onDenied: () => Promise.resolve(),
          stops: () => [new AbortController().signal, lost.signal],
        }),
      { wrapper },
    );
    await act(async () => {
      await expect(
        outcomeOf(result.current.create.mutateAsync({ name: NAME })),
      ).resolves.toBe("AbortError");
    });
    expect(sent).toEqual([]);
  });

  it.each([
    ["権限の拒否", 403, "FORBIDDEN", 1],
    ["版の衝突", 409, "CONFLICT", 0],
  ])(
    "#506 AC-3: S-32 の書き込みが%sのときの、資格と範囲の確かめの回数",
    async (_, status, code, checks) => {
      const { wrapper } = setup();
      server.use(
        http.post("/api/departments/:departmentId/channel-folders", () =>
          HttpResponse.json(
            { code, message: "[UNIT_TEST_506]拒否" },
            { status },
          ),
        ),
      );
      const onDenied = vi.fn(() => Promise.resolve());
      const { result } = renderHook(
        () =>
          useManageChannelFolders("01JTEST506OFFLINEDEPT00001", {
            userId: ME,
            onDenied,
            stops: () => [],
          }),
        { wrapper },
      );
      await act(async () => {
        await outcomeOf(result.current.create.mutateAsync({ name: NAME }));
      });
      expect(onDenied).toHaveBeenCalledTimes(checks);
    },
  );

  it("#506 AC-2: S-05 からの保存は、今までどおり通信の復帰を待って送る", async () => {
    const { client, sent, wrapper } = setup();
    const { result } = renderHook(() => useUpdateChannel("c1"), { wrapper });
    onlineManager.setOnline(false);
    await act(async () => {
      result.current.mutate({ name: NAME, version: 1 });
      await sleep();
    });
    expect(client.getMutationCache().getAll()[0].state.isPaused).toBe(true);
    await act(async () => {
      onlineManager.setOnline(true);
      await client.resumePausedMutations();
      await sleep();
    });
    expect(sent).toEqual(["PATCH /api/channels/c1"]);
  });
});
