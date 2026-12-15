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

const NAME = "[UNIT_TEST]151配信.txt";

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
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

describe("#151 R3 添付の直接の配信：確認の後にアーカイブが確定したら返さない", () => {
  it.each([
    ["通常の取得", null],
    ["範囲の取得", "bytes=0-1"],
  ])(
    "#151 R3（対）: アーカイブしなければ、%s はファイル名と本文を返す",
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
    "#151 R3: 最初の確認と本文の取得の間にアーカイブが確定すると、%s は 404 で、ファイル名も本文も返さない",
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
