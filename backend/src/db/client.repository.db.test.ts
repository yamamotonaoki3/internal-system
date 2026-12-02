// #192 AC-2・AC-4: 実際のマイグレーション済み D1 で初期値と一意制約を検証する。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanupCodeChangeData,
  codeChangeAudits,
  codeClientSnapshot,
  insertCodeClient,
} from "../../test/client-code-change-fixtures";
import {
  cleanupCaseApprovalTestData,
  insertCase,
  setCaseNumberSequence,
} from "../../test/case-approval-fixtures";
import {
  setupCaseWorld,
  type CaseWorld,
} from "../../test/case-request-fixtures";
import { testId } from "../../test/role-fixtures";
import {
  createClientRepository,
  DuplicateClientError,
  withClients,
} from "./client.repository";
import { withDatabase } from "./database";

const NOW = "2026-11-07T00:00:00.000Z";
const TAG = "[UNIT_TEST]";
const createdIds = new Set<string>();
function compiledStatement(statement: unknown): {
  sql: string;
  params: unknown[];
} {
  if (
    typeof statement !== "object" ||
    statement === null ||
    !("toSQL" in statement) ||
    typeof statement.toSQL !== "function"
  )
    throw new Error("SQLを取り出せる文ではありません");
  const query: unknown = statement.toSQL();
  if (
    typeof query !== "object" ||
    query === null ||
    !("sql" in query) ||
    typeof query.sql !== "string" ||
    !("params" in query) ||
    !Array.isArray(query.params)
  )
    throw new Error("生成SQLの形が不正です");
  return { sql: query.sql, params: query.params };
}
async function insert(code: string, name: string, key: string) {
  const id = testId("CLIENT");
  await env.DB.prepare(
    "INSERT INTO clients (id, code, name, name_normalized, is_active, version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  )
    .bind(id, code, name, key, NOW, NOW)
    .run();
  createdIds.add(id);
  return id;
}
afterEach(async () => {
  for (const id of createdIds) {
    await env.DB.prepare("DELETE FROM audit_logs WHERE target_id = ?")
      .bind(id)
      .run();
    await env.DB.prepare("DELETE FROM clients WHERE id = ?").bind(id).run();
  }
  createdIds.clear();
});

describe("#410 コード変更の条件と監査（D1）", () => {
  let world: CaseWorld;
  const write = { actorId: "testuser_410_db", traceId: "unit_test_410_db" };
  beforeEach(async () => {
    world = await setupCaseWorld();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await cleanupCodeChangeData();
    await cleanupCaseApprovalTestData();
  });
  const change = (id: string, overrides = {}) =>
    withClients(env, (r) =>
      r.changeCode(
        { id, version: 1, expectedCode: "QWA", code: "QWB", ...overrides },
        write,
      ),
    );

  it.each([true, false])(
    "#410 AC-1: D-1 有効状態 %s の未使用コードを変え、版と監査を一緒に確定する",
    async (active) => {
      const client = await insertCodeClient("QWA", active);
      expect(await change(client.id)).toEqual({
        ...client,
        code: "QWB",
        version: 2,
      });
      const audits = await codeChangeAudits(client.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        action: "client.code_change",
        target_type: "client",
        target_id: client.id,
        result: "success",
        actor_id: write.actorId,
        trace_id: write.traceId,
      });
      expect(JSON.parse(audits[0]!.detail!)).toEqual({
        previousVersion: 1,
        nextVersion: 2,
        codeBefore: "QWA",
        codeAfter: "QWB",
      });
    },
  );

  const conditions = [
    "進行中",
    "終了",
    "採番元のみ",
    "今年の履歴",
    "過年度の履歴",
    "INT",
    "版違い",
    "コード違い",
  ] as const;
  async function prepareCondition(condition: (typeof conditions)[number]) {
    const client =
      condition === "INT"
        ? await withClients(env, async (r) =>
            (await r.listAdmin({ q: "INT", limit: 100 })).items.find(
              (c) => c.code === "INT",
            )!,
          )
        : await insertCodeClient();
    if (["進行中", "終了", "採番元のみ"].includes(condition)) {
      const row = await insertCase({
        clientId: client.id,
        caseNumber: "QWA-261202-0001",
        title: "[UNIT_TEST_410]参照",
        createdBy: world.memberS1.id,
        status: condition === "終了" ? "closed" : "active",
      });
      if (condition === "採番元のみ")
        await env.DB.prepare("UPDATE cases SET client_id = ? WHERE id = ?")
          .bind(world.clientA.id, row.id)
          .run();
    }
    if (condition === "今年の履歴" || condition === "過年度の履歴")
      await setCaseNumberSequence(
        client.id,
        condition === "今年の履歴" ? 2026 : 2025,
        1,
      );
    return client;
  }

  it.each(conditions)(
    "#410 AC-2: D-2 %s の条件では更新も監査も残さない",
    async (condition) => {
      const client = await prepareCondition(condition);
      const before = await codeClientSnapshot(client.id);
      expect(
        await change(client.id, {
          expectedCode:
            condition === "INT"
              ? "INT"
              : condition === "コード違い"
                ? "QWX"
                : "QWA",
          version: condition === "版違い" ? 2 : 1,
        }),
      ).toBeNull();
      expect(await codeClientSnapshot(client.id)).toEqual(before);
    },
  );

  it.each(["有効", "無効", "INT"])(
    "#410 AC-2: D-3 %s の行のコードと重複すると専用エラーで取り消す",
    async (kind) => {
      const client = await insertCodeClient();
      if (kind !== "INT") await insertCodeClient("QWB", kind === "有効");
      const before = await codeClientSnapshot(client.id);
      const saving = change(client.id, {
        code: kind === "INT" ? "INT" : "QWB",
      });
      await expect(saving).rejects.toBeInstanceOf(DuplicateClientError);
      await expect(saving).rejects.toMatchObject({
        field: "code",
        cause: expect.any(Error),
      });
      expect(await codeClientSnapshot(client.id)).toEqual(before);
    },
  );

  it.each(conditions)(
    "#410 AC-2: D-5 %s の読み取りと管理一覧の禁止理由が一致する",
    async (condition) => {
      const client = await prepareCondition(condition);
      const inUse = ["進行中", "終了", "採番元のみ"].includes(condition);
      const numberIssued = ["今年の履歴", "過年度の履歴"].includes(condition);
      await withClients(env, async (r) => {
        expect(await r.findCodeLock(client.id)).toEqual({
          reserved: condition === "INT",
          inUse,
          numberIssued,
        });
        const page = await r.listAdmin({ q: "", limit: 100 });
        expect(page.items.find((c) => c.id === client.id)).toHaveProperty(
          "codeLock",
          condition === "INT"
            ? "reserved"
            : inUse
              ? "in_use"
              : numberIssued
                ? "number_issued"
                : null,
        );
      });
    },
  );

  it("#410 AC-4: 変異 M3 コード変更のbatchの未知のDB障害を、重複へ変換せず同じエラーで伝える", async () => {
    const client = await insertCodeClient();
    const before = await codeClientSnapshot(client.id);
    const failure = new Error("unit_test_410_database_failure");

    await withDatabase(env, async (db) => {
      vi.spyOn(db, "batch").mockRejectedValueOnce(failure);
      await expect(
        createClientRepository(db).changeCode(
          { id: client.id, version: 1, expectedCode: "QWA", code: "QWB" },
          write,
        ),
      ).rejects.toBe(failure);
    });

    expect(await codeClientSnapshot(client.id)).toEqual(before);
  });

  it("#410 AC-2: D-5 参照と過年度の履歴が両方あれば参照を優先し、無効な未使用行は変更可能", async () => {
    const used = await prepareCondition("進行中");
    await setCaseNumberSequence(used.id, 2025, 1);
    const inactive = await insertCodeClient("QWC", false);
    await withClients(env, async (r) => {
      expect(await r.findCodeLock(used.id)).toEqual({
        reserved: false,
        inUse: true,
        numberIssued: true,
      });
      expect(await r.findCodeLock(inactive.id)).toEqual({
        reserved: false,
        inUse: false,
        numberIssued: false,
      });
      const page = await r.listAdmin({ q: "UNIT_TEST_410", limit: 100 });
      expect(page.items.find((c) => c.id === used.id)).toHaveProperty(
        "codeLock",
        "in_use",
      );
      expect(page.items.find((c) => c.id === inactive.id)).toHaveProperty(
        "codeLock",
        null,
      );
    });
  });

  it("#410 AC-2: D-6 別の取引先だけの参照と履歴で対象行を固定しない（相関と生成SQL）", async () => {
    const x = await insertCodeClient();
    const y = await insertCodeClient("QWC");
    await insertCase({
      clientId: y.id,
      caseNumber: "QWC-261202-0001",
      title: "[UNIT_TEST_410]別行",
      createdBy: world.memberS1.id,
    });
    await setCaseNumberSequence(y.id, 2025, 1);
    await withDatabase(env, async (db) => {
      const r = createClientRepository(db);
      const batch = vi.spyOn(db, "batch");
      expect(
        await r.changeCode(
          { id: x.id, version: 1, expectedCode: "QWA", code: "QWB" },
          write,
        ),
      ).toMatchObject({ code: "QWB" });
      const query = compiledStatement(batch.mock.calls[0]![0][0]);
      expect(query.sql).toMatch(/from\s+cases\s+\w+/i);
      expect(query.sql).toMatch(/from\s+case_number_sequences\s+\w+/i);
      expect(query.sql).toMatch(/(?:"clients"|clients)\.(?:"id"|id)/);
      const prepared = vi.spyOn(env.DB, "prepare");
      const page = await r.listAdmin({ q: "UNIT_TEST_410", limit: 100 });
      expect(page.items.find((c) => c.id === x.id)).toHaveProperty(
        "codeLock",
        null,
      );
      expect(page.items.find((c) => c.id === y.id)).toHaveProperty(
        "codeLock",
        "in_use",
      );
      const listSql = prepared.mock.calls
        .map(([text]: [string]) => text)
        .join("\n");
      expect(listSql).toMatch(/from\s+cases\s+\w+/i);
      expect(listSql).toMatch(/(?:"clients"|clients)\.(?:"id"|id)/);
    });
  });

  it("#410 AC-5: D-7 条件つき更新の実行計画を記録する", async () => {
    const client = await insertCodeClient();
    await withDatabase(env, async (db) => {
      const batch = vi.spyOn(db, "batch");
      await createClientRepository(db).changeCode(
        { id: client.id, version: 1, expectedCode: "QWA", code: "QWB" },
        write,
      );
      const query = compiledStatement(batch.mock.calls[0]![0][0]);
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
        .bind(...query.params)
        .all();
      console.info("#410 D-7", JSON.stringify(plan.results));
    });
  });
});
describe("#192 取引先の永続制約（D1）", () => {
  it("#412 AC-3: Repository の登録・改名の重複は、DuplicateClientError の field で列が分かる", async () => {
    await withDatabase(env, async (db) => {
      const repository = createClientRepository(db);
      const write = {
        actorId: "testuser_412_repository",
        traceId: "unit_test_412_repository",
      };
      const firstId = testId("C412");
      const secondId = testId("C412");
      createdIds.add(firstId);
      createdIds.add(secondId);
      await repository.create(
        {
          id: firstId,
          code: "QAA",
          name: "[UNIT_TEST_412]First",
          nameNormalized: "[unit_test_412]first",
        },
        write,
      );
      await repository.create(
        {
          id: secondId,
          code: "QAB",
          name: "[UNIT_TEST_412]Second",
          nameNormalized: "[unit_test_412]second",
        },
        write,
      );
      for (const item of [
        {
          code: "QAA",
          name: "[UNIT_TEST_412]Another",
          nameNormalized: "[unit_test_412]another",
          field: "code",
        },
        {
          code: "QAC",
          name: "[UNIT_TEST_412]First",
          nameNormalized: "[unit_test_412]first",
          field: "name",
        },
      ]) {
        const id = testId("C412");
        createdIds.add(id);
        const duplicate = repository.create(
          {
            id,
            code: item.code,
            name: item.name,
            nameNormalized: item.nameNormalized,
          },
          write,
        );
        await expect(duplicate).rejects.toBeInstanceOf(DuplicateClientError);
        await expect(duplicate).rejects.toMatchObject({
          field: item.field,
          cause: expect.any(Error),
        });
      }
      const rename = repository.rename(
        secondId,
        1,
        "[UNIT_TEST_412]First",
        "[unit_test_412]first",
        write,
      );
      await expect(rename).rejects.toBeInstanceOf(DuplicateClientError);
      await expect(rename).rejects.toMatchObject({
        field: "name",
        cause: expect.any(Error),
      });
    });
  });

  it("#192 AC-4（5-7 AC-5・AC-9・AC-10）: 空DBのマイグレーション後に有効なINTがちょうど1件ある", async () => {
    const rows = await env.DB.prepare(
      "SELECT code, name, is_active FROM clients WHERE code = 'INT'",
    ).all<{ code: string; name: string; is_active: number }>();
    expect(rows.results).toEqual([{ code: "INT", name: "社内", is_active: 1 }]);
  });

  it("#192 AC-2（5-7 AC-2）: 無効行と同じコードもDB一意制約が拒否する", async () => {
    const id = await insert("ABC", `${TAG}Alpha`, `${TAG}alpha`.toLowerCase());
    await env.DB.prepare("UPDATE clients SET is_active = 0 WHERE id = ?")
      .bind(id)
      .run();
    await expect(
      insert("ABC", `${TAG}Beta`, `${TAG}beta`.toLowerCase()),
    ).rejects.toThrow();
    const result = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM clients WHERE code = ?",
    )
      .bind("ABC")
      .first<{ n: number }>();
    expect(result?.n).toBe(1);
  });

  it("#192 AC-2（5-7 AC-7）: 無効行と同じ比較キーもDB一意制約が拒否する", async () => {
    const key = `${TAG}sample`.toLowerCase();
    const id = await insert("ABC", `${TAG}Sample`, key);
    await env.DB.prepare("UPDATE clients SET is_active = 0 WHERE id = ?")
      .bind(id)
      .run();
    await expect(insert("DEF", `${TAG}sample`, key)).rejects.toThrow();
    const result = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM clients WHERE name_normalized = ?",
    )
      .bind(key)
      .first<{ n: number }>();
    expect(result?.n).toBe(1);
  });

  it("#192 AC-2（5-7 AC-2・AC-7）: 同じ名前の並行登録は1件だけ確定する", async () => {
    const key = `${TAG}same`.toLowerCase();
    const results = await Promise.allSettled([
      insert("ABC", `${TAG}Same`, key),
      insert("DEF", `${TAG}same`, key),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    const stored = await env.DB.prepare(
      "SELECT code FROM clients WHERE name_normalized = ?",
    )
      .bind(key)
      .all<{ code: string }>();
    expect(stored.results).toHaveLength(1);
  });
  it("#192 AC-3・AC-8: 同じ版の並行改名は一方だけ確定し敗者監査を残さない", async () => {
    const id = await insert(
      "ABC",
      "[UNIT_TEST]Concurrent",
      "[unit_test]concurrent",
    );
    const write = { actorId: "testuser_192_cas", traceId: "unit_test_192_cas" };
    try {
      const results = await withClients(env, async (repository) =>
        Promise.all([
          repository.rename(
            id,
            1,
            "[UNIT_TEST]First",
            "[unit_test]first",
            write,
          ),
          repository.rename(
            id,
            1,
            "[UNIT_TEST]Second",
            "[unit_test]second",
            write,
          ),
        ]),
      );
      expect(results.filter((result) => result !== null)).toHaveLength(1);
      expect(results.filter((result) => result === null)).toHaveLength(1);
      const stored = await env.DB.prepare(
        "SELECT name, version FROM clients WHERE id = ?",
      )
        .bind(id)
        .first<{ name: string; version: number }>();
      expect(stored?.version).toBe(2);
      expect(["[UNIT_TEST]First", "[UNIT_TEST]Second"]).toContain(stored?.name);
      const audits = await env.DB.prepare(
        "SELECT action, target_id AS targetId, detail FROM audit_logs WHERE target_id = ? AND action = 'client.rename'",
      )
        .bind(id)
        .all<{ action: string; targetId: string; detail: string | null }>();
      expect(audits.results).toHaveLength(1);
      expect(audits.results[0]).toMatchObject({
        action: "client.rename",
        targetId: id,
      });
      expect(JSON.parse(audits.results[0]?.detail ?? "{}")).toMatchObject({
        previousVersion: 1,
        nextVersion: 2,
      });
    } finally {
      await env.DB.prepare(
        "DELETE FROM audit_logs WHERE target_id = ? AND action = 'client.rename'",
      )
        .bind(id)
        .run();
    }
  });
});
