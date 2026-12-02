import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  cleanupCaseApprovalTestData,
  caseNumberSequence,
  channelOf,
} from "../../test/case-approval-fixtures";
import {
  insertCaseRequest,
  setupCaseWorld,
  casereqTraceId,
  type CaseWorld,
} from "../../test/case-request-fixtures";
import { addCaseMember, seedCase } from "../../test/case-fixtures";
import { caseEditRow, caseEditAudits } from "../../test/case-edit-fixtures";
import {
  cleanupCodeChangeData,
  codeChangeAudits,
  insertCodeClient,
} from "../../test/client-code-change-fixtures";
import { withClients } from "./client.repository";
import { withCaseRequests } from "./case-request.repository";
import { withCases, type CaseEditWriteInput } from "./case.repository";

let w: CaseWorld;
const write = {
  actorId: "testuser_410_concurrency",
  traceId: "unit_test_410_concurrency",
};
const change = (id: string, expectedCode = "QWA", code = "QWB", version = 1) =>
  withClients(env, (r) =>
    r.changeCode({ id, version, expectedCode, code }, write),
  );

beforeEach(async () => {
  w = await setupCaseWorld();
});
afterEach(async () => {
  await cleanupCodeChangeData();
  await cleanupCaseApprovalTestData();
});

async function pending(clientId: string) {
  return insertCaseRequest({
    clientId,
    title: "[UNIT_TEST_410]承認",
    requestedBy: w.memberS1.id,
    departmentIds: [w.deptS.id],
  });
}
const approve = (requestId: string) =>
  withCaseRequests(env, (r) =>
    r.approve({
      requestId,
      version: 1,
      deciderId: w.ownerS.id,
      now: "2026-12-02T03:00:00.000Z",
      traceId: casereqTraceId(),
      additionalCandidateIds: [],
    }),
  );

async function referenceSource() {
  const room = await seedCase({
    n: 4101,
    clientId: w.clientA.id,
    code: "QZA",
    title: "[UNIT_TEST_410]付け替え",
    createdBy: w.memberS1.id,
    departmentIds: [w.deptS.id],
  });
  await addCaseMember(room.roomId, w.memberS1.id);
  return room;
}
async function move(caseId: string, clientId: string) {
  return withCases(env, async (r) => {
    const f = await r.findEditFacts({
      caseId,
      actorId: w.memberS1.id,
      clientId,
    });
    if (!f?.requestedClient) throw new Error("再編集の材料がありません");
    const input: CaseEditWriteInput = {
      caseId,
      actorId: w.memberS1.id,
      traceId: casereqTraceId(),
      basis: { version: f.version },
      before: {
        title: f.title,
        client: f.client,
        departmentIds: f.departmentIds,
      },
      client: f.requestedClient,
      joinUserIds: [],
    };
    await r.editCase(input);
  });
}

describe("#410 承認・付け替えとコード変更の順序（D1）", () => {
  it("#410 AC-3: D-4 承認が先ならコードを変更できず、案件とチャンネルの番号は変わらない", async () => {
    const client = await insertCodeClient();
    const created = await approve(await pending(client.id));
    expect(created.caseNumber).toBe("QWA-261202-0001");
    expect(await change(client.id)).toBeNull();
    expect(await withClients(env, (r) => r.findById(client.id))).toMatchObject({
      code: "QWA",
      version: 1,
    });
    expect((await caseEditRow(created.caseId)).case_number).toBe(
      "QWA-261202-0001",
    );
    expect((await channelOf(created.roomId))?.name).toBe("QWA-261202-0001");
    expect(await caseNumberSequence(client.id, 2026)).toBe(1);
    expect(await codeChangeAudits(client.id)).toHaveLength(0);
  });

  it("#410 AC-3: D-4 コード変更が先なら承認は新コードで採番し、以後の変更は拒否する", async () => {
    const client = await insertCodeClient();
    const requestId = await pending(client.id);
    expect(await change(client.id)).toMatchObject({ code: "QWB", version: 2 });
    const created = await approve(requestId);
    expect(created.caseNumber).toBe("QWB-261202-0001");
    expect(await change(client.id, "QWB", "QWC", 2)).toBeNull();
    expect(await withClients(env, (r) => r.findById(client.id))).toMatchObject({
      code: "QWB",
      version: 2,
    });
    expect((await caseEditRow(created.caseId)).case_number).toBe(
      "QWB-261202-0001",
    );
    expect((await channelOf(created.roomId))?.name).toBe("QWB-261202-0001");
    expect(await codeChangeAudits(client.id)).toHaveLength(1);
  });

  it.each(["付け替えが先", "コード変更が先"])(
    "#410 AC-3: D-4 %s でも参照のあるコードと既存の案件番号を守る",
    async (order) => {
      const x = await insertCodeClient();
      const room = await referenceSource();
      if (order === "付け替えが先") {
        await move(room.id, x.id);
        expect(await change(x.id)).toBeNull();
      } else {
        expect(await change(x.id)).toMatchObject({ code: "QWB", version: 2 });
        await move(room.id, x.id);
        expect(await change(x.id, "QWB", "QWC", 2)).toBeNull();
      }
      const row = await caseEditRow(room.id);
      expect(await withClients(env, (r) => r.findById(x.id))).toMatchObject({
        code: order === "付け替えが先" ? "QWA" : "QWB",
        version: order === "付け替えが先" ? 1 : 2,
      });
      expect(row).toMatchObject({
        client_id: x.id,
        case_number: room.caseNumber,
        number_client_id: w.clientA.id,
        version: 2,
      });
      expect((await channelOf(room.roomId))?.name).toBe(room.caseNumber);
      const audits = await caseEditAudits();
      expect(audits).toHaveLength(1);
      expect(JSON.parse(audits[0]!.detail!)).toMatchObject({
        clientCodeBefore: "QZA",
        clientCodeAfter: order === "付け替えが先" ? "QWA" : "QWB",
      });
      expect(await codeChangeAudits(x.id)).toHaveLength(
        order === "付け替えが先" ? 0 : 1,
      );
    },
  );

  // 並行実行で不整合が残らないことを確かめるため、順序を制御せず、結果を直列の二通りに限定する。
  // 順序を固定した割り込みの検証は、このファイルの順序固定テストと case-edit.repository.db.test.ts に任せる。
  it("#410 AC-3: D-4 並行の承認と変更は直列の二通りだけを許し、保存・履歴・監査が一致する", async () => {
    const client = await insertCodeClient();
    const requestId = await pending(client.id);
    const [created, changed] = await Promise.all([
      approve(requestId),
      change(client.id),
    ]);
    const stored = await withClients(env, (r) => r.findById(client.id));
    expect(stored).not.toBeNull();
    const outcome = {
      number: created.caseNumber,
      code: stored!.code,
      version: stored!.version,
      changed: changed !== null,
    };
    expect([
      { number: "QWA-261202-0001", code: "QWA", version: 1, changed: false },
      { number: "QWB-261202-0001", code: "QWB", version: 2, changed: true },
    ]).toContainEqual(outcome);
    const row = await caseEditRow(created.caseId);
    expect(row).toMatchObject({
      client_id: client.id,
      number_client_id: client.id,
      case_number: created.caseNumber,
    });
    expect((await channelOf(created.roomId))?.name).toBe(created.caseNumber);
    expect(await caseNumberSequence(client.id, 2026)).toBe(1);
    const counts = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM cases WHERE request_id = ?) AS cases, (SELECT COUNT(*) FROM audit_logs WHERE target_id = ? AND action = 'case_request.approve') AS audits",
    )
      .bind(requestId, requestId)
      .first();
    expect(counts).toEqual({ cases: 1, audits: 1 });
    expect(await codeChangeAudits(client.id)).toHaveLength(
      changed === null ? 0 : 1,
    );
    expect(
      await change(client.id, stored!.code, "QWC", stored!.version),
    ).toBeNull();
    expect(await withClients(env, (r) => r.findById(client.id))).toEqual(
      stored,
    );
    expect((await caseEditRow(created.caseId)).case_number).toBe(
      created.caseNumber,
    );
  });
});
