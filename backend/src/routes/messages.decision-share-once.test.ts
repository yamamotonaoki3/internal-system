// #564 決定共有の1操作1件：実際のアプリ入口（index.ts の app）と隔離 D1 で、保存の側を確かめる（実装より先に書く試験）。
// 公開の受け入れ条件との対応：
//   AC-1 同じ操作の要求が複数回届いても投稿1件（連続・同時・応答の喪失の後の再到着、未読・索引・通知・返信数、
//        受付の一意の違反の区別・途中の失敗の取り消し・部屋の消失・要求先の今の投稿資格・採番の上限・編集や削除の後の再到着）
//   AC-2 本人が改めて共有した（別の番号）なら、本文が同じでも2件
//   AC-3 通常の投稿・返信・編集は従来どおり（正常対照。修正前から通る）
//   AC-4 重複を防ぐ範囲は決定共有だけ（番号付きの要求の制限。共通の認証・送信元・利用者の確認は番号付きでも同じ）
// 入力の項目名 decisionShareKey と受付の表の名前（test/decision-share-fixtures.ts の RECEIPT_TABLE）は、設計の案に合わせた仮の名前で、
// 公開 API の確定ではない。実装で変わったら試験の側を合わせる。
// 内部の関数名に依存しないよう、D1 のバインディングを包み、SQL の中身（表の名前）で保存の batch・受付の読み取りを見分けて差し込む。
// D1 の文の形などの前提は db/decision-share-receipt.premise.db.test.ts（架空の表）で別に確かめる。
// 要求先の資格：判定は受付の照合より先。受付の読み取りで資格が無く、判定で資格がある食い違いは、1回だけ読み直す。
//   読み直しで資格があれば、受付の有無に応じて照合か保存へ戻る。読み直しでも資格が無ければ、通常の投稿資格の判定を最後に行い、
//   拒否が確定すれば既存の 404・403・409 を返す。その判定も通るのに照合できないときだけ 503。拒否に受付や先行の投稿の情報を含めない。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  CASE_CLOSED_MESSAGE,
  cleanupCaseRoomWorld,
  insertCaseWorldDm,
  messageCountIn,
  seedRoomMessage,
  seedRoomReply,
  setCaseStatus,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import {
  addCaseMember,
  joinedAt,
  removeCaseMember,
} from "../../test/case-fixtures";
import {
  RECEIPT_TABLE,
  indexedMessageCountIn,
  isReceiptInsert,
  isReceiptRead,
  isSaveBatch,
  mentionCountIn,
  messageIdCollision,
  notificationCountIn,
  observedD1,
  purgeCaseRoom,
  receiptCountOf,
  receiptViolation,
  saveBarrier,
  searchDocumentTotal,
  type D1Hooks,
} from "../../test/decision-share-fixtures";
import { insertMessage } from "../../test/message-fixtures";
import {
  deleteMessage,
  editMessage,
  setReauthenticated,
} from "../../test/message-modify-fixtures";
import { BAD_ORIGIN, postReply, replyRows } from "../../test/thread-fixtures";

let cw: CaseRoomWorld;
let logLines: string[];

const BODY = "[UNIT_TEST]564決まった内容";
const messagesPath = (roomId: string) => `/api/rooms/${roomId}/messages`;

type Created = { id: string; roomId: string; createdAt: string };

/** 決定共有の要求（画面と同じく mentions は空の配列） */
function share(
  roomId: string,
  token: string,
  key: string,
  options: {
    body?: string;
    db?: D1Database;
    extra?: Record<string, unknown>;
  } = {},
) {
  return apiRequest("POST", messagesPath(roomId), {
    token,
    body: {
      body: options.body ?? BODY,
      mentions: [],
      decisionShareKey: key,
      ...options.extra,
    },
    ...(options.db === undefined ? {} : { bindings: { DB: options.db } }),
  });
}

/** 通常の投稿（番号なし） */
const post = (roomId: string, token: string, body = BODY) =>
  apiRequest("POST", messagesPath(roomId), {
    token,
    body: { body, mentions: [] },
  });

async function errorOf(response: Response) {
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  };
}

/** traceId など要求ごとに違う値を除いて比べる */
function comparable(error: { status: number; body: Record<string, unknown> }) {
  const rest = Object.fromEntries(
    Object.entries(error.body).filter(
      ([key]) => key !== "traceId" && key !== "requestId",
    ),
  );
  return { status: error.status, body: rest };
}

async function createdOf(response: Response): Promise<Created> {
  expect(response.status).toBe(201);
  return (await response.json()) as Created;
}

async function unreadCountOf(roomId: string, token: string): Promise<number> {
  const res = await apiRequest("GET", "/api/me/unread?limit=100", { token });
  expect(res.status).toBe(200);
  const page = (await res.json()) as {
    items: { roomId: string; count: number }[];
  };
  return page.items.find((item) => item.roomId === roomId)?.count ?? 0;
}

const markRead = (roomId: string, messageId: string, token: string) =>
  apiRequest("PUT", `/api/rooms/${roomId}/read-position`, {
    token,
    body: { lastReadMessageId: messageId },
  });

/** 拒否の本文に、先行の投稿・受付の情報が含まれていないこと */
function expectNoReceiptInfo(text: string, secrets: readonly string[]) {
  for (const secret of secrets) expect(text).not.toContain(secret);
}

beforeEach(async () => {
  logLines = [];
  const capture = (...args: unknown[]) => {
    logLines.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
  cw = await setupCaseRoomWorld(5640);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseRoomWorld();
});

describe("#564 AC-1 同じ操作の要求の連続（応答の喪失の後の再到着）", () => {
  it("#564 AC-1: 同じ番号の要求が2回届くと、2回とも 201 で同じ ID・部屋・時刻を返し、投稿1・受付1", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    const again = await createdOf(await share(cw.open.roomId, token, key));
    expect(again).toEqual(first);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
  });

  it("#564 AC-1: 再到着でも、ほかの参加者の未読は1件分・メンションと通知は0・索引は1件・元のスレッドの返信数は変わらない", async () => {
    const parent = await seedRoomMessage(cw.open.roomId, cw.w.memberD1.id, 1);
    await seedRoomReply(cw.open.roomId, parent, cw.w.memberS1.id, 2);
    const repliesBefore = (await replyRows(parent)).length;
    const notificationsBefore = await notificationCountIn(cw.open.roomId);
    const unreadBefore = await unreadCountOf(
      cw.open.roomId,
      cw.w.memberD1.token,
    );
    const indexedBefore = await indexedMessageCountIn(cw.open.roomId);
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    await createdOf(await share(cw.open.roomId, token, key));
    const unreadAfterFirst = await unreadCountOf(
      cw.open.roomId,
      cw.w.memberD1.token,
    );
    await createdOf(await share(cw.open.roomId, token, key));
    expect(await messageCountIn(cw.open.roomId)).toBe(3);
    expect(unreadAfterFirst - unreadBefore).toBe(1);
    expect(await unreadCountOf(cw.open.roomId, cw.w.memberD1.token)).toBe(
      unreadAfterFirst,
    );
    expect(await mentionCountIn(cw.open.roomId)).toBe(0);
    expect(await notificationCountIn(cw.open.roomId)).toBe(notificationsBefore);
    expect(await indexedMessageCountIn(cw.open.roomId)).toBe(indexedBefore + 1);
    expect((await replyRows(parent)).length).toBe(repliesBefore);
  });

  it("#564 AC-1: ほかの参加者が既読にした後に再到着しても、その参加者の未読は 0 のまま", async () => {
    const key = crypto.randomUUID();
    const first = await createdOf(
      await share(cw.open.roomId, cw.w.memberS1.token, key),
    );
    expect(
      (await markRead(cw.open.roomId, first.id, cw.w.memberD1.token)).status,
    ).toBe(204);
    expect(await unreadCountOf(cw.open.roomId, cw.w.memberD1.token)).toBe(0);
    await createdOf(await share(cw.open.roomId, cw.w.memberS1.token, key));
    expect(await unreadCountOf(cw.open.roomId, cw.w.memberD1.token)).toBe(0);
  });
});

describe("#564 AC-1 正常対照（修正前から通る：測り方の確認）", () => {
  it("#564 AC-1 対照: 通常の投稿1回で、ほかの参加者の未読は1・索引は1件（未読と索引の数え方がこの部屋で働く）", async () => {
    const created = await createdOf(
      await post(cw.open.roomId, cw.w.memberS1.token),
    );
    expect(await unreadCountOf(cw.open.roomId, cw.w.memberD1.token)).toBe(1);
    expect(await indexedMessageCountIn(cw.open.roomId)).toBe(1);
    expect(created.roomId).toBe(cw.open.roomId);
  });
});

describe("#564 AC-1 同じ操作の要求の同時到着", () => {
  it("#564 AC-1: 両方の要求が受付を読み終えて未登録と見た直後に保存へ進んでも、投稿1・受付1で、両方とも同じ ID の 201", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const barrier = saveBarrier(2);
    const events: string[] = [];
    const run = async () => {
      const one = barrier.participant(events);
      try {
        return await share(cw.open.roomId, token, key, {
          db: observedD1(one.hooks),
        });
      } finally {
        one.finish();
      }
    };
    try {
      const [a, b] = await Promise.all([run(), run()]);
      expect([a.status, b.status]).toEqual([201, 201]);
      const [ca, cb] = [
        (await a.json()) as Created,
        (await b.json()) as Created,
      ];
      expect(cb).toEqual(ca);
      expect(barrier.timedOut).toBe(false);
      // 作れたことの確認：最初の保存より前に、2つの要求の両方が受付を読み、保存に到着している
      const firstSave = events.indexOf("save");
      const before = events.slice(0, firstSave);
      expect(before.filter((e) => e === "read").length).toBeGreaterThanOrEqual(
        2,
      );
      expect(before.filter((e) => e === "arrive").length).toBe(2);
      expect(await messageCountIn(cw.open.roomId)).toBe(1);
      expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
    } finally {
      barrier.dispose();
    }
  });

  it("#564 AC-1: 同じ番号の要求5件を同時に送っても、投稿1で、全部同じ ID の 201", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => share(cw.open.roomId, token, key)),
    );
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    const ids = new Set(
      await Promise.all(
        responses.map(async (r) => ((await r.json()) as Created).id),
      ),
    );
    expect(ids.size).toBe(1);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
  });
});

describe("#564 AC-1 受付の複合の一意の違反と、ほかの違反の区別", () => {
  /** 最初の保存の batch で、別の要求（同じ番号）を先に完了させてから、指定の誤りで失敗させる。保存の batch の回数を返す */
  async function shareWithInjected(
    makeError: () => Promise<unknown>,
    first: { body?: string } | null,
  ) {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    let attempts = 0;
    let earlier: Response | null = null;
    const db = observedD1({
      batch: async (context) => {
        if (!isSaveBatch(context.sqls)) return context.run();
        attempts += 1;
        if (attempts > 1) return context.run();
        if (first !== null)
          earlier = await share(cw.open.roomId, token, key, first);
        throw await makeError();
      },
    });
    const response = await share(cw.open.roomId, token, key, { db });
    return {
      response,
      attempts: () => attempts,
      earlier: () => earlier,
      key,
    };
  }

  it("#564 AC-1: 複合の違反の後、受付があり部屋と本文が一致 → 挿入し直さず、先行の投稿と同じ ID の 201", async () => {
    const r = await shareWithInjected(() => receiptViolation("composite"), {});
    // 保存の batch に1回だけ届いた（差し込めた）こと、挿入し直していないこと
    expect(r.attempts()).toBe(1);
    const again = await createdOf(r.response);
    const first = await createdOf(r.earlier() as unknown as Response);
    expect(again).toEqual(first);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
  });

  it("#564 AC-1: 複合の違反の後、受付があり本文が違う → 409 で、先行の投稿の情報を含めない", async () => {
    const r = await shareWithInjected(() => receiptViolation("composite"), {
      body: "[UNIT_TEST]564先に届いた別の本文",
    });
    expect(r.attempts()).toBe(1);
    const error = await errorOf(r.response);
    expect(error.status).toBe(409);
    const first = await createdOf(r.earlier() as unknown as Response);
    expect(error.body).toMatchObject({ code: "CONFLICT" });
    expectNoReceiptInfo(JSON.stringify(error.body), [
      first.id,
      first.createdAt,
      r.key,
      "先に届いた別の本文",
    ]);
    expect(r.attempts()).toBe(1);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1: 複合の違反の後に受付が無い → 挿入し直さず、元の違反のまま 500（投稿0・受付0）", async () => {
    const r = await shareWithInjected(
      () => receiptViolation("composite"),
      null,
    );
    expect(r.attempts()).toBe(1);
    expect(r.response.status).toBe(500);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
  });

  it.each([
    ["受付の単独の一意（message_id）の違反", () => receiptViolation("single")],
    [
      "messages の主キーの衝突（ほかの部屋の ID）",
      async () =>
        messageIdCollision(
          await seedRoomMessage(cw.normal, cw.w.memberD1.id, 9),
        ),
    ],
    [
      "未知の誤り",
      () => Promise.resolve(new Error("[UNIT_TEST]564未知の障害")),
    ],
  ] as const)(
    "#564 AC-1: %s は受付の競合として扱わない → 受付があっても 201 にせず 500、挿入し直さない",
    async (_label, makeError) => {
      const r = await shareWithInjected(makeError, {});
      expect(r.attempts()).toBe(1);
      expect(r.response.status).toBe(500);
      // 先行の要求は保存できている（受付あり）。取り違えれば先行の ID の 201 になる
      await createdOf(r.earlier() as unknown as Response);
      expect(await messageCountIn(cw.open.roomId)).toBe(1);
    },
  );
});

describe("#564 AC-1 保存の途中の失敗の全体の取り消しと部屋の消失", () => {
  it("#564 AC-1: 投稿1・受付0 を強制すると、受付のガードで全体が取り消され 500（投稿・受付・メンション・索引・通知が残らない）", async () => {
    const key = crypto.randomUUID();
    let replaced = false;
    const db = observedD1({
      batch: (context) => {
        if (!isSaveBatch(context.sqls)) return context.run();
        // 受付の挿入を、0件の変更の文に差し替える（直後のガードの changes() が 0 になる。前提は premise の試験）
        const list = context.statements.map((statement, i) => {
          if (!isReceiptInsert(context.sqls[i] ?? "")) return statement;
          replaced = true;
          return context.raw.prepare(`DELETE FROM ${RECEIPT_TABLE} WHERE 0`);
        });
        return context.run(list);
      },
    });
    const documentsBefore = await searchDocumentTotal();
    const notificationsBefore = await notificationCountIn(cw.open.roomId);
    const res = await share(cw.open.roomId, cw.w.memberS1.token, key, { db });
    expect(replaced).toBe(true);
    expect(res.status).toBe(500);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
    expect(await mentionCountIn(cw.open.roomId)).toBe(0);
    expect(await searchDocumentTotal()).toBe(documentsBefore);
    expect(await notificationCountIn(cw.open.roomId)).toBe(notificationsBefore);
  });

  /** 保存の batch の直前に案件の部屋を物理的に消す D1 */
  function purgingD1() {
    let purged = false;
    const db = observedD1({
      batch: async (context) => {
        if (isSaveBatch(context.sqls) && !purged) {
          purged = true;
          await purgeCaseRoom(context.raw, cw.open.id, cw.open.roomId);
        }
        return context.run();
      },
    });
    return { db, purged: () => purged };
  }

  it("#564 AC-1: 保存の直前に部屋が消えると、投稿0・受付0で、通常の投稿と同じ 404（201 にしない）", async () => {
    const { db, purged } = purgingD1();
    const res = await share(
      cw.open.roomId,
      cw.w.memberS1.token,
      crypto.randomUUID(),
      {
        db,
      },
    );
    expect(purged()).toBe(true);
    const normal = await errorOf(
      await post(cw.open.roomId, cw.w.memberS1.token),
    );
    expect(normal.status).toBe(404);
    expect(comparable(await errorOf(res))).toEqual(comparable(normal));
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
  });

  it("#564 AC-3 対照: 番号なしの通常の投稿も、保存の直前に部屋が消えると 404（修正前から通る）", async () => {
    const hooks = purgingD1();
    const res = await apiRequest("POST", messagesPath(cw.open.roomId), {
      token: cw.w.memberS1.token,
      body: { body: BODY, mentions: [] },
      bindings: { DB: hooks.db },
    });
    expect(hooks.purged()).toBe(true);
    expect(res.status).toBe(404);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
  });
});

describe("#564 AC-1 要求先の今の投稿資格を先に判定する", () => {
  it("#564 AC-1: 初回の保存の後に参加から外れると、再到着は通常の投稿と同じ拒否で、先行の投稿・番号を含めない", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
    const again = await errorOf(await share(cw.open.roomId, token, key));
    const normal = await errorOf(await post(cw.open.roomId, token));
    expect(comparable(again)).toEqual(comparable(normal));
    expectNoReceiptInfo(JSON.stringify(again.body), [first.id, key]);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1: 初回の保存の後に案件が終了すると、再到着は通常の投稿と同じ 409（終了）", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    await setCaseStatus(cw.open.id, "closed");
    const again = await errorOf(await share(cw.open.roomId, token, key));
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ message: CASE_CLOSED_MESSAGE });
    expect(comparable(again)).toEqual(
      comparable(await errorOf(await post(cw.open.roomId, token))),
    );
    expectNoReceiptInfo(JSON.stringify(again.body), [first.id, key]);
  });

  it("#564 AC-1: 同じ番号を別の部屋（両方とも参加中）に送ると 409 で、元の部屋・ID・時刻を含めない。投稿は増えない", async () => {
    await addCaseMember(cw.other.roomId, cw.w.memberS1.id);
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    const error = await errorOf(await share(cw.other.roomId, token, key));
    expect(error.status).toBe(409);
    expect(error.body).toMatchObject({ code: "CONFLICT" });
    expectNoReceiptInfo(JSON.stringify(error.body), [
      first.id,
      first.createdAt,
      cw.open.roomId,
      key,
    ]);
    expect(await messageCountIn(cw.other.roomId)).toBe(0);
  });

  it("#564 AC-1: 元の部屋 A だけで資格を失っても、要求先 B に資格があれば 409（A の資格は見ない）", async () => {
    await addCaseMember(cw.other.roomId, cw.w.memberS1.id);
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
    const error = await errorOf(await share(cw.other.roomId, token, key));
    expect(error.status).toBe(409);
    expect(error.body).toMatchObject({ code: "CONFLICT" });
    expectNoReceiptInfo(JSON.stringify(error.body), [first.id, cw.open.roomId]);
  });

  /** 受付の読み取りの前後に、参加を外す・戻す D1。plan[n] は n 回目の読み取りの扱い */
  function flickering(plan: readonly ("remove-restore" | "remove" | "none")[]) {
    let reads = 0;
    const hooks: D1Hooks = {
      beforeQuery: async (text) => {
        if (!isReceiptRead(text)) return;
        reads += 1;
        const step = plan[reads - 1] ?? "none";
        if (step !== "none")
          await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
      },
      afterQuery: async (text) => {
        if (!isReceiptRead(text)) return;
        if ((plan[reads - 1] ?? "none") === "remove-restore")
          await addCaseMember(cw.open.roomId, cw.w.memberS1.id, joinedAt(1));
      },
    };
    return { db: observedD1(hooks), reads: () => reads };
  }

  it("#564 AC-1: 読み取りで資格なし・判定で資格あり → 最後の読み直しで資格ありなら、受付なしとして保存へ進む（201・投稿1・受付1）", async () => {
    const f = flickering(["remove-restore"]);
    const res = await share(
      cw.open.roomId,
      cw.w.memberS1.token,
      crypto.randomUUID(),
      {
        db: f.db,
      },
    );
    expect(f.reads()).toBeGreaterThanOrEqual(2);
    await createdOf(res);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
  });

  it("#564 AC-1: 最後の読み直しで資格ありで受付があれば、照合して先行の投稿と同じ ID の 201（受付なしと取り違えない）", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    const f = flickering(["remove-restore"]);
    const again = await createdOf(
      await share(cw.open.roomId, token, key, { db: f.db }),
    );
    expect(f.reads()).toBe(2);
    expect(again).toEqual(first);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1: 最後の読み直しの前に再び資格を失う → 通常の投稿と同じ拒否（503 にしない）。読み取りは2回まで", async () => {
    const f = flickering(["remove-restore", "remove"]);
    const res = await errorOf(
      await share(cw.open.roomId, cw.w.memberS1.token, crypto.randomUUID(), {
        db: f.db,
      }),
    );
    expect(f.reads()).toBe(2);
    const normal = await errorOf(
      await post(cw.open.roomId, cw.w.memberS1.token),
    );
    expect(normal.status).toBe(404);
    expect(comparable(res)).toEqual(comparable(normal));
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
  });

  it("#564 AC-1: 判定は通るのに最後の読み直しでも資格が確かめられない → 503（照合）。読み取りは2回まで、採番の上限の WARN と区別する", async () => {
    const key = crypto.randomUUID();
    const f = flickering(["remove-restore", "remove-restore"]);
    const res = await errorOf(
      await share(cw.open.roomId, cw.w.memberS1.token, key, { db: f.db }),
    );
    expect(f.reads()).toBe(2);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expectNoReceiptInfo(JSON.stringify(res.body), [key]);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(logLines.join("\n")).not.toContain("IDの作り直しが上限を超えた");
  });

  it("#564 AC-1: 判定の後、受付の読み取りの前に案件が終了すると、通常の投稿と同じ 409（終了の文言）で、監査は message.post", async () => {
    let reads = 0;
    const db = observedD1({
      beforeQuery: async (text) => {
        if (!isReceiptRead(text)) return;
        reads += 1;
        if (reads === 1) await setCaseStatus(cw.open.id, "closed");
      },
    });
    const token = cw.w.memberS1.token;
    const res = await errorOf(
      await share(cw.open.roomId, token, crypto.randomUUID(), { db }),
    );
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "CONFLICT",
      message: CASE_CLOSED_MESSAGE,
    });
    expect(reads).toBe(1);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
    // 通常の投稿を送る前に、この要求の監査だけを読む（拒否は投稿の操作として残す）
    const audits = logLines
      .filter((line) => line.startsWith("{"))
      .map(
        (line) =>
          JSON.parse(line) as {
            body?: string;
            attributes?: Record<string, unknown>;
          },
      )
      .filter((line) => line.attributes?.log_type === "audit");
    const closedAudits = audits.filter(
      (line) => line.attributes?.reason === "case_closed",
    );
    expect(closedAudits).toHaveLength(1);
    expect(closedAudits[0]).toMatchObject({
      body: "message.post",
      attributes: { target: cw.open.roomId, result: "failure" },
    });
    expect(
      audits.filter((line) => line.body === "attachment.upload"),
    ).toHaveLength(0);
    expect(comparable(res)).toEqual(
      comparable(await errorOf(await post(cw.open.roomId, token))),
    );
  });
});

describe("#564 AC-1 採番の競合の上限", () => {
  /** 保存の batch の直前ごとに、ほかの人の、より大きい ID の投稿を入れる（毎回の挿入を0件にする）。onLast は最後の回の前に呼ぶ */
  function outrunning(onAttempt?: (attempt: number) => Promise<void>) {
    let attempts = 0;
    const db = observedD1({
      batch: async (context) => {
        if (!isSaveBatch(context.sqls)) return context.run();
        attempts += 1;
        await onAttempt?.(attempts);
        await insertMessage({
          roomId: cw.open.roomId,
          senderId: cw.w.memberD1.id,
          id: `7ZZZZZZZZZ00000000000000${"ABCDEFGH"[attempts - 1] ?? "J"}0`,
          body: `[UNIT_TEST]564採番${attempts}`,
        });
        return context.run();
      },
    });
    return { db, attempts: () => attempts };
  }

  const ownCount = async () =>
    (await messageCountIn(cw.open.roomId)) -
    (await countBy(cw.open.roomId, cw.w.memberD1.id));

  it("#564 AC-1: 番号付きで採番の競合が上限まで続き受付も無い → 今の回数（4回）で 503、受付0", async () => {
    const o = outrunning();
    const res = await errorOf(
      await share(cw.open.roomId, cw.w.memberS1.token, crypto.randomUUID(), {
        db: o.db,
      }),
    );
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(o.attempts()).toBe(4);
    expect(await ownCount()).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
  });

  it("#564 AC-1: 最後の回の前に同じ番号の別の要求が保存されていれば、503 ではなく先行の投稿と同じ ID の 201", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    let earlier: Response | null = null;
    const o = outrunning(async (attempt) => {
      if (attempt === 4) earlier = await share(cw.open.roomId, token, key);
    });
    const res = await share(cw.open.roomId, token, key, { db: o.db });
    expect(o.attempts()).toBe(4);
    const again = await createdOf(res);
    expect(again).toEqual(await createdOf(earlier as unknown as Response));
    expect(await ownCount()).toBe(1);
  });

  it("#564 AC-1: 採番の競合の最後の回の前に要求先の資格を失うと、503 ではなく通常の投稿と同じ拒否（受付0）", async () => {
    const o = outrunning(async (attempt) => {
      if (attempt === 4)
        await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
    });
    const res = await errorOf(
      await share(cw.open.roomId, cw.w.memberS1.token, crypto.randomUUID(), {
        db: o.db,
      }),
    );
    expect(o.attempts()).toBe(4);
    const normal = await errorOf(
      await post(cw.open.roomId, cw.w.memberS1.token),
    );
    expect(normal.status).toBe(404);
    expect(comparable(res)).toEqual(comparable(normal));
    expect(await ownCount()).toBe(0);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
  });

  it("#564 AC-3 対照: 番号なしの通常の投稿は、同じ競合で今と同じく4回の後に 503（修正前から通る）", async () => {
    const o = outrunning();
    const res = await apiRequest("POST", messagesPath(cw.open.roomId), {
      token: cw.w.memberS1.token,
      body: { body: BODY, mentions: [] },
      bindings: { DB: o.db },
    });
    expect(res.status).toBe(503);
    expect(o.attempts()).toBe(4);
    expect(logLines.join("\n")).toContain(
      "メッセージのIDの作り直しが上限を超えた",
    );
  });
});

async function countBy(roomId: string, senderId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND sender_id = ?",
  )
    .bind(roomId, senderId)
    .first<{ n: number }>();
  if (row === null) throw new Error("件数を読めませんでした");
  return row.n;
}

describe("#564 AC-2 本人が改めて共有した（別の番号）", () => {
  it("#564 AC-2: 別の番号・同じ本文の2回は、別の ID の投稿2件・受付2件", async () => {
    const token = cw.w.memberS1.token;
    const a = await createdOf(
      await share(cw.open.roomId, token, crypto.randomUUID()),
    );
    const b = await createdOf(
      await share(cw.open.roomId, token, crypto.randomUUID()),
    );
    expect(b.id).not.toBe(a.id);
    expect(await messageCountIn(cw.open.roomId)).toBe(2);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(2);
  });

  it("#564 AC-2: 別の利用者が同じ番号を使っても独立（それぞれ1件。ほかの人の ID を返さない）", async () => {
    const key = crypto.randomUUID();
    const s1 = await createdOf(
      await share(cw.open.roomId, cw.w.memberS1.token, key),
    );
    const d1 = await createdOf(
      await share(cw.open.roomId, cw.w.memberD1.token, key),
    );
    expect(d1.id).not.toBe(s1.id);
    expect(await messageCountIn(cw.open.roomId)).toBe(2);
  });
});

describe("#564 AC-3 通常の投稿・返信・編集は従来どおり（正常対照。修正前から通る）", () => {
  it("#564 AC-3: 番号なしの通常の投稿は、同じ本文の2回で2件", async () => {
    const token = cw.w.memberS1.token;
    const a = await createdOf(await post(cw.open.roomId, token));
    const b = await createdOf(await post(cw.open.roomId, token));
    expect(b.id).not.toBe(a.id);
    expect(await messageCountIn(cw.open.roomId)).toBe(2);
  });

  it("#564 AC-3: 番号なしの返信は同じ本文の2回で2件、編集は 200", async () => {
    const parent = await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
    const token = cw.w.memberS1.token;
    expect((await postReply(parent, { body: BODY }, token)).status).toBe(201);
    expect((await postReply(parent, { body: BODY }, token)).status).toBe(201);
    expect((await replyRows(parent)).length).toBe(2);
    expect(
      (await editMessage(parent, { body: "[UNIT_TEST]564編集" }, token)).status,
    ).toBe(200);
  });

  it("#564 AC-3・AC-4: 返信・編集に番号を付けると 422（受け付けない）", async () => {
    const parent = await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
    const token = cw.w.memberS1.token;
    const key = crypto.randomUUID();
    expect(
      (await postReply(parent, { body: BODY, decisionShareKey: key }, token))
        .status,
    ).toBe(422);
    expect(
      (await editMessage(parent, { body: BODY, decisionShareKey: key }, token))
        .status,
    ).toBe(422);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });
});

describe("#564 AC-4 番号付きの要求の範囲（資格の拒否を先に）", () => {
  it("#564 AC-4: 番号付きで mentions が空の配列なら受け付ける（201）", async () => {
    await createdOf(
      await share(cw.open.roomId, cw.w.memberS1.token, crypto.randomUUID()),
    );
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-4: 番号付きで、投稿できる通常のチャンネル・DM なら、認可の後に 422（投稿なし）", async () => {
    const dm = await insertCaseWorldDm(cw.w.memberS1.id, cw.w.memberD1.id);
    for (const roomId of [cw.normal, dm]) {
      const res = await share(roomId, cw.w.memberS1.token, crypto.randomUUID());
      // 断った理由が番号の項目であること（未知の項目として入力全体で断る形と区別する）
      expect(await errorOf(res)).toMatchObject({
        status: 422,
        body: { code: "VALIDATION_ERROR", fields: ["decisionShareKey"] },
      });
      expect(await messageCountIn(roomId)).toBe(0);
    }
  });

  it("#564 AC-4: 番号付きでも、投稿できない人には 422 より先に通常の投稿と同じ拒否（非参加の 404・終了の 409）", async () => {
    const outsider = await errorOf(
      await share(cw.open.roomId, cw.w.memberS2.token, crypto.randomUUID()),
    );
    expect(comparable(outsider)).toEqual(
      comparable(
        await errorOf(await post(cw.open.roomId, cw.w.memberS2.token)),
      ),
    );
    expect(outsider.status).toBe(404);
    const closed = await errorOf(
      await share(cw.closed.roomId, cw.w.memberS1.token, crypto.randomUUID()),
    );
    expect(closed.status).toBe(409);
    expect(closed.body).toMatchObject({ message: CASE_CLOSED_MESSAGE });
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await messageCountIn(cw.closed.roomId)).toBe(0);
  });

  it("#564 AC-4: 番号付きでメンション1件以上・添付1件以上・番号の形の誤りは 422（投稿なし）", async () => {
    const token = cw.w.memberS1.token;
    const key = crypto.randomUUID();
    const mentioned = {
      body: "@テスト太郎 [UNIT_TEST]564",
      mentions: [{ userId: cw.w.memberD1.id, start: 0, end: 6 }],
    };
    const attached = {
      body: BODY,
      mentions: [],
      attachmentIds: ["01KABCDEFGHJKMNPQRSTVWXYZ0"],
    };
    const responses = [
      await share(cw.open.roomId, token, key, {
        body: mentioned.body,
        extra: { mentions: mentioned.mentions },
      }),
      await share(cw.open.roomId, token, key, {
        extra: { attachmentIds: attached.attachmentIds },
      }),
      await share(cw.open.roomId, token, "not-a-uuid-564"),
    ];
    expect(responses.map((r) => r.status)).toEqual([422, 422, 422]);
    // 断った理由が、それぞれメンション・添付・番号の項目であること（未知の項目として入力全体で断る形と区別する）
    const reasons = await Promise.all(
      responses.map(async (r) => (await errorOf(r)).body),
    );
    expect(reasons).toMatchObject([
      { code: "VALIDATION_ERROR", fields: ["mentions"] },
      { code: "VALIDATION_ERROR", fields: ["attachmentIds"] },
      { code: "VALIDATION_ERROR", fields: ["decisionShareKey"] },
    ]);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
  });

  it("#564 AC-4 対照: 同じメンションは番号なしなら 201、同じ添付の ID は番号なしなら 404（422 は番号との併用だけで起きることの確認。修正前から通る）", async () => {
    const token = cw.w.memberS1.token;
    const withMention = await apiRequest("POST", messagesPath(cw.open.roomId), {
      token,
      body: {
        body: "@テスト太郎 [UNIT_TEST]564",
        mentions: [{ userId: cw.w.memberD1.id, start: 0, end: 6 }],
      },
    });
    expect({
      status: withMention.status,
      body: withMention.status === 201 ? null : await withMention.json(),
    }).toEqual({ status: 201, body: null });
    const withAttachment = await apiRequest(
      "POST",
      messagesPath(cw.open.roomId),
      {
        token,
        body: {
          body: BODY,
          mentions: [],
          attachmentIds: ["01KABCDEFGHJKMNPQRSTVWXYZ0"],
        },
      },
    );
    expect(withAttachment.status).toBe(404);
  });

  it.each([
    ["前に余分な文字", (key: string) => `x${key}`],
    ["後ろに余分な文字", (key: string) => `${key}x`],
    ["桁の不足", (key: string) => key.slice(0, -1)],
    ["桁の超過", (key: string) => `${key}0`],
    ["16進でない文字", (key: string) => `g${key.slice(1)}`],
  ])(
    "#564 AC-4: 番号が UUID の形でなければ 422（%s）",
    async (_label, malform) => {
      const res = await share(
        cw.open.roomId,
        cw.w.memberS1.token,
        malform(crypto.randomUUID()),
      );
      expect(await errorOf(res)).toMatchObject({
        status: 422,
        body: { code: "VALIDATION_ERROR", fields: ["decisionShareKey"] },
      });
      expect(await messageCountIn(cw.open.roomId)).toBe(0);
      expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
    },
  );

  it("#564 AC-4 対照: 大文字の UUID の番号は受け付ける（201）", async () => {
    await createdOf(
      await share(
        cw.open.roomId,
        cw.w.memberS1.token,
        crypto.randomUUID().toUpperCase(),
      ),
    );
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });
});

/** 部屋の索引の行（対応の表）。中身ごと比べるため、全部の列を読む */
async function indexRowsOf(messageId: string) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM search_documents WHERE kind = 'message' AND ref_id = ? ORDER BY id",
  )
    .bind(messageId)
    .all();
  return results;
}

async function messageRowOf(messageId: string) {
  return env.DB.prepare("SELECT * FROM messages WHERE id = ?")
    .bind(messageId)
    .first();
}

describe("#564 AC-1 初回の保存の後に編集・論理削除された投稿への再到着（書き込みをしない）", () => {
  it("#564 AC-1: 編集の後に同じ操作（初回の本文）が再び届くと、同じ ID の 201 で、本文・編集日時・索引は編集後のまま", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    expect(
      (
        await editMessage(
          first.id,
          { body: "[UNIT_TEST]564編集後の本文" },
          token,
        )
      ).status,
    ).toBe(200);
    const rowBefore = await messageRowOf(first.id);
    const indexBefore = await indexRowsOf(first.id);
    const again = await createdOf(await share(cw.open.roomId, token, key));
    expect(again).toEqual(first);
    expect(await messageRowOf(first.id)).toEqual(rowBefore);
    expect(await indexRowsOf(first.id)).toEqual(indexBefore);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1: 照合は初回に受け付けた本文で行う（編集後の本文を同じ番号で送ると 409。先行の投稿の情報を含めない）", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const edited = "[UNIT_TEST]564編集後の本文";
    const first = await createdOf(await share(cw.open.roomId, token, key));
    expect((await editMessage(first.id, { body: edited }, token)).status).toBe(
      200,
    );
    const error = await errorOf(
      await share(cw.open.roomId, token, key, { body: edited }),
    );
    expect(error.status).toBe(409);
    expect(error.body).toMatchObject({ code: "CONFLICT" });
    expectNoReceiptInfo(JSON.stringify(error.body), [first.id, key, edited]);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1: 論理削除の後に同じ操作が再び届くと、同じ ID の 201 で、削除の状態は戻らず、索引も作り直さない", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    // 削除は直近の再認証を求める既存の規則のため、既存の削除の試験と同じく1分前に再認証したセッションにする
    await setReauthenticated(token, 60_000);
    expect((await deleteMessage(first.id, token)).status).toBe(204);
    const rowBefore = await messageRowOf(first.id);
    const indexBefore = await indexRowsOf(first.id);
    expect(rowBefore).toMatchObject({ deleted_by: cw.w.memberS1.id });
    const again = await createdOf(await share(cw.open.roomId, token, key));
    expect(again).toEqual(first);
    expect(await messageRowOf(first.id)).toEqual(rowBefore);
    expect(await indexRowsOf(first.id)).toEqual(indexBefore);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });
});

describe("#564 AC-1 同じ部屋で本文が違う同じ番号", () => {
  it("#564 AC-1: 同じ部屋・同じ番号で本文が違うと 409 で、投稿は増えず、先行の投稿の情報を含めない", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    const error = await errorOf(
      await share(cw.open.roomId, token, key, {
        body: "[UNIT_TEST]564別の本文",
      }),
    );
    expect(error.status).toBe(409);
    expect(error.body).toMatchObject({ code: "CONFLICT" });
    expectNoReceiptInfo(JSON.stringify(error.body), [
      first.id,
      first.createdAt,
      key,
      BODY,
    ]);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
    expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
  });
});

describe("#564 AC-1 保存の途中の失敗（受付の挿入・索引の文）", () => {
  /** 保存の batch のうち、which に当たる最初の文を、失敗する文に差し替える */
  function failingAt(which: (sql: string) => boolean) {
    let replaced = false;
    const db = observedD1({
      batch: (context) => {
        if (!isSaveBatch(context.sqls) || replaced) return context.run();
        const list = context.statements.map((statement, i) => {
          if (replaced || !which(context.sqls[i] ?? "")) return statement;
          replaced = true;
          return context.raw.prepare(
            "SELECT * FROM t564_missing_table_for_failure",
          );
        });
        return context.run(list);
      },
    });
    return { db, replaced: () => replaced };
  }

  const isIndexInsert = (text: string) =>
    /insert\s+into\s+"?search_(?:documents|fts)"?/i.test(text);

  it.each([
    ["受付の挿入", isReceiptInsert],
    ["検索の索引の文", isIndexInsert],
  ] as const)(
    "#564 AC-1: 番号付きの保存で%sが失敗すると、全体を取り消して 500（投稿・受付・メンション・索引・通知が残らない）",
    async (_label, which) => {
      const f = failingAt(which);
      const documentsBefore = await searchDocumentTotal();
      const notificationsBefore = await notificationCountIn(cw.open.roomId);
      const res = await share(
        cw.open.roomId,
        cw.w.memberS1.token,
        crypto.randomUUID(),
        { db: f.db },
      );
      expect(f.replaced()).toBe(true);
      expect(res.status).toBe(500);
      expect(await messageCountIn(cw.open.roomId)).toBe(0);
      expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
      expect(await mentionCountIn(cw.open.roomId)).toBe(0);
      expect(await searchDocumentTotal()).toBe(documentsBefore);
      expect(await notificationCountIn(cw.open.roomId)).toBe(
        notificationsBefore,
      );
    },
  );

  it("#564 AC-3 対照: 番号なしの通常の投稿も、索引の文が失敗すると全体を取り消して 500（修正前から通る）", async () => {
    const f = failingAt(isIndexInsert);
    const documentsBefore = await searchDocumentTotal();
    const res = await apiRequest("POST", messagesPath(cw.open.roomId), {
      token: cw.w.memberS1.token,
      body: { body: BODY, mentions: [] },
      bindings: { DB: f.db },
    });
    expect(f.replaced()).toBe(true);
    expect(res.status).toBe(500);
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
    expect(await searchDocumentTotal()).toBe(documentsBefore);
  });
});

describe("#564 AC-4 共通の確認は番号付きでも通常の投稿と同じ（正常対照。修正前から通る）", () => {
  const sharePayload = () => ({
    body: BODY,
    mentions: [],
    decisionShareKey: crypto.randomUUID(),
  });
  const normalPayload = { body: BODY, mentions: [] };

  async function both(options: {
    token?: string | null;
    origin?: string;
    headers?: Record<string, string>;
  }) {
    const keyed = await errorOf(
      await apiRequest("POST", messagesPath(cw.open.roomId), {
        ...options,
        body: sharePayload(),
      }),
    );
    const normal = await errorOf(
      await apiRequest("POST", messagesPath(cw.open.roomId), {
        ...options,
        body: normalPayload,
      }),
    );
    return { keyed, normal };
  }

  it("#564 AC-4: ログインしていなければ、番号付きでも通常と同じ 401", async () => {
    const { keyed, normal } = await both({ token: null });
    expect(keyed.status).toBe(401);
    expect(comparable(keyed)).toEqual(comparable(normal));
  });

  it("#564 AC-4: 許可されていない送信元なら、番号付きでも通常と同じ 403", async () => {
    const { keyed, normal } = await both({
      token: cw.w.memberS1.token,
      origin: BAD_ORIGIN,
    });
    expect(keyed.status).toBe(403);
    expect(comparable(keyed)).toEqual(comparable(normal));
  });

  it("#564 AC-4: 画面の想定する利用者とセッションの利用者が違えば、番号付きでも通常と同じ 409", async () => {
    const { keyed, normal } = await both({
      token: cw.w.memberS1.token,
      headers: { "X-Expected-User-Id": cw.w.memberD1.id },
    });
    expect(keyed.status).toBe(409);
    expect(comparable(keyed)).toEqual(comparable(normal));
    expect(await messageCountIn(cw.open.roomId)).toBe(0);
  });
});

/**
 * 受付を読んだ行を、D1 から行が届く境界で差し替える（アプリの関数の名前に頼らず、受付の表を読む文だけを見分ける）。
 * swapped は差し替えた回数。0 のまま通る試験は、差し替えが効いていない（確かめになっていない）として落とす。
 */
function receiptRowSwap(
  change: (row: Record<string, unknown>) => Record<string, unknown>,
) {
  let swapped = 0;
  const db = observedD1({
    mapRow: (text, row) => {
      if (!isReceiptRead(text)) return row;
      swapped += 1;
      return change(row);
    },
  });
  return { db, swapped: () => swapped };
}

const RECEIPT_FIELDS = ["messageId", "roomId", "createdAt", "bodyDigest"];

const withoutKey = (row: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(row).filter(([name]) => name !== key));

describe("#564 AC-1 受付を読んだ行の形（可否は数値の 0 か 1、受付の4項目はすべて null かすべて文字列）", () => {
  it("#564 AC-1 対照: 受付が無い行（可否 1・4項目すべて null）をそのまま渡すと、新しい投稿として 201", async () => {
    const seen: Record<string, unknown>[] = [];
    const swap = receiptRowSwap((row) => {
      seen.push(row);
      return row;
    });
    await createdOf(
      await share(cw.open.roomId, cw.w.memberS1.token, crypto.randomUUID(), {
        db: swap.db,
      }),
    );
    expect(swap.swapped()).toBeGreaterThanOrEqual(1);
    expect(seen[0]).toMatchObject({ postable: 1 });
    for (const field of RECEIPT_FIELDS) expect(seen[0]?.[field]).toBeNull();
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-1 対照: 受付がある行（可否 1・4項目すべて文字列）をそのまま渡すと、先行の投稿と同じ ID の 201", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    const seen: Record<string, unknown>[] = [];
    const swap = receiptRowSwap((row) => {
      seen.push(row);
      return row;
    });
    expect(
      await createdOf(await share(cw.open.roomId, token, key, { db: swap.db })),
    ).toEqual(first);
    expect(swap.swapped()).toBeGreaterThanOrEqual(1);
    expect(seen[0]).toMatchObject({ postable: 1 });
    for (const field of RECEIPT_FIELDS)
      expect(typeof seen[0]?.[field]).toBe("string");
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  // 受付が無い（4項目すべて null）行を崩す。未登録として新しく保存せず、内部エラー（500）にする
  it.each<[string, (row: Record<string, unknown>) => Record<string, unknown>]>([
    ["可否が 2", (row) => ({ ...row, postable: 2 })],
    ["可否が文字列の '1'", (row) => ({ ...row, postable: "1" })],
    ["可否が null", (row) => ({ ...row, postable: null })],
    ["可否の項目が無い", (row) => withoutKey(row, "postable")],
    [
      "受付の4項目のうち本文の要約だけが文字列（部分的な null）",
      (row) => ({ ...row, bodyDigest: "0".repeat(64) }),
    ],
    ["受付の項目が1つ無い（作成日時）", (row) => withoutKey(row, "createdAt")],
  ])(
    "#564 AC-1: 受付が無い行で%sなら、新しく保存せず 500",
    async (_label, change) => {
      const swap = receiptRowSwap(change);
      const key = crypto.randomUUID();
      const res = await share(cw.open.roomId, cw.w.memberS1.token, key, {
        db: swap.db,
      });
      expect(swap.swapped()).toBe(1);
      const error = await errorOf(res);
      expect(error).toMatchObject({ status: 500, body: { code: "INTERNAL" } });
      expectNoReceiptInfo(JSON.stringify(error.body), [key]);
      expect(await messageCountIn(cw.open.roomId)).toBe(0);
      expect(await receiptCountOf(cw.w.memberS1.id)).toBe(0);
    },
  );

  // 受付がある（4項目すべて文字列）行を崩す。未登録として新しく保存せず、先行の投稿とも取り違えず、内部エラー（500）にする
  it.each<[string, (row: Record<string, unknown>) => Record<string, unknown>]>([
    [
      "投稿の ID だけが null（部分的な null）",
      (row) => ({ ...row, messageId: null }),
    ],
    ["作成日時が数値（型の違い）", (row) => ({ ...row, createdAt: 0 })],
    ["投稿の ID が数値（型の違い）", (row) => ({ ...row, messageId: 564 })],
    ["本文の要約の項目が無い", (row) => withoutKey(row, "bodyDigest")],
    [
      "可否が 0 で、部屋だけが null（部分的な null）",
      (row) => ({ ...row, postable: 0, roomId: null }),
    ],
  ])(
    "#564 AC-1: 受付がある行で%sなら、未登録としても先行の投稿としても扱わず 500",
    async (_label, change) => {
      const key = crypto.randomUUID();
      const token = cw.w.memberS1.token;
      const first = await createdOf(await share(cw.open.roomId, token, key));
      const swap = receiptRowSwap(change);
      const res = await share(cw.open.roomId, token, key, { db: swap.db });
      expect(swap.swapped()).toBe(1);
      const error = await errorOf(res);
      expect(error).toMatchObject({ status: 500, body: { code: "INTERNAL" } });
      expectNoReceiptInfo(JSON.stringify(error.body), [
        first.id,
        first.createdAt,
        key,
      ]);
      expect(await messageCountIn(cw.open.roomId)).toBe(1);
      expect(await receiptCountOf(cw.w.memberS1.id)).toBe(1);
    },
  );
});

describe("#564 AC-1・AC-4 入力の検証が先、形が正しければ投稿資格の判定が受付の照合より先", () => {
  it("#564 AC-1: 保存の後に参加から外れた人が同じ番号で本文を変えて送ると、照合の 409 ではなく通常の投稿と同じ 404", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
    const changed = "[UNIT_TEST]564外れた後の別の本文";
    const again = await errorOf(
      await share(cw.open.roomId, token, key, { body: changed }),
    );
    expect(again).toMatchObject({ status: 404, body: { code: "NOT_FOUND" } });
    expect(comparable(again)).toEqual(
      comparable(await errorOf(await post(cw.open.roomId, token, changed))),
    );
    expectNoReceiptInfo(JSON.stringify(again.body), [
      first.id,
      first.createdAt,
      key,
    ]);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });

  it("#564 AC-4: 参加から外れた人でも、番号付きで形の誤った入力は資格の判定より先に 422（受付の情報を含めない）", async () => {
    const key = crypto.randomUUID();
    const token = cw.w.memberS1.token;
    const first = await createdOf(await share(cw.open.roomId, token, key));
    await removeCaseMember(cw.open.roomId, cw.w.memberS1.id);
    const responses = [
      await share(cw.open.roomId, token, key, {
        extra: { attachmentIds: ["01KABCDEFGHJKMNPQRSTVWXYZ0"] },
      }),
      await share(cw.open.roomId, token, "not-a-uuid-564"),
    ];
    const errors = await Promise.all(responses.map((r) => errorOf(r)));
    expect(errors).toMatchObject([
      {
        status: 422,
        body: { code: "VALIDATION_ERROR", fields: ["attachmentIds"] },
      },
      {
        status: 422,
        body: { code: "VALIDATION_ERROR", fields: ["decisionShareKey"] },
      },
    ]);
    for (const error of errors)
      expectNoReceiptInfo(JSON.stringify(error.body), [
        first.id,
        first.createdAt,
        key,
      ]);
    expect(await messageCountIn(cw.open.roomId)).toBe(1);
  });
});

describe("#564 AC-4 番号付きのメンション・添付は、省略か空の配列だけ", () => {
  it("#564 AC-4: 番号付きで attachmentIds が空の配列なら受け付ける（201）。mentions・attachmentIds を省略しても受け付ける", async () => {
    const token = cw.w.memberS1.token;
    await createdOf(
      await share(cw.open.roomId, token, crypto.randomUUID(), {
        extra: { attachmentIds: [] },
      }),
    );
    await createdOf(
      await apiRequest("POST", messagesPath(cw.open.roomId), {
        token,
        body: { body: BODY, decisionShareKey: crypto.randomUUID() },
      }),
    );
    expect(await messageCountIn(cw.open.roomId)).toBe(2);
  });
});
