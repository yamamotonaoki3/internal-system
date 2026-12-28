// #501 PR-B1 AC-2・AC-4：API の仕様書（docs/api/openapi.json）に、書き込み中の報告（EP-2-47）と人数（EP-2-48）の2本の操作が、
// 入力（zod と同じ制約）・成功・エラーとともに書かれていることを確かめる（計画 第2版 第3.3節 B1-O1、Skill「security」の OpenAPI）。
// 期待値は計画 第3.2節(7) の表から書き、仕様書の既存の定義から作らない。操作の名前（operationId）は計画にないため見ず、パスとメソッドで探す。
// パスの変数の名前（channelId）は、既存のチャンネルの操作（/api/channels/{channelId}/delete など）と同じにする前提。
import { describe, expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  required?: string[];
  additionalProperties?: boolean | Schema;
  properties?: Record<string, Schema>;
};

type Response = {
  $ref?: string;
  description?: string;
  content?: Record<string, { schema?: Schema }>;
};

type Parameter = {
  name: string;
  in: string;
  required?: boolean;
  schema?: Schema;
};

type Operation = {
  parameters?: Parameter[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: Schema }>;
  };
  responses?: Record<string, Response>;
};

const document = spec as unknown as {
  paths: Record<string, Record<string, Operation | undefined> | undefined>;
  components: {
    schemas: Record<string, Schema>;
    responses: Record<string, Response>;
  };
};

const ULID_PATTERN = "^[0-7][0-9A-HJKMNP-TV-Z]{25}$";
const COMPOSING = "/api/channels/{channelId}/composing";
const COMPOSERS = "/api/channels/{channelId}/composers";

function operation(path: string, method: "put" | "get"): Operation {
  const op = document.paths[path]?.[method];
  if (op === undefined)
    throw new Error(`${method} ${path} が仕様書にありません`);
  return op;
}

/** components/schemas の参照を解く（参照でなければそのまま） */
function resolve(schema: Schema | undefined): Schema {
  if (schema?.$ref === undefined) return schema ?? {};
  const name = schema.$ref.replace("#/components/schemas/", "");
  return document.components.schemas[name] ?? {};
}

/** components/responses の参照を解く */
function response(op: Operation, status: string): Response | undefined {
  const entry = op.responses?.[status];
  if (entry?.$ref === undefined) return entry;
  const name = entry.$ref.replace("#/components/responses/", "");
  return { ...document.components.responses[name], ...entry };
}

const typesOf = (s: Schema) => (Array.isArray(s.type) ? s.type : [s.type]);
const textOf = (r: Response | undefined) => JSON.stringify(r ?? {});

function expectChannelIdParameter(op: Operation) {
  const param = op.parameters?.find((p) => p.name === "channelId");
  expect(param).toMatchObject({ in: "path", required: true });
  expect(param?.schema?.pattern).toBe(ULID_PATTERN);
}

describe("#501 AC-4 書き込み中の報告 PUT /api/channels/{channelId}/composing（B1-O1）", () => {
  it("#501 AC-4（B1-O1）: パスの channelId は ULID の必須の値", () => {
    expectChannelIdParameter(operation(COMPOSING, "put"));
  });

  it("#501 AC-4（B1-O1）: 本文は必須の JSON。追加の項目を許さず、必須は tabId・seq・state だけ", () => {
    const body = operation(COMPOSING, "put").requestBody;
    expect(body?.required).toBe(true);
    const schema = resolve(body?.content?.["application/json"]?.schema);
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(
      ["seq", "state", "tabId"].sort(),
    );
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ["seq", "state", "tabId"].sort(),
    );
  });

  it("#501 AC-4（B1-O1）: tabId は UUID、seq は整数 1〜9007199254740991、state は composing・ended", () => {
    const schema = resolve(
      operation(COMPOSING, "put").requestBody?.content?.["application/json"]
        ?.schema,
    );
    const properties = schema.properties ?? {};
    const tabId = properties.tabId ?? {};
    expect(typesOf(tabId)).toEqual(["string"]);
    if (tabId.format !== "uuid") {
      expect(tabId.pattern).toBeDefined();
      const pattern = new RegExp(tabId.pattern ?? "(?!)");
      expect(pattern.test("3f2a9c4e-8b71-4d0a-9e6f-1c2b3a4d5e6f")).toBe(true);
      expect(pattern.test("not-a-uuid-501")).toBe(false);
    }
    expect(properties.seq).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: Number.MAX_SAFE_INTEGER,
    });
    expect(typesOf(properties.state ?? {})).toEqual(["string"]);
    expect([...(properties.state?.enum ?? [])].sort()).toEqual(
      ["composing", "ended"].sort(),
    );
  });

  it("#501 AC-4（B1-O1）: 成功は 200 { tracked: boolean }（鍵は tracked だけ）", () => {
    const ok = response(operation(COMPOSING, "put"), "200");
    const schema = resolve(ok?.content?.["application/json"]?.schema);
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["tracked"]);
    expect(Object.keys(schema.properties ?? {})).toEqual(["tracked"]);
    expect(schema.properties?.tracked?.type).toBe("boolean");
  });

  it("#501 AC-4（B1-O1・security）: エラーは 401・403（送信元 FORBIDDEN_ORIGIN）・409（SESSION_USER_MISMATCH）・422 を書く", () => {
    const op = operation(COMPOSING, "put");
    for (const status of ["401", "403", "409", "422"])
      expect(Object.keys(op.responses ?? {})).toContain(status);
    const forbidden = op.responses?.["403"];
    expect(
      forbidden?.$ref?.startsWith("#/components/responses/ForbiddenOrigin") ===
        true || textOf(forbidden).includes("FORBIDDEN_ORIGIN"),
    ).toBe(true);
    expect(textOf(response(op, "409"))).toContain("SESSION_USER_MISMATCH");
  });
});

describe("#501 AC-2 人数 GET /api/channels/{channelId}/composers（B1-O1）", () => {
  it("#501 AC-2（B1-O1）: パスの channelId は ULID の必須の値で、本文はない", () => {
    const op = operation(COMPOSERS, "get");
    expectChannelIdParameter(op);
    expect(op.requestBody).toBeUndefined();
  });

  it("#501 AC-2・AC-4（B1-O1）: 成功は 200 { count: 0 以上の整数 }（鍵は count だけ。誰が書いているかは返さない）", () => {
    const ok = response(operation(COMPOSERS, "get"), "200");
    const schema = resolve(ok?.content?.["application/json"]?.schema);
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["count"]);
    expect(Object.keys(schema.properties ?? {})).toEqual(["count"]);
    expect(schema.properties?.count).toMatchObject({
      type: "integer",
      minimum: 0,
    });
  });

  it("#501 AC-2（B1-O1）: エラーは 401・403・404・409（削除中 deleting・SESSION_USER_MISMATCH）・422 を書く", () => {
    const op = operation(COMPOSERS, "get");
    for (const status of ["401", "403", "404", "409", "422"])
      expect(Object.keys(op.responses ?? {})).toContain(status);
    const conflict = textOf(response(op, "409"));
    expect(conflict).toContain("deleting");
    expect(conflict).toContain("SESSION_USER_MISMATCH");
  });
});
