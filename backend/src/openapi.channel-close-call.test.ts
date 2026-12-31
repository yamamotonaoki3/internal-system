// #501 PR-B2 AC-3・AC-4：API の仕様書（docs/api/openapi.json）に、アーカイブ前の呼びかけ（EP-2-49）が入力（zod と同じ制約）・成功・エラーとともに書かれ、
// 一覧（EP-1-01・EP-1-07）の応答に任意の closeCall が、監査の操作の列挙値に channel.close_call があることを確かめる（計画 第4版 第4.4節 C-O1）。
// 期待値は計画 2.8・2.9・6.1・6.2 から書き、仕様書の既存の定義から作らない。操作の名前（operationId）は計画にないため見ず、パスとメソッドで探す。
import { describe, expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: unknown[];
  const?: unknown;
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
const CLOSE_CALL = "/api/channels/{channelId}/close-call";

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

describe("#501 AC-3 呼びかけ PUT /api/channels/{channelId}/close-call（C-O1）", () => {
  it("#501 AC-3（C-O1）: パスの channelId は ULID の必須の値", () => {
    const param = operation(CLOSE_CALL, "put").parameters?.find(
      (p) => p.name === "channelId",
    );
    expect(param).toMatchObject({ in: "path", required: true });
    expect(param?.schema?.pattern).toBe(ULID_PATTERN);
  });

  it("#501 AC-3（C-O1）: 本文は必須の JSON。追加の項目を許さず、必須と項目は waitId・active だけ", () => {
    const body = operation(CLOSE_CALL, "put").requestBody;
    expect(body?.required).toBe(true);
    const schema = resolve(body?.content?.["application/json"]?.schema);
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(
      ["active", "waitId"].sort(),
    );
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ["active", "waitId"].sort(),
    );
  });

  it("#501 AC-3（C-O1）: waitId は UUID、active は真偽値", () => {
    const schema = resolve(
      operation(CLOSE_CALL, "put").requestBody?.content?.["application/json"]
        ?.schema,
    );
    const waitId = schema.properties?.waitId ?? {};
    expect(typesOf(waitId)).toEqual(["string"]);
    if (waitId.format !== "uuid") {
      expect(waitId.pattern).toBeDefined();
      const pattern = new RegExp(waitId.pattern ?? "(?!)");
      expect(pattern.test("7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f")).toBe(true);
      expect(pattern.test("not-a-uuid-501")).toBe(false);
    }
    expect(typesOf(schema.properties?.active ?? {})).toEqual(["boolean"]);
  });

  it("#501 AC-3・AC-4（C-O1）: 成功は 200 { calling: boolean }（鍵は calling だけ。誰が・何をは返さない）", () => {
    const ok = response(operation(CLOSE_CALL, "put"), "200");
    const schema = resolve(ok?.content?.["application/json"]?.schema);
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["calling"]);
    expect(Object.keys(schema.properties ?? {})).toEqual(["calling"]);
    expect(schema.properties?.calling?.type).toBe("boolean");
  });

  it("#501 AC-3（C-O1・security）: エラーは 401・403（送信元 FORBIDDEN_ORIGIN）・404・409（削除中 deleting・SESSION_USER_MISMATCH）・422 を書く", () => {
    const op = operation(CLOSE_CALL, "put");
    for (const status of ["401", "403", "404", "409", "422"])
      expect(Object.keys(op.responses ?? {})).toContain(status);
    const forbidden = op.responses?.["403"];
    expect(
      forbidden?.$ref?.startsWith("#/components/responses/ForbiddenOrigin") ===
        true || textOf(forbidden).includes("FORBIDDEN_ORIGIN"),
    ).toBe(true);
    const conflict = textOf(response(op, "409"));
    expect(conflict).toContain("deleting");
    expect(conflict).toContain("SESSION_USER_MISMATCH");
  });
});

describe("#501 AC-3 一覧の応答の印（C-O1・6.2）", () => {
  it.each([
    "MessageLatestPage",
    "MessageAfterPage",
    "ReplyLatestPage",
    "ReplyAfterPage",
  ])(
    "#501 AC-3（C-O1）: %s に任意の closeCall（真偽で、値は true だけ。必須ではない）がある",
    (name) => {
      const page = document.components.schemas[name];
      expect(page).toBeDefined();
      const closeCall = page?.properties?.closeCall;
      expect(closeCall).toBeDefined();
      expect(typesOf(closeCall ?? {})).toEqual(["boolean"]);
      expect(
        closeCall?.const === true ||
          JSON.stringify(closeCall?.enum) === JSON.stringify([true]),
      ).toBe(true);
      expect(page?.required ?? []).not.toContain("closeCall");
    },
  );

  it("#501 AC-3（C-O1）: EP-1-01・EP-1-07 の 200 は、上の4つのページを参照する（印を付ける応答がこの4つであることの確認）", () => {
    const refs = (path: string) =>
      JSON.stringify(
        response(operation(path, "get"), "200")?.content?.["application/json"]
          ?.schema,
      );
    expect(refs("/api/rooms/{roomId}/messages")).toContain("MessageLatestPage");
    expect(refs("/api/rooms/{roomId}/messages")).toContain("MessageAfterPage");
    expect(refs("/api/messages/{messageId}/replies")).toContain(
      "ReplyLatestPage",
    );
    expect(refs("/api/messages/{messageId}/replies")).toContain(
      "ReplyAfterPage",
    );
  });
});

describe("#501 AC-4 監査の操作の列挙値（C-O1・2.9）", () => {
  it.each(["AuditLogSearch", "AuditLogItem"])(
    "#501 AC-4（C-O1）: %s.action の列挙値に channel.close_call がある",
    (name) => {
      const action = document.components.schemas[name]?.properties?.action;
      expect(action?.enum).toContain("channel.close_call");
    },
  );
});
