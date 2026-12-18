// #151（151-b）案件のアーカイブの Service の単体テスト：Repository と権限を差し替え、判定の順・文言・拒否の監査ログ・読み直しの分岐を確かめる。
// DB を通した結合は routes/cases.archive*.test.ts、割り込みは case-archive.interleave.test.ts で確かめる。ここでは重ねず、文言と分岐の細部だけを見る。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaseArchiveFacts } from "../db/case-archive.repository";
import { CaseStateChangedError } from "../db/case.repository";
import { ROLE_IDS } from "../lib/permissions";
import { AppError } from "../lib/app-error";

import { createCaseArchiveService } from "./case-archive.service";

// 拒否の監査ログは、console に出る JSON の行（log_type: audit）から読む
let lines: string[] = [];
const auditRecords = () =>
  lines
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter(
      (r) => (r.attributes as { log_type?: string })?.log_type === "audit",
    );
const expectAudit = (reason: string) =>
  expect(auditRecords()).toEqual([
    expect.objectContaining({
      body: "case.archive",
      trace_id: actor.traceId,
      user_id: actor.userId,
      attributes: expect.objectContaining({
        log_type: "audit",
        target: CASE_ID,
        result: "failure",
        reason,
      }),
    }),
  ]);

const CASE_ID = "01JTESTCASE00000000000A151";
const actor = {
  userId: "testuser_151_svc",
  traceId: "unit-151-svc",
  reauthenticatedAt: new Date().toISOString(),
};

const facts = (over: Partial<CaseArchiveFacts> = {}): CaseArchiveFacts => ({
  caseId: CASE_ID,
  roomId: "01JTESTROOM00000000000A151",
  archived: false,
  purging: false,
  isParticipant: true,
  canManage: true,
  ...over,
});

const assignments = (hasPermission: boolean) => ({
  async findByUserId() {
    return {
      user: { isActive: true },
      assignments: hasPermission
        ? [
            {
              roleId: ROLE_IDS.globalAdmin,
              scopeType: "company" as const,
              departmentId: null,
            },
          ]
        : [],
    };
  },
});

function setup(options: {
  reads: (CaseArchiveFacts | null)[];
  archiveFails?: number;
  hasPermission?: boolean;
}) {
  const reads = [...options.reads];
  let failures = options.archiveFails ?? 0;
  const repository = {
    findArchiveFacts: vi.fn(async () => reads.shift() ?? null),
    listNotifyRecipients: vi.fn(async () => ["testuser_151_other"]),
    archive: vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new CaseStateChangedError();
      }
      return { archivedAt: "2026-12-15T00:00:00.000Z" };
    }),
  };
  const service = createCaseArchiveService(
    repository,
    assignments(options.hasPermission ?? true),
  );
  return { repository, service };
}

async function thrown(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  return error as AppError;
}

beforeEach(() => {
  lines = [];
  const capture = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(capture);
  vi.spyOn(console, "warn").mockImplementation(capture);
  vi.spyOn(console, "error").mockImplementation(capture);
});
afterEach(() => vi.restoreAllMocks());

describe("#151 B-1 案件のアーカイブ Service の文言・拒否の監査・分岐", () => {
  it("#151 B-1: 案件がない（null）は 404 で、文言は「案件が見つかりません」。拒否を監査ログ（not_found）に残し、書き込まない", async () => {
    const { service, repository } = setup({ reads: [null] });
    const error = await thrown(service.archive(actor, CASE_ID, {}));
    expect([error.code, error.userMessage]).toEqual([
      "NOT_FOUND",
      "案件が見つかりません",
    ]);
    expectAudit("not_found");
    expect(repository.archive).not.toHaveBeenCalled();
  });

  it("#151 B-1: 見えない人（進行中で非参加・管理の資格なし）も、アーカイブ中で管理の資格がない人も、削除中で管理の資格がない人も 404", async () => {
    for (const read of [
      facts({ isParticipant: false, canManage: false }),
      facts({ archived: true, canManage: false }),
      facts({ archived: true, purging: true, canManage: false }),
      facts({ purging: true, canManage: false }),
    ]) {
      const { service } = setup({ reads: [read] });
      expect((await thrown(service.archive(actor, CASE_ID, {}))).code).toBe(
        "NOT_FOUND",
      );
    }
  });

  it("#151 B-1: 見える（非参加の管理者）なら 404 にしない。進行中の非参加でも管理の資格があれば進む", async () => {
    const { service } = setup({
      reads: [facts({ isParticipant: false, canManage: true })],
    });
    await expect(service.archive(actor, CASE_ID, {})).resolves.toEqual({
      id: CASE_ID,
      archivedAt: "2026-12-15T00:00:00.000Z",
    });
  });

  it("#151 B-1: 権限 perm.case.delete がなければ 403（文言あり）。監査ログは forbidden", async () => {
    const { service, repository } = setup({
      reads: [facts()],
      hasPermission: false,
    });
    const error = await thrown(service.archive(actor, CASE_ID, {}));
    expect([error.code, error.userMessage]).toEqual([
      "FORBIDDEN",
      "案件をアーカイブできるのは、担当部署のオーナーと全体管理者だけです",
    ]);
    expectAudit("forbidden");
    expect(repository.archive).not.toHaveBeenCalled();
  });

  it("#151 B-1: 参加者でも管理の資格がなければ 403（文言あり）。監査ログは not_manager", async () => {
    const { service } = setup({ reads: [facts({ canManage: false })] });
    const error = await thrown(service.archive(actor, CASE_ID, {}));
    expect([error.code, error.userMessage]).toEqual([
      "FORBIDDEN",
      "案件をアーカイブできるのは、担当部署のオーナーと全体管理者だけです",
    ]);
    expectAudit("not_manager");
  });

  it("#151 B-1: 再認証がなければ 403 REAUTH_REQUIRED。書き込まない", async () => {
    const { service, repository } = setup({ reads: [facts()] });
    const error = await thrown(
      service.archive({ ...actor, reauthenticatedAt: null }, CASE_ID, {}),
    );
    expect(error.code).toBe("REAUTH_REQUIRED");
    expect(repository.archive).not.toHaveBeenCalled();
  });

  it("#151 B-1: 本文が不正（空白だけの理由・未知の項目）は 422 で fields は reason、文言あり。書き込まない", async () => {
    for (const body of [{ reason: "   " }, { other: 1 }]) {
      const { service, repository } = setup({ reads: [facts()] });
      const error = await thrown(service.archive(actor, CASE_ID, body));
      expect([error.code, error.userMessage, error.details]).toEqual([
        "VALIDATION_ERROR",
        "入力内容を確認してください",
        { fields: ["reason"] },
      ]);
      expect(repository.archive).not.toHaveBeenCalled();
    }
  });

  it("#151 B-1: アーカイブ中・削除中の案件は、管理できる人に 409（reason archived。文言あり）。書き込まない", async () => {
    for (const read of [facts({ archived: true }), facts({ purging: true })]) {
      const { service, repository } = setup({ reads: [read] });
      const error = await thrown(service.archive(actor, CASE_ID, {}));
      expect([error.code, error.userMessage, error.details]).toEqual([
        "CONFLICT",
        "この案件はすでにアーカイブされています",
        { reason: "archived" },
      ]);
      expect(repository.archive).not.toHaveBeenCalled();
    }
  });

  it("#151 W27: 理由は前後の空白を除いて渡し、宛先と追跡 ID も渡す。理由がなければ null", async () => {
    const { service, repository } = setup({ reads: [facts()] });
    await service.archive(actor, CASE_ID, { reason: "  整理  " });
    expect(repository.archive).toHaveBeenCalledWith(
      expect.objectContaining({
        caseId: CASE_ID,
        actorId: actor.userId,
        reason: "整理",
        recipientIds: ["testuser_151_other"],
        traceId: actor.traceId,
      }),
    );
    const none = setup({ reads: [facts()] });
    await none.service.archive(actor, CASE_ID, { reason: null });
    expect(none.repository.archive).toHaveBeenCalledWith(
      expect.objectContaining({ reason: null }),
    );
  });

  it("#151 W27: 前提が崩れたら読み直して 1 回だけやり直す（成功）。読み直しは 2 回、書き込みは 2 回", async () => {
    const { service, repository } = setup({
      reads: [facts(), facts()],
      archiveFails: 1,
    });
    await expect(service.archive(actor, CASE_ID, {})).resolves.toMatchObject({
      id: CASE_ID,
    });
    expect(repository.findArchiveFacts).toHaveBeenCalledTimes(2);
    expect(repository.archive).toHaveBeenCalledTimes(2);
    expect(repository.listNotifyRecipients).toHaveBeenCalledTimes(2);
  });

  it("#151 W27: 2 回続けて崩れたら 409（やり直しの上限）。書き込みは 2 回で止まる", async () => {
    const { service, repository } = setup({
      reads: [facts(), facts(), facts()],
      archiveFails: 5,
    });
    const error = await thrown(service.archive(actor, CASE_ID, {}));
    expect(error.code).toBe("CONFLICT");
    expect(error.details).toEqual({});
    expect(repository.archive).toHaveBeenCalledTimes(2);
  });

  it("#151 W27: 読み直した結果で、見えなければ 404、管理できなければ 403、アーカイブ済みなら 409 archived", async () => {
    const cases: [CaseArchiveFacts | null, string][] = [
      [null, "NOT_FOUND"],
      [facts({ canManage: false }), "FORBIDDEN"],
      [facts({ archived: true }), "CONFLICT"],
      [facts({ purging: true }), "CONFLICT"],
    ];
    for (const [again, code] of cases) {
      const { service, repository } = setup({
        reads: [facts(), again],
        archiveFails: 1,
      });
      const error = await thrown(service.archive(actor, CASE_ID, {}));
      expect(error.code).toBe(code);
      expect(repository.archive).toHaveBeenCalledTimes(1);
    }
  });

  it("#151 W27: CaseStateChangedError 以外の失敗は読み直さずそのまま投げる", async () => {
    const { service, repository } = setup({ reads: [facts()] });
    repository.archive.mockRejectedValueOnce(new Error("boom"));
    await expect(service.archive(actor, CASE_ID, {})).rejects.toThrow("boom");
    expect(repository.findArchiveFacts).toHaveBeenCalledTimes(1);
  });
});
