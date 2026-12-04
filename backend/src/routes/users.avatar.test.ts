import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildPng } from "../../test/attachment-files";
import { bucket, rawRequest, requestEnv } from "../../test/attachment-fixtures";
import {
  cleanupProfileTestData,
  insertProfileUser,
  newProfileContext,
  sessionTokenFor,
} from "../../test/profile-fixtures";
import { insertDepartment } from "../../test/role-fixtures";
import { handleError } from "../lib/error-handler";
import { userRoutes } from "./users";

const KEY = "avatars/01JTESTAVATAR0000000000001";
const MISSING_ID = "01JTESTAVATAR0000000000002";
let target: string;
let reader: string;
let token: string;

function download(id = target, headers?: Record<string, string>) {
  return rawRequest("GET", `/api/users/${id}/avatar?v=other-version`, {
    token,
    headers,
  });
}

function assignKey() {
  return env.DB.prepare("UPDATE users SET avatar_key = ? WHERE id = ?")
    .bind(KEY, target)
    .run();
}

beforeEach(async () => {
  const context = newProfileContext();
  const dept = await insertDepartment("アバター配信試験");
  reader = await insertProfileUser(context, "testuser_avatar_reader", dept);
  target = await insertProfileUser(context, "testuser_avatar_target", dept);
  token = await sessionTokenFor(reader);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bucket().delete(KEY);
  await cleanupProfileTestData();
});

it("#141 AC-4・AC-5: ログインした別の社員に全体を安全なヘッダーで返す", async () => {
  const png = await buildPng();
  await bucket().put(KEY, png, { httpMetadata: { contentType: "image/png" } });
  await assignKey();
  const response = await download(target, { Range: "bytes=0-1" });
  expect(response.status).toBe(200);
  for (const [name, value] of Object.entries({
    "Content-Type": "image/png",
    "Content-Length": String(png.length),
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "private, no-store",
  })) {
    expect(response.headers.get(name)).toBe(value);
  }
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
});

it("#141 AC-5: 無効化・未設定・存在しない利用者は同じ404になる", async () => {
  const empty = await download();
  expect(empty.status).toBe(404);
  const expected: unknown = await empty.json();
  await assignKey();
  await bucket().put(KEY, await buildPng(), {
    httpMetadata: { contentType: "image/png" },
  });
  await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
    .bind(target)
    .run();
  for (const id of [target, MISSING_ID]) {
    const response = await download(id);
    expect(response.status).toBe(404);
    const body = await response.json<{ code: string; message: string }>();
    expect(body).toMatchObject({
      code: "NOT_FOUND",
      message: "アバター画像が見つかりません",
    });
    expect(expected).toMatchObject({ code: body.code, message: body.message });
  }
  expect(await bucket().head(KEY)).not.toBeNull();
});

it("#141 AC-4・AC-5: 配信ルート自体が形式の検証と専用の応答ヘッダーを持つ", async () => {
  const router = new Hono<{ Bindings: Env }>()
    .use("*", async (c, next) => {
      c.set("principal", {
        sessionId: "unit-avatar-session-141",
        userId: reader,
        displayName: "アバター配信試験",
        loginId: "testuser_avatar_reader",
        mustChangePassword: false,
        reauthenticatedAt: null,
      });
      await next();
    })
    .onError(handleError)
    .route("/api/users", userRoutes());
  const bindings = requestEnv();
  await bucket().put(KEY, await buildPng(), {
    httpMetadata: { contentType: "image/png" },
  });
  await assignKey();
  const response = await router.request(
    `/api/users/${target}/avatar`,
    undefined,
    bindings,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe(
    "same-origin",
  );
  expect(
    (await router.request("/api/users/invalid-id/avatar", undefined, bindings))
      .status,
  ).toBe(422);
});

it("#141 AC-5: 未認証・利用者の不一致・不正なIDを拒否する", async () => {
  expect((await rawRequest("GET", `/api/users/${target}/avatar`)).status).toBe(
    401,
  );
  const mismatch = await download(target, { "X-Expected-User-Id": target });
  expect(mismatch.status).toBe(409);
  expect(await mismatch.json()).toMatchObject({
    code: "SESSION_USER_MISMATCH",
  });
  expect((await download("invalid-id")).status).toBe(422);
});

it("#141 AC-5: 参照先の実体が無ければキーを伏せて記録し、404を返す", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await assignKey();
  const response = await download();
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({
    message: "アバター画像が見つかりません",
  });
  expect(error).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(error.mock.calls)).not.toContain(KEY);
});

it("#141 AC-4: 保存先のメタデータが不正なら画像を配信しない", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await assignKey();
  await bucket().put(KEY, "test", {
    httpMetadata: { contentType: "text/plain" },
  });
  expect((await download()).status).toBe(500);
  expect(error).toHaveBeenCalled();
});
