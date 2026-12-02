import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  cleanupCaseApprovalTestData,
  insertCase,
} from "../../test/case-approval-fixtures";
import {
  setupCaseWorld,
  type CaseWorld,
} from "../../test/case-request-fixtures";
import {
  cleanupCodeChangeData,
  codeClientSnapshot,
  insertCodeClient,
} from "../../test/client-code-change-fixtures";
import { createClientRepository } from "../db/client.repository";
import { withDatabase } from "../db/database";
import { createRoleAssignmentRepository } from "../db/role-assignment.repository";
import { createClientService } from "./client.service";

let w: CaseWorld;
beforeEach(async () => {
  w = await setupCaseWorld();
});
afterEach(async () => {
  await cleanupCodeChangeData();
  await cleanupCaseApprovalTestData();
});

it("#410 AC-3: S-4 先読みの直後に本物のD1へ案件が入ると更新0件を読み直して参照の409にする", async () => {
  const client = await insertCodeClient();
  const before = await codeClientSnapshot(client.id);
  await withDatabase(env, async (db) => {
    const real = createClientRepository(db);
    let reads = 0;
    const repository = {
      ...real,
      async findCodeLock(id: string) {
        const lock = await real.findCodeLock(id);
        reads += 1;
        if (reads === 1) {
          expect(lock).toEqual({
            reserved: false,
            inUse: false,
            numberIssued: false,
          });
          await insertCase({
            clientId: client.id,
            caseNumber: "QWA-261202-0001",
            title: "[UNIT_TEST_410]割り込み",
            createdBy: w.memberS1.id,
          });
        }
        return lock;
      },
    };
    const service = createClientService(
      repository,
      createRoleAssignmentRepository(db),
    );
    const saving = service.changeCode(
      { userId: w.admin.id, traceId: "unit_test_410_interleave" },
      client.id,
      { code: "QWB", version: 1 },
    );
    await expect(saving).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      userMessage: "この取引先は案件で使われているため、コードは変更できません",
    });
    await expect(saving).rejects.toHaveProperty("details", {
      reason: "client_in_use",
      fields: ["code"],
    });
    expect(reads).toBe(2);
    expect(await codeClientSnapshot(client.id)).toEqual(before);
  });
});
