// #501 PR-B1 AC-4：書き込み中のルート（routes/channel-composers.ts）の単体テスト。
// 結合テスト（channel-composers.test.ts）では届かない「principal が null のときの防御」を確かめる（通常は入口の requireAuth が先に 401 にする）。
// 前例は channels.unit.test.ts（#200）と messages.boundary.test.ts（#201）。防御が働けば、Service（DB）に進む前に 401 になる。
// Service に進まないことは、env の読み取りを記録して確かめる（Service は env.DB から Repository を作る。読み取りが1つもなければ進んでいない）。
// 重い検査の第5.5節の1〜4（条件を false にする・中を空にする・code と文言を空にする）を、状態・code・文言の完全な一致で捕まえる。
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleError } from "../lib/error-handler";
import { channelComposerRoutes } from "./channel-composers";

const CHANNEL = "01JTE5TCMPR0000000000XX501";
const TAB = "3f2a9c4e-8b71-4d0a-9e6f-1c2b3a4d5e6f";
const WAIT = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";

function appWithoutPrincipal() {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("principal", null);
    await next();
  });
  app.route("/api/channels", channelComposerRoutes());
  app.onError(handleError);
  return app;
}

/** 読まれた鍵を記録する env（Service に進むと DB などが読まれる） */
function recordingEnv() {
  const accessed: PropertyKey[] = [];
  const env = new Proxy({} as Env, {
    get(_target, key) {
      accessed.push(key);
      return undefined;
    },
  });
  return { env, accessed };
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("#501 AC-4 ルートの防御（principal が null）", () => {
  it.each([
    [
      "PUT",
      `/api/channels/${CHANNEL}/composing`,
      JSON.stringify({ tabId: TAB, seq: 1, state: "composing" }),
    ],
    ["GET", `/api/channels/${CHANNEL}/composers`, undefined],
    // #501 PR-B2（C-U1）：アーカイブ前の呼びかけ（EP-2-49）も同じ防御を通る
    [
      "PUT",
      `/api/channels/${CHANNEL}/close-call`,
      JSON.stringify({ waitId: WAIT, active: true }),
    ],
  ])(
    "#501 AC-4（認可）: %s %s は、principal が null のとき 401 UNAUTHENTICATED（決めた文言）を返し、Service に進まない",
    async (method, path, body) => {
      const { env, accessed } = recordingEnv();
      const response = await appWithoutPrincipal().request(
        path,
        {
          method,
          headers:
            body === undefined
              ? undefined
              : { "Content-Type": "application/json" },
          body,
        },
        env,
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        code: "UNAUTHENTICATED",
        message: "ログインしてください",
      });
      expect(accessed).toEqual([]);
    },
  );
});
