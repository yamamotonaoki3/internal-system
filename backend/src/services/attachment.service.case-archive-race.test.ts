// #151（151-b）R3：案件の部屋の添付の直接の配信（attachment.service の download）が、最初の確認の後にアーカイブが確定したら、ファイル名も本文も返さない。
// 権限の判定（authorize）の途中でアーカイブを確定させ（割り込み）、本文を取得する直前・直後の確かめ直しで 404 になることを確かめる。
// 対として、アーカイブしなければ同じ呼び出しが成り立つ（通常の取得と範囲の取得の両方）。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXT_BYTES } from "../../test/attachment-files";
import {
  bucket,
  insertAttachmentRow,
  storedKeys,
} from "../../test/attachment-fixtures";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import { cleanupCaseTestData } from "../../test/case-fixtures";
import { casereqTraceId } from "../../test/case-request-fixtures";
import {
  seedRoomMessage,
  setupCaseRoomWorld,
  type CaseRoomWorld,
} from "../../test/case-room-fixtures";
import { createAttachmentService } from "./attachment.service";

let cw: CaseRoomWorld;
let attachmentId: string;
let keysAtStart: string[];
let errorLines: string[];

const NAME = "[UNIT_TEST]151配信.txt";

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  errorLines = [];
  vi.spyOn(console, "error").mockImplementation((line: unknown) => {
    errorLines.push(String(line));
  });
  keysAtStart = await storedKeys();
  cw = await setupCaseRoomWorld(1590);
  const messageId = await seedRoomMessage(cw.open.roomId, cw.w.memberS1.id, 1);
  attachmentId = await insertAttachmentRow({
    roomId: cw.open.roomId,
    uploaderId: cw.w.memberS1.id,
    messageId,
    originalName: NAME,
    sizeBytes: TEXT_BYTES.length,
  });
  await bucket().put(`attachments/${attachmentId}`, TEXT_BYTES);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of await storedKeys())
    if (!keysAtStart.includes(key)) await bucket().delete(key);
  await cleanupCaseTestData();
});

const actor = () => ({
  userId: cw.w.memberS1.id,
  traceId: casereqTraceId(),
  reauthenticatedAt: new Date().toISOString(),
});

/** 配信の権限の判定（最初の確認の後）の途中で、割り込みを1回だけ実行する authorizer */
function authorizerInterrupting(interrupt: () => Promise<void>) {
  let done = false;
  return {
    async can() {
      return true;
    },
    async authorize(_principal: unknown, permission: string) {
      if (permission === "perm.attachment.download" && !done) {
        done = true;
        await interrupt();
      }
    },
  };
}

const downloadWith = (
  interrupt: () => Promise<void>,
  rangeHeader: string | null,
) =>
  createAttachmentService(env, {
    authorizer: authorizerInterrupting(interrupt) as never,
  }).download(actor(), attachmentId, rangeHeader);

describe("#151 AC-3 R3 添付の直接の配信：確認の後にアーカイブが確定したら返さない", () => {
  it.each([
    ["通常の取得", null],
    ["範囲の取得", "bytes=0-1"],
  ])(
    "#151 AC-3 R3（対）: アーカイブしなければ、%s はファイル名と本文を返す",
    async (_name, range) => {
      const result = await downloadWith(async () => undefined, range);
      expect(result.name).toBe(NAME);
      expect(result.body).not.toBeNull();
    },
  );

  it.each([
    ["通常の取得", null],
    ["範囲の取得", "bytes=0-1"],
  ])(
    "#151 AC-3 R3: 最初の確認と本文の取得の間にアーカイブが確定すると、%s は 404 で、ファイル名も本文も返さない",
    async (_name, range) => {
      const outcome = await downloadWith(
        () => archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id).then(() => {}),
        range,
      ).then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      );
      expect(outcome.error).toMatchObject({ code: "NOT_FOUND", status: 404 });
      expect(outcome.value).toBeNull();
    },
  );
});

/** R2 を包み、get が返す本文の流れの cancel だけを失敗させる（呼ばれた回数も数える） */
function cancelFailingBucket(real: R2Bucket) {
  const state = { cancelCalls: 0 };
  const wrapped = new Proxy(real, {
    get(target, property, receiver) {
      if (property === "get")
        return async (...args: Parameters<R2Bucket["get"]>) => {
          const object = await target.get(...args);
          if (object === null || !("body" in object)) return object;
          const body = new Proxy(object.body, {
            get(stream, key) {
              if (key === "cancel")
                return async () => {
                  state.cancelCalls += 1;
                  throw new Error("[UNIT_TEST] 注入した本文の閉じる失敗");
                };
              const value = Reflect.get(stream, key, stream) as unknown;
              return typeof value === "function" ? value.bind(stream) : value;
            },
          });
          return new Proxy(object, {
            get(item, key) {
              if (key === "body") return body;
              const value = Reflect.get(item, key, item) as unknown;
              return typeof value === "function" ? value.bind(item) : value;
            },
          });
        };
      const value = Reflect.get(target, property, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { bucket: wrapped, state };
}

const errorLogs = () => errorLines.join("\n");

describe("#151 AC-3 R3（レビュー2回目 S1）後始末の失敗は 404 を変えない", () => {
  it("#151 AC-3 S1: 見えないと確定した後に本文の cancel が失敗しても、404 を返し、後始末の失敗をログに残す（ファイル名・本文・保存先のキーは出さない）", async () => {
    const faulty = cancelFailingBucket(bucket());
    const outcome = await createAttachmentService(
      { ...env, ATTACHMENTS: faulty.bucket } as unknown as Env,
      {
        authorizer: authorizerInterrupting(() =>
          archiveCaseRoom(cw.open.roomId, cw.w.ownerS.id).then(() => {}),
        ) as never,
      },
    )
      .download(actor(), attachmentId, null)
      .then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      );
    expect(outcome.error).toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(outcome.value).toBeNull();
    expect(faulty.state.cancelCalls).toBe(1);
    const logs = errorLogs();
    expect(logs).toContain("添付の本文の流れを閉じられなかった");
    // どの利用者の要求か、失敗の種類は分かる
    expect(logs).toContain(cw.w.memberS1.id);
    expect(logs).toContain('"name":"Error"');
    expect(logs).not.toContain(NAME);
    expect(logs).not.toContain(`attachments/${attachmentId}`);
  });

  it("#151 AC-3 R3: 確認と本文の取得の間に保存先が替わったら、見えていても 404 で返さない", async () => {
    const outcome = await downloadWith(async () => {
      await env.DB.prepare(
        "UPDATE message_attachments SET storage_key = ? WHERE id = ?",
      )
        .bind(`attachments/${attachmentId}-moved`, attachmentId)
        .run();
    }, null).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: null, error }),
    );
    expect(outcome.error).toMatchObject({ code: "NOT_FOUND", status: 404 });
    expect(outcome.value).toBeNull();
  });

  it("#151 AC-3 S1: 見えなくなったかを確かめ直す処理が例外のときも、本文の流れを閉じてから元のエラーを届ける", async () => {
    const faulty = cancelFailingBucket(bucket());
    const gate = { fail: false };
    const failingDb = new Proxy(env.DB, {
      get(target, property, receiver) {
        if (property === "prepare")
          return (query: string) => {
            if (gate.fail) throw new Error("[UNIT_TEST] 注入した D1 の失敗");
            return target.prepare(query);
          };
        const value = Reflect.get(target, property, receiver) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const outcome = await createAttachmentService(
      {
        ...env,
        DB: failingDb,
        ATTACHMENTS: faulty.bucket,
      } as unknown as Env,
      {
        authorizer: authorizerInterrupting(async () => {
          gate.fail = true;
        }) as never,
      },
    )
      .download(actor(), attachmentId, null)
      .then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error }),
      );
    expect(outcome.value).toBeNull();
    expect((outcome.error as Error).message).toContain("注入した D1 の失敗");
    expect(faulty.state.cancelCalls).toBe(1);
    expect(errorLogs()).toContain("添付の本文の流れを閉じられなかった");
  });
});
