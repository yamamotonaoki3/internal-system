// S-05 メンバー一覧（listChannelMembers。C-252）：API の仕様書（docs/api/openapi.json）に、チャンネルのメンバーを20人ずつ状態つきで返す操作
// （GET /api/channels/{channelId}/members?cursor=）が、入力・成功・エラーとともに書かれていることを確かめる（Skill「security」の OpenAPI）。
// 期待値は設計書 docs/design/channels.md の節「S-05 メンバー一覧（listChannelMembers）」から書き、仕様書の既存の定義から作らない。
// 操作の名前（operationId）は計画にないため見ず、パスとメソッドで探す。
import { describe, expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  pattern?: string;
  enum?: unknown[];
  minimum?: number;
  maxItems?: number;
  required?: string[];
  additionalProperties?: boolean | Schema;
  properties?: Record<string, Schema>;
  items?: Schema;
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
  requestBody?: unknown;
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
const MEMBERS = "/api/channels/{channelId}/members";
const STATUS_KINDS = ["available", "away", "absent", "vacation", "meeting"];

function membersOperation(): Operation {
  const op = document.paths[MEMBERS]?.get;
  if (op === undefined) throw new Error(`get ${MEMBERS} が仕様書にありません`);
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

function okSchema(): Schema {
  return resolve(
    response(membersOperation(), "200")?.content?.["application/json"]?.schema,
  );
}

describe("S-05 メンバー一覧（listChannelMembers。C-252）GET /api/channels/{channelId}/members の契約", () => {
  it("S-05 メンバー一覧: 入力はパスの channelId（ULID・必須）と、任意のクエリ cursor（文字列）だけ。本文はない", () => {
    const op = membersOperation();
    const channelId = op.parameters?.find((p) => p.name === "channelId");
    expect(channelId).toMatchObject({ in: "path", required: true });
    expect(channelId?.schema?.pattern).toBe(ULID_PATTERN);
    const query = (op.parameters ?? []).filter((p) => p.in === "query");
    expect(query.map((p) => p.name)).toEqual(["cursor"]);
    expect(query[0]?.required ?? false).toBe(false);
    expect(typesOf(query[0]?.schema ?? {})).toEqual(["string"]);
    expect(op.requestBody).toBeUndefined();
  });

  it("S-05 メンバー一覧: 成功は 200 { memberCount, items, nextCursor }（鍵はこの3つだけ）", () => {
    const schema = okSchema();
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect([...(schema.required ?? [])].sort()).toEqual(
      ["items", "memberCount", "nextCursor"].sort(),
    );
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
      ["items", "memberCount", "nextCursor"].sort(),
    );
    expect(schema.properties?.memberCount).toMatchObject({
      type: "integer",
      minimum: 1,
    });
    expect([...typesOf(schema.properties?.nextCursor ?? {})].sort()).toEqual(
      ["null", "string"].sort(),
    );
  });

  it("S-05 メンバー一覧: items は最大20件で、各行は id（ULID）・displayName・status だけ", () => {
    const items = resolve(okSchema().properties?.items);
    expect(items.type).toBe("array");
    expect(items.maxItems).toBe(20);
    const row = resolve(items.items);
    expect(row.type).toBe("object");
    expect(row.additionalProperties).toBe(false);
    expect([...(row.required ?? [])].sort()).toEqual(
      ["displayName", "id", "status"].sort(),
    );
    expect(Object.keys(row.properties ?? {}).sort()).toEqual(
      ["displayName", "id", "status"].sort(),
    );
    expect(row.properties?.id?.pattern).toBe(ULID_PATTERN);
    expect(typesOf(row.properties?.displayName ?? {})).toEqual(["string"]);
  });

  it("S-05 メンバー一覧: status は kind（5種類）と returnAt（日時か null）だけで、一言（message）を持たない", () => {
    const row = resolve(resolve(okSchema().properties?.items).items);
    const status = resolve(row.properties?.status);
    expect(status.type).toBe("object");
    expect(status.additionalProperties).toBe(false);
    expect([...(status.required ?? [])].sort()).toEqual(
      ["kind", "returnAt"].sort(),
    );
    expect(Object.keys(status.properties ?? {}).sort()).toEqual(
      ["kind", "returnAt"].sort(),
    );
    expect([...(resolve(status.properties?.kind).enum ?? [])].sort()).toEqual(
      [...STATUS_KINDS].sort(),
    );
    const returnAt = status.properties?.returnAt ?? {};
    expect([...typesOf(returnAt)].sort()).toEqual(["null", "string"].sort());
    expect(returnAt.format).toBe("date-time");
  });

  it("S-05 メンバー一覧: エラーは 401・404・409（SESSION_USER_MISMATCH）・422 を書き、404 は見えないチャンネルと同じ扱いを説明する", () => {
    const op = membersOperation();
    expect(Object.keys(op.responses ?? {}).sort()).toEqual(
      ["200", "401", "404", "409", "422"].sort(),
    );
    expect(JSON.stringify(response(op, "409"))).toContain(
      "SESSION_USER_MISMATCH",
    );
    const notFound = JSON.stringify(response(op, "404"));
    expect(notFound).toContain("NOT_FOUND");
    expect(notFound).toContain("案件");
  });
});
