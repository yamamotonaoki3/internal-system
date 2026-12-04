import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ascii,
  buildJpeg,
  buildPng,
  buildPngWithText,
  buildWebp,
  concat,
  FAKE_EXIF_TIFF,
  GIF_BYTES,
  includesBytes,
  JPEG_APP13,
  JPEG_APP1_XMP,
  JPEG_SCAN,
  PDF_BYTES,
  PNG_SIGNATURE,
  SVG_BYTES,
} from "../../test/attachment-files";
import {
  bucket,
  rawRequest,
  trackedBody,
} from "../../test/attachment-fixtures";
import { insertSession } from "../../test/auth-fixtures";
import {
  cleanupProfileTestData,
  detailKeys,
  insertProfileUser,
  newProfileContext,
  profileRequest,
  type ProfileContext,
} from "../../test/profile-fixtures";
import { insertDepartment } from "../../test/role-fixtures";

const PATH = "/api/me/avatar";
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const GPS = "[UNIT_TEST]GPS-35.0000N";
const JPEG_FRAME = new Uint8Array([
  0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0,
]);
let context: ProfileContext;
let selfId: string;
let otherId: string;
let selfSession: Awaited<ReturnType<typeof insertSession>>;
let otherToken: string;

async function keys() {
  return (await bucket().list({ prefix: "avatars/" })).objects.map(
    ({ key }) => key,
  );
}

async function keyOf(id: string) {
  return env.DB.prepare("SELECT avatar_key FROM users WHERE id = ?")
    .bind(id)
    .first<string | null>("avatar_key");
}

function upload(bytes: Uint8Array, token = selfSession.token) {
  return rawRequest("PUT", PATH, {
    token,
    headers: {
      "Content-Length": String(bytes.length),
      "Content-Type": "image/png",
    },
    body: new Uint8Array(bytes),
  });
}

function remove(token = selfSession.token) {
  return rawRequest("DELETE", PATH, { token });
}

async function markReauthenticated(
  sessionId: string,
  at = new Date().toISOString(),
) {
  await env.DB.prepare(
    "UPDATE sessions SET reauthenticated_at = ? WHERE id = ?",
  )
    .bind(at, sessionId)
    .run();
}

async function expectEmpty() {
  expect(await keyOf(selfId)).toBeNull();
  expect(await keys()).toEqual([]);
}

beforeEach(async () => {
  context = newProfileContext();
  const dept = await insertDepartment("アバター画像試験");
  selfId = await insertProfileUser(context, "testuser_avatar_self", dept);
  otherId = await insertProfileUser(context, "testuser_avatar_other", dept);
  const createdAt = new Date().toISOString();
  selfSession = await insertSession(selfId, { createdAt });
  const other = await insertSession(otherId, { createdAt });
  await markReauthenticated(other.id);
  otherToken = other.token;
});

afterEach(async () => {
  await bucket().delete(await keys());
  await cleanupProfileTestData();
});

describe("#141 アバター画像の設定と削除", () => {
  it.each([
    ["image/png", () => buildPng({ exif: FAKE_EXIF_TIFF })],
    [
      "image/png",
      () =>
        buildPngWithText([{ type: "tEXt", keyword: "Location", text: GPS }]),
    ],
    [
      "image/jpeg",
      () => buildJpeg({ exif: true, segments: [JPEG_APP13, JPEG_FRAME] }),
    ],
    ["image/webp", () => buildWebp({ exif: true, xmp: true })],
  ] as const)(
    "#141 AC-1・AC-2: %s は中身で判定し位置情報を除いて保存する",
    async (type, makeBytes) => {
      const bytes = await makeBytes();
      expect(includesBytes(bytes, ascii(GPS))).toBe(true);
      const response = await upload(bytes);
      expect(response.status).toBe(200);
      const body = await response.json<{ avatarVersion: string }>();
      expect(body).toEqual({ avatarVersion: expect.stringMatching(ULID) });
      const key = `avatars/${body.avatarVersion}`;
      expect(await keyOf(selfId)).toBe(key);
      expect(await keys()).toEqual([key]);
      const object = await bucket().get(key);
      expect(object?.httpMetadata?.contentType).toBe(type);
      if (object === null) throw new Error("保存した画像がありません");
      expect(
        includesBytes(new Uint8Array(await object.arrayBuffer()), ascii(GPS)),
      ).toBe(false);
    },
  );

  it.each([
    ["末尾の架空データ", ascii("[UNIT_TEST]avatar-trailer")],
    ["2枚目の画像", buildJpeg({ exif: true, segments: [JPEG_FRAME] })],
  ])("#141 AC-2: JPEG は %s を保存せず最初の EOI で切る", async (_, tail) => {
    const first = buildJpeg({ segments: [JPEG_FRAME] });
    expect((await upload(concat(first, tail))).status).toBe(200);
    const [key] = await keys();
    if (key === undefined) throw new Error("保存した画像がありません");
    const object = await bucket().get(key);
    expect(await object?.arrayBuffer()).toEqual(new Uint8Array(first).buffer);
  });

  it("#141 AC-2: JPEG のスキャン間の APP1・APP13 を除き、画像のデータを保つ", async () => {
    const firstScan = buildJpeg({ segments: [JPEG_FRAME] }).slice(0, -2);
    const stuffedAndRestart = new Uint8Array([0xff, 0, 0xd9, 0xff, 0xd0, 1]);
    const beforeMetadata = concat(firstScan, stuffedAndRestart);
    const bytes = concat(beforeMetadata, JPEG_APP1_XMP, JPEG_APP13, JPEG_SCAN);
    expect((await upload(bytes)).status).toBe(200);
    const [key] = await keys();
    if (key === undefined) throw new Error("保存した画像がありません");
    const object = await bucket().get(key);
    expect(await object?.arrayBuffer()).toEqual(
      new Uint8Array(concat(beforeMetadata, JPEG_SCAN)).buffer,
    );
  });

  it.each([
    ["JPEG の SOF なし", () => buildJpeg()],
    [
      "JPEG の EOI なし",
      () => buildJpeg({ segments: [JPEG_FRAME] }).slice(0, -2),
    ],
    [
      "JPEG の SOS なし",
      () =>
        concat(new Uint8Array([0xff, 0xd8]), JPEG_FRAME, JPEG_SCAN.slice(-2)),
    ],
    [
      "PNG の IHDR なし",
      async () => concat(PNG_SIGNATURE, (await buildPng()).slice(33)),
    ],
    [
      "PNG の IDAT なし",
      async () => {
        const png = await buildPng();
        return concat(png.slice(0, 33), png.slice(-12));
      },
    ],
    ["PNG の IEND なし", async () => (await buildPng()).slice(0, -12)],
    ["WebP の RIFF ヘッダーだけ", () => ascii("RIFF\x04\0\0\0WEBP")],
    ["WebP の VP8 が空", () => ascii("RIFF\x0c\0\0\0WEBPVP8 \0\0\0\0")],
    [
      "WebP の VP8X だけ",
      () => {
        const bytes = buildWebp({ exif: true }).slice(0, 30);
        new DataView(bytes.buffer).setUint32(4, 22, true);
        return bytes;
      },
    ],
    ["WebP の VP8L が空", () => ascii("RIFF\x0c\0\0\0WEBPVP8L\0\0\0\0")],
    [
      "WebP のアニメーション用 VP8X だけ",
      () => {
        const bytes = buildWebp({ exif: true }).slice(0, 30);
        new DataView(bytes.buffer).setUint32(4, 22, true);
        bytes[20] = 2;
        return bytes;
      },
    ],
  ] as const)(
    "#141 AC-2: %s は拒否し、もとの参照と保存物を保つ",
    async (_, invalid) => {
      const original = await buildPng();
      expect((await upload(original)).status).toBe(200);
      const [key] = await keys();
      if (key === undefined) throw new Error("保存した画像がありません");
      const rejected = await upload(await invalid());
      expect(rejected.status).toBe(422);
      expect(await rejected.json()).toMatchObject({ fields: ["file"] });
      expect(await keyOf(selfId)).toBe(key);
      expect(await keys()).toEqual([key]);
      expect(await (await bucket().get(key))?.arrayBuffer()).toEqual(
        new Uint8Array(original).buffer,
      );
    },
  );

  it.each([GIF_BYTES, SVG_BYTES, PDF_BYTES, ascii("test")])(
    "#141 AC-2・AC-4: 許可外の形式は申告にかかわらず拒否する",
    async (bytes) => {
      const response = await upload(bytes);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["file"],
      });
      await expectEmpty();
    },
  );

  it.each([undefined, "0", "-1", "abc", "1.5", "1e2", "0x45", "+1", "2000001"])(
    "#141 AC-2: 不正な Content-Length %s では本文を読まない",
    async (length) => {
      const { stream, state } = trackedBody(await buildPng());
      const response = await rawRequest("PUT", PATH, {
        token: selfSession.token,
        headers: length === undefined ? {} : { "Content-Length": length },
        body: stream,
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        fields: ["Content-Length"],
        message:
          length === "2000001"
            ? "2MB 以下の画像を選んでください"
            : "ファイルの大きさを確かめてください",
      });
      expect(state.pulled).toBe(false);
      await expectEmpty();
    },
  );

  it("#141 AC-2: 1バイトは長さの検証を通し、画像の検証で拒否する", async () => {
    const response = await upload(ascii("x"));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      fields: ["file"],
      message: "JPEG・PNG・WebP の画像を選んでください",
    });
  });

  it("#141 AC-2: 2,000,000 バイトちょうどの画像は設定できる", async () => {
    const plain = await buildPng();
    const bytes = await buildPng({
      exif: new Uint8Array(2_000_000 - plain.length - 12),
    });
    expect(bytes.length).toBe(2_000_000);
    expect((await upload(bytes)).status).toBe(200);
  });

  it.each([-1, 1])(
    "#141 AC-2: 申告値との差が %i バイトあると何も保存しない",
    async (offset) => {
      const bytes = await buildPng();
      const response = await rawRequest("PUT", PATH, {
        token: selfSession.token,
        headers: { "Content-Length": String(bytes.length + offset) },
        body: new Uint8Array(bytes),
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        fields: ["Content-Length"],
      });
      await expectEmpty();
    },
  );

  it("#141 AC-2: PNG の構造が壊れていると何も保存しない", async () => {
    const response = await upload(PNG_SIGNATURE);
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      message: "画像を読み取れませんでした",
      fields: ["file"],
    });
    await expectEmpty();
  });

  it("#141 AC-1・AC-3: 置き換えで版が変わり、古い実体を削除する", async () => {
    expect((await upload(await buildPng())).status).toBe(200);
    const oldKey = await keyOf(selfId);
    expect((await upload(buildWebp())).status).toBe(200);
    const newKey = await keyOf(selfId);
    expect(newKey).not.toBe(oldKey);
    expect(await keys()).toEqual([newKey]);
  });

  it("#141 AC-3: 削除には最近の再認証を求め、未設定なら204を返す", async () => {
    expect((await upload(await buildPng())).status).toBe(200);
    const key = await keyOf(selfId);
    for (const at of [null, "2020-01-01T00:00:00.000Z"]) {
      if (at !== null) await markReauthenticated(selfSession.id, at);
      const response = await remove();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "REAUTH_REQUIRED" });
      expect(await keyOf(selfId)).toBe(key);
      expect(await keys()).toEqual([key]);
    }
    await markReauthenticated(selfSession.id);
    expect((await remove()).status).toBe(204);
    await expectEmpty();
    expect((await remove()).status).toBe(204);
  });

  it("#141 AC-5: 別の社員が画像を変えて削除しても本人の行と実体だけが変わる", async () => {
    expect((await upload(await buildPng())).status).toBe(200);
    const selfKey = await keyOf(selfId);
    expect((await upload(buildWebp(), otherToken)).status).toBe(200);
    expect(await keyOf(otherId)).toEqual(expect.stringMatching(/^avatars\//));
    expect((await remove(otherToken)).status).toBe(204);
    expect(await keyOf(otherId)).toBeNull();
    expect(await keyOf(selfId)).toBe(selfKey);
    expect(await keys()).toEqual([selfKey]);
    expect(
      (
        await rawRequest("PUT", `/api/users/${selfId}/avatar`, {
          token: otherToken,
        })
      ).status,
    ).toBe(404);
  });

  it.each(["PUT", "DELETE"])(
    "#141 AC-5: %s は認証・Origin・利用者の一致を確認する",
    async (method) => {
      expect((await rawRequest(method, PATH)).status).toBe(401);
      const origin = await rawRequest(method, PATH, {
        token: selfSession.token,
        headers: { Origin: "https://origin.invalid" },
      });
      expect(origin.status).toBe(403);
      expect(await origin.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
      const mismatch = await rawRequest(method, PATH, {
        token: selfSession.token,
        headers: { "X-Expected-User-Id": otherId },
      });
      expect(mismatch.status).toBe(409);
      expect(await mismatch.json()).toMatchObject({
        code: "SESSION_USER_MISMATCH",
      });
    },
  );

  it("#141 AC-1・AC-3: プロフィールとカードの版は設定と削除に追随し、監査には操作だけを残す", async () => {
    async function expectVersion(version: string | null) {
      for (const [path, token] of [
        ["/api/me/profile", selfSession.token],
        [`/api/users/${selfId}/profile-card`, otherToken],
      ] as const) {
        const response = await profileRequest(context, "GET", path, { token });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ avatarVersion: version });
      }
    }
    await expectVersion(null);
    expect((await upload(GIF_BYTES)).status).toBe(422);
    const changed = await upload(await buildPng());
    expect(changed.status).toBe(200);
    await expectVersion(
      (await changed.json<{ avatarVersion: string }>()).avatarVersion,
    );
    await markReauthenticated(selfSession.id);
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(204);
    await expectVersion(null);
    const { results } = await env.DB.prepare(
      "SELECT action, detail FROM audit_logs WHERE actor_id = ? AND action IN ('profile.avatar_change', 'profile.avatar_delete') ORDER BY action",
    )
      .bind(selfId)
      .all<{ action: string; detail: string | null }>();
    expect(
      results.map(({ action, detail }) => ({
        action,
        fields: detailKeys(detail),
      })),
    ).toEqual([
      { action: "profile.avatar_change", fields: [] },
      { action: "profile.avatar_delete", fields: [] },
    ]);
  });
});
