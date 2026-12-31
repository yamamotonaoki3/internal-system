// #501 C1-確認（PR-C 計画 T03 のうち人数の部分・AC-4 の情報の限定）：書き込み中の人数の取得（features/composer-presence/api/presence-api.ts）。
// 応答を Zod で検証し、失敗は ApiError のまま返す。人数以外（誰が・何を）を受け取らないことと、形の違う応答を0人にしないことを確かめる。
// 契約（実装前の仮置き。handoff の claude-501-C1確認の試験-20261227.md の「渡す形」に同じ）：
//   fetchComposerCount(channelId: string, options?: { signal?: AbortSignal }): Promise<number>
//     → GET /api/channels/:channelId/composers（ID は URL の部品として符号化。クエリ・本文なし）。共通の apiClient を使う。
//     応答は { count } だけ（非負の整数。余計な項目があれば契約違反として失敗）。返すのは count の数だけ。
//     readFailureMode: "immediate"（読み取りの失敗の方針に渡さず、すぐ失敗を返す。直前の確認を復帰待ちで止めないため）。
//   サーバーの実物：backend/src/routes/channel-composers.ts（EP-2-48、応答 { count }）。
// 期待のパスはリテラルで書く。データはすべて架空（[UNIT_TEST_501]）。
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { EXPECTED_USER_ID_HEADER } from "../../../../../shared/session-user-header";
import {
  setExpectedUserIdProvider,
  setReadFailurePolicy,
} from "../../../services/api-client";
import { server } from "../../../test/server";
import { fetchComposerCount } from "./presence-api";

const CHANNEL_ID = "01JTEST501C1CHAN0000000001";
/** URL の部品として符号化が要る、架空の ID（符号化の確かめだけに使う） */
const ODD_ID = "[UNIT_TEST_501]ch/1 x";
const ODD_PATH = "/api/channels/%5BUNIT_TEST_501%5Dch%2F1%20x/composers";
const EXPECTED_USER = "01JTEST501C1USER0000000001";

type Seen = {
  method: string;
  path: string;
  search: string;
  body: string;
  expectedUser: string | null;
};

/** /api/channels/ の下に届いた要求をすべて記録し、決めた応答を返す */
function respondComposers(answer: () => Response) {
  const seen: Seen[] = [];
  server.use(
    http.all("/api/channels/*", async ({ request }) => {
      const url = new URL(request.url);
      seen.push({
        method: request.method,
        path: url.pathname,
        search: url.search,
        body: await request.text(),
        expectedUser: request.headers.get(EXPECTED_USER_ID_HEADER),
      });
      return answer();
    }),
  );
  return seen;
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

describe("#501 C1-確認 T03 人数の取得の接続先と応答", () => {
  it.each([0, 1, 3])(
    "#501 AC-4（T03）: GET /api/channels/:channelId/composers に本文・クエリなしで送り、count の数 %i だけを返す",
    async (count) => {
      const seen = respondComposers(() => HttpResponse.json({ count }));
      await expect(fetchComposerCount(CHANNEL_ID)).resolves.toBe(count);
      expect(seen).toEqual([
        {
          method: "GET",
          path: `/api/channels/${CHANNEL_ID}/composers`,
          search: "",
          body: "",
          expectedUser: null,
        },
      ]);
    },
  );

  it("#501 AC-4（T03）: チャンネルの ID は URL の部品として符号化する", async () => {
    const seen = respondComposers(() => HttpResponse.json({ count: 0 }));
    await expect(fetchComposerCount(ODD_ID)).resolves.toBe(0);
    expect(seen.map(({ path }) => path)).toEqual([ODD_PATH]);
  });

  it("#501 AC-4（T03・#298）: 想定の利用者のヘッダーを、共通の通信と同じく付ける", async () => {
    setExpectedUserIdProvider(() => EXPECTED_USER);
    disposers.push(() => setExpectedUserIdProvider(() => undefined));
    const seen = respondComposers(() => HttpResponse.json({ count: 2 }));
    await expect(fetchComposerCount(CHANNEL_ID)).resolves.toBe(2);
    expect(seen.map(({ expectedUser }) => expectedUser)).toEqual([
      EXPECTED_USER,
    ]);
  });

  it.each([
    ["負の数", { count: -1 }],
    ["小数", { count: 1.5 }],
    ["文字", { count: "1" }],
    ["null", { count: null }],
    ["count がない", {}],
    ["誰が書いているかを含む", { count: 1, names: ["testuser_501_a"] }],
    ["余計な項目を含む", { count: 0, tracked: true }],
    ["配列", [{ count: 0 }]],
  ])(
    "#501 AC-4（T03）: 応答の形が違う（%s）なら成功にせず、0人にもしない",
    async (_label, body) => {
      respondComposers(() => HttpResponse.json(body));
      await expect(fetchComposerCount(CHANNEL_ID)).rejects.toBeDefined();
    },
  );

  it.each([
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [401, "UNAUTHENTICATED"],
    [409, "SESSION_USER_MISMATCH"],
    [500, "INTERNAL_ERROR"],
  ])(
    "#501 T03・T20: %i %s は ApiError（status・code）のまま失敗にする",
    async (status, code) => {
      respondComposers(() =>
        HttpResponse.json({ code, message: "[UNIT_TEST_501]失敗" }, { status }),
      );
      await expect(fetchComposerCount(CHANNEL_ID)).rejects.toMatchObject({
        status,
        code,
      });
    },
  );
});

describe("#501 C1-確認 T03 直前の確認を止めない取得（readFailureMode: immediate）", () => {
  function registerHoldingPolicy() {
    const requests: string[] = [];
    const decisions: ((decision: "rejectOriginal") => void)[] = [];
    const dispose = setReadFailurePolicy((request) => {
      requests.push(request.url);
      return new Promise((resolve) => {
        decisions.push(resolve);
      });
    });
    disposers.push(() => {
      for (const decide of decisions.splice(0)) decide("rejectOriginal");
      dispose();
    });
    return requests;
  }

  it.each([
    ["通信の失敗", () => HttpResponse.error()],
    [
      "503",
      () =>
        HttpResponse.json(
          { code: "UNAVAILABLE", message: "[UNIT_TEST_501]一時的な失敗" },
          { status: 503 },
        ),
    ],
  ])(
    "#501 T03・T18: 待たせる方針が登録されていても、%s は方針に渡さず、すぐ失敗を返す",
    async (_label, answer) => {
      const asked = registerHoldingPolicy();
      const seen = respondComposers(answer);
      await expect(fetchComposerCount(CHANNEL_ID)).rejects.toBeDefined();
      expect(asked).toEqual([]);
      expect(seen).toHaveLength(1);
    },
  );

  it("#501 T03: 渡した中止の合図で取り消すと、成功にしない", async () => {
    let arrived!: () => void;
    const reached = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    // 試験が途中で失敗しても、保留を次の試験に残さない
    disposers.push(() => release());
    server.use(
      http.get("/api/channels/:channelId/composers", async () => {
        arrived();
        await held;
        return HttpResponse.json({ count: 0 });
      }),
    );
    const controller = new AbortController();
    const fetching = fetchComposerCount(CHANNEL_ID, {
      signal: controller.signal,
    });
    await reached;
    controller.abort();
    await expect(fetching).rejects.toBeDefined();
  });
});
