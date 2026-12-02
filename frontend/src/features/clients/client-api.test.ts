import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "../../test/server";
import {
  createClient,
  fetchAdminClients,
  fetchClientCandidates,
  changeClientCode,
  renameClient,
} from "./client-api";

describe("#192 AC-6（5-7 AC-4）: 申請候補API", () => {
  it("#192 AC-6（5-7 AC-4）: 有効候補の安定ID・コード・名前と次カーソルを返す", async () => {
    const result = {
      items: [
        { id: "client_abc", code: "ABC", name: "testclient_alpha" },
        { id: "client_int", code: "INT", name: "社内" },
      ],
      nextCursor: "cursor_next",
    };
    server.use(
      http.get("/api/clients/candidates", () => HttpResponse.json(result)),
    );
    await expect(fetchClientCandidates()).resolves.toEqual(result);
  });

  it("#192 AC-6（5-7 AC-4）: 次ページのcursorを候補APIへ渡す", async () => {
    let cursor: string | null = null;
    server.use(
      http.get("/api/clients/candidates", ({ request }) => {
        cursor = new URL(request.url).searchParams.get("cursor");
        return HttpResponse.json({ items: [], nextCursor: null });
      }),
    );
    await fetchClientCandidates({ cursor: "cursor_next" });
    expect(cursor).toBe("cursor_next");
  });

  it("#192 AC-6・AC-7（5-7 AC-4）: 候補取得失敗を空の候補として扱わない", async () => {
    server.use(
      http.get("/api/clients/candidates", () =>
        HttpResponse.json(
          { code: "FORBIDDEN", message: "参照できません" },
          { status: 403 },
        ),
      ),
    );
    await expect(fetchClientCandidates()).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    });
  });
});

describe("#410 コード変更と一覧専用の応答", () => {
  const client = {
    id: "testclient_410",
    code: "QWB",
    name: "[UNIT_TEST_410]対象",
    active: true,
    version: 2,
  };
  it("#410 AC-4: F-7 changeClientCodeは専用PATCHにコードと版を渡し、基本DTOを返す", async () => {
    const calls: unknown[] = [];
    server.use(
      http.patch(
        "/api/admin/clients/testclient_410/code",
        async ({ request }) => {
          calls.push(await request.json());
          return HttpResponse.json(client);
        },
      ),
    );
    await expect(
      changeClientCode(client.id, { code: "QWB", version: 1 }),
    ).resolves.toEqual(client);
    expect(calls).toEqual([{ code: "QWB", version: 1 }]);
  });

  it("#410 AC-4: F-7 コード変更の応答の型が不正なら成功として扱わない", async () => {
    server.use(
      http.patch("/api/admin/clients/testclient_410/code", () =>
        HttpResponse.json({ ...client, version: "2" }),
      ),
    );
    await expect(
      changeClientCode(client.id, { code: "QWB", version: 1 }),
    ).rejects.toThrow();
  });

  it.each([undefined, "unknown", false])(
    "#410 AC-4: F-7 管理一覧でcodeLockが欠落または列挙外 %s なら失敗する",
    async (codeLock) => {
      server.use(
        http.get("/api/admin/clients", () =>
          HttpResponse.json({
            items: [
              { ...client, ...(codeLock === undefined ? {} : { codeLock }) },
            ],
            nextCursor: null,
          }),
        ),
      );
      await expect(fetchAdminClients()).rejects.toThrow();
    },
  );

  it.each([null, "reserved", "in_use", "number_issued"])(
    "#410 AC-4: F-7 管理一覧のcodeLock %s を検証して保持する",
    async (codeLock) => {
      const response = { items: [{ ...client, codeLock }], nextCursor: null };
      server.use(
        http.get("/api/admin/clients", () => HttpResponse.json(response)),
      );
      await expect(fetchAdminClients()).resolves.toEqual(response);
    },
  );

  it("#410 AC-4: F-7 登録・改名の基本DTOはcodeLock無しで検証できる", async () => {
    server.use(
      http.post("/api/admin/clients", () =>
        HttpResponse.json(client, { status: 201 }),
      ),
      http.patch("/api/admin/clients/testclient_410", () =>
        HttpResponse.json(client),
      ),
    );
    await expect(
      createClient({ code: "QWB", name: "[UNIT_TEST_410]対象" }),
    ).resolves.toEqual(client);
    await expect(
      renameClient(client.id, { name: "[UNIT_TEST_410]対象", version: 1 }),
    ).resolves.toEqual(client);
  });
});

describe("#192 AC-6・AC-7（5-7 AC-11）: 管理APIの応答契約", () => {
  it("#192 AC-6（5-7 AC-11）: 正常な空一覧は次cursorなしで返す", async () => {
    server.use(
      http.get("/api/admin/clients", () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
    );
    await expect(fetchAdminClients()).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("#192 AC-6・AC-7（5-7 AC-11）: HTTP200でも管理一覧のactive型が違えば成功データにしない", async () => {
    server.use(
      http.get("/api/admin/clients", () =>
        HttpResponse.json({
          items: [
            {
              id: "client_abc",
              code: "ABC",
              name: "testclient_alpha",
              active: "true",
              version: 1,
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    await expect(fetchAdminClients()).rejects.toThrow();
  });

  it("#192 AC-2・AC-7（5-7 AC-2）: HTTP201でも登録結果に管理versionがなければ成功データにしない", async () => {
    server.use(
      http.post("/api/admin/clients", () =>
        HttpResponse.json(
          {
            id: "client_abc",
            code: "ABC",
            name: "testclient_alpha",
            active: true,
          },
          { status: 201 },
        ),
      ),
    );
    await expect(
      createClient({ code: "ABC", name: "testclient_alpha" }),
    ).rejects.toThrow();
  });
});
