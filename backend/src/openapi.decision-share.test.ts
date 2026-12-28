// #564 AC-4：API の仕様書（docs/api/openapi.json）で、決定共有の番号を「部屋への投稿の入力だけ」に足し、
// 返信・編集の入力（MessageCreate）は変えないことを確かめる。既存の openapi.test.ts・openapi.message-body.test.ts は変えない。
// 名前（RoomMessageCreate・decisionShareKey）は設計の案に合わせた仮の名前で、公開 API の確定ではない。変わったらここを合わせる。
// 期待値は仕様（1-1 AC-5 の本文 4,000 文字・#140 の添付10件・#270 の本文の空文字）から書き、仕様書の既存の定義から作らない。
import { describe, expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  required?: string[];
  additionalProperties?: boolean;
  properties?: Record<string, Schema>;
  items?: Schema;
};

type Operation = {
  operationId?: string;
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, unknown>;
};

const document = spec as unknown as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

function operation(id: string): Operation {
  for (const methods of Object.values(document.paths))
    for (const op of Object.values(methods))
      if (op.operationId === id) return op;
  throw new Error(`${id} が仕様書にありません`);
}

const requestRefOf = (id: string) =>
  operation(id).requestBody?.content?.["application/json"]?.schema?.$ref;

function schema(name: string): Schema {
  expect(Object.keys(document.components.schemas)).toContain(name);
  return document.components.schemas[name] ?? {};
}

const typesOf = (s: Schema | undefined) =>
  Array.isArray(s?.type) ? s.type : [s?.type];

const SAMPLE_UUID = "3f2a9c4e-8b71-4d0a-9e6f-1c2b3a4d5e6f";

describe("#564 AC-4投稿の入力だけに決定共有の番号を足す", () => {
  it("#564 AC-4: postMessage の入力は RoomMessageCreate を参照する", () => {
    expect(requestRefOf("postMessage")).toBe(
      "#/components/schemas/RoomMessageCreate",
    );
  });

  it("#564 AC-3 対照: postReply・updateMessage の入力は MessageCreate のまま（修正前から通る）", () => {
    expect(requestRefOf("postReply")).toBe(
      "#/components/schemas/MessageCreate",
    );
    expect(requestRefOf("updateMessage")).toBe(
      "#/components/schemas/MessageCreate",
    );
  });

  it("#564 AC-3 対照: MessageCreate は decisionShareKey を持たず、追加の項目を許さない（修正前から通る）", () => {
    const create = schema("MessageCreate");
    expect(Object.keys(create.properties ?? {})).not.toContain(
      "decisionShareKey",
    );
    expect(create.additionalProperties).toBe(false);
  });

  it("#564 AC-4: RoomMessageCreate は追加の項目を許さず、必須は body だけ、項目は body・mentions・attachmentIds・decisionShareKey", () => {
    const room = schema("RoomMessageCreate");
    expect(room.type).toBe("object");
    expect(room.additionalProperties).toBe(false);
    expect(room.required).toEqual(["body"]);
    expect(Object.keys(room.properties ?? {}).sort()).toEqual(
      ["attachmentIds", "body", "decisionShareKey", "mentions"].sort(),
    );
  });

  it("#564 AC-4: RoomMessageCreate の body・mentions・attachmentIds は投稿の制約のまま（本文は null 不可・0〜4,000、添付は10件まで・重複なし・ULID）", () => {
    const properties = schema("RoomMessageCreate").properties ?? {};
    const body = properties.body;
    expect(typesOf(body)).toContain("string");
    expect(typesOf(body)).not.toContain("null");
    expect(body?.minLength ?? 0).toBe(0);
    expect(body?.maxLength).toBe(4000);
    expect(properties.mentions?.type).toBe("array");
    expect(properties.mentions?.items?.$ref).toBe(
      "#/components/schemas/MessageMention",
    );
    const attachments = properties.attachmentIds;
    expect(attachments?.type).toBe("array");
    expect(attachments?.maxItems).toBe(10);
    expect(attachments?.uniqueItems).toBe(true);
    expect(attachments?.items?.pattern).toBe("^[0-7][0-9A-HJKMNP-TV-Z]{25}$");
  });

  it("#564 AC-4: decisionShareKey は任意の文字列で、UUID の形だけを受け付ける", () => {
    const room = schema("RoomMessageCreate");
    const key = room.properties?.decisionShareKey;
    expect(room.required ?? []).not.toContain("decisionShareKey");
    expect(typesOf(key)).toEqual(["string"]);
    if (key?.format !== "uuid") {
      expect(key?.pattern).toBeDefined();
      const pattern = new RegExp(key?.pattern ?? "(?!)");
      expect(pattern.test(SAMPLE_UUID)).toBe(true);
      expect(pattern.test("not-a-uuid-564")).toBe(false);
    }
  });

  it("#564 AC-1・AC-4: postMessage は 409・422・503 の応答を持つ（同じ番号で中身が違う・番号付きの対象外・照合できない）", () => {
    const responses = Object.keys(operation("postMessage").responses ?? {});
    for (const status of ["201", "409", "422", "503"])
      expect(responses).toContain(status);
  });
});

// ---- 見本の入力を、仕様書の定義が受け付けるか（書き方 if/then・dependentSchemas・oneOf などに依存せずに確かめる） ----
// 新しいライブラリを足さず、この試験に必要なキーワードだけを評価する。各段のキーワードは全部を評価し、扱えないキーワードが出たら、通さずに失敗させる。
// format・description などの注釈は、受け付けるかに影響しないため見ない。

type Json = unknown;
type AnySchema = Record<string, unknown> | boolean;

const ANNOTATIONS = new Set([
  "description",
  "title",
  "format",
  "examples",
  "example",
  "default",
  "deprecated",
  "readOnly",
  "writeOnly",
  "$comment",
]);

const isObject = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function typeMatches(value: Json, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isObject(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number";
  return typeof value === type;
}

function resolveRef(ref: string): AnySchema {
  const prefix = "#/components/schemas/";
  if (!ref.startsWith(prefix)) throw new Error(`扱えない参照：${ref}`);
  const name = ref.slice(prefix.length);
  const target = document.components.schemas[name];
  if (target === undefined) throw new Error(`参照先がありません：${ref}`);
  return target as AnySchema;
}

type Check = (rule: Json, value: Json, parent: Record<string, Json>) => boolean;

const same = (a: Json, b: Json) => JSON.stringify(a) === JSON.stringify(b);
const sub = (rule: Json) => rule as AnySchema;
const list = (rule: Json) => rule as AnySchema[];
const forArray =
  (check: (rule: Json, value: Json[]) => boolean): Check =>
  (rule, value) =>
    !Array.isArray(value) || check(rule, value);
const forObject =
  (check: (rule: Json, value: Record<string, Json>) => boolean): Check =>
  (rule, value) =>
    !isObject(value) || check(rule, value);
const forString =
  (check: (rule: Json, value: string) => boolean): Check =>
  (rule, value) =>
    typeof value !== "string" || check(rule, value);
const forNumber =
  (check: (rule: Json, value: number) => boolean): Check =>
  (rule, value) =>
    typeof value !== "number" || check(rule, value);

const CHECKS: Record<string, Check> = {
  $ref: (rule, value) => accepts(resolveRef(rule as string), value),
  type: (rule, value) =>
    (Array.isArray(rule) ? rule : [rule]).some((t) =>
      typeMatches(value, t as string),
    ),
  const: (rule, value) => same(rule, value),
  enum: (rule, value) => (rule as Json[]).some((item) => same(item, value)),
  required: forObject((rule, value) =>
    (rule as string[]).every((k) => k in value),
  ),
  properties: forObject((rule, value) =>
    Object.entries(rule as Record<string, AnySchema>).every(
      ([k, s]) => !(k in value) || accepts(s, value[k]),
    ),
  ),
  additionalProperties: (rule, value, parent) => {
    if (!isObject(value)) return true;
    const known = Object.keys((parent.properties as object | undefined) ?? {});
    return Object.entries(value)
      .filter(([k]) => !known.includes(k))
      .every(([, v]) => accepts(sub(rule), v));
  },
  items: forArray((rule, value) =>
    value.every((item) => accepts(sub(rule), item)),
  ),
  maxItems: forArray((rule, value) => value.length <= (rule as number)),
  minItems: forArray((rule, value) => value.length >= (rule as number)),
  uniqueItems: forArray(
    (rule, value) =>
      rule !== true ||
      new Set(value.map((item) => JSON.stringify(item))).size === value.length,
  ),
  maxLength: forString((rule, value) => value.length <= (rule as number)),
  minLength: forString((rule, value) => value.length >= (rule as number)),
  pattern: forString((rule, value) => new RegExp(rule as string).test(value)),
  minimum: forNumber((rule, value) => value >= (rule as number)),
  maximum: forNumber((rule, value) => value <= (rule as number)),
  allOf: (rule, value) => list(rule).every((s) => accepts(s, value)),
  anyOf: (rule, value) => list(rule).some((s) => accepts(s, value)),
  oneOf: (rule, value) =>
    list(rule).filter((s) => accepts(s, value)).length === 1,
  not: (rule, value) => !accepts(sub(rule), value),
  if: (rule, value, parent) => {
    const branch = accepts(sub(rule), value) ? parent.then : parent.else;
    return branch === undefined || accepts(sub(branch), value);
  },
  // then・else は if の中で評価する
  then: () => true,
  else: () => true,
  dependentRequired: forObject((rule, value) =>
    Object.entries(rule as Record<string, string[]>).every(
      ([k, needs]) => !(k in value) || needs.every((n) => n in value),
    ),
  ),
  dependentSchemas: forObject((rule, value) =>
    Object.entries(rule as Record<string, AnySchema>).every(
      ([k, s]) => !(k in value) || accepts(s, value),
    ),
  ),
};

function accepts(schemaValue: AnySchema, value: Json): boolean {
  if (typeof schemaValue === "boolean") return schemaValue;
  return Object.entries(schemaValue)
    .filter(([keyword]) => !ANNOTATIONS.has(keyword))
    .map(([keyword, rule]) => {
      const check = CHECKS[keyword];
      if (check === undefined)
        throw new Error(`この試験で評価できないキーワード：${keyword}`);
      return check(rule, value, schemaValue);
    })
    .every(Boolean);
}

const roomAccepts = (value: Json) =>
  accepts(schema("RoomMessageCreate") as AnySchema, value);
const createAccepts = (value: Json) =>
  accepts(schema("MessageCreate") as AnySchema, value);

const ULID_A = "01KABCDEFGHJKMNPQRSTVWXYZ0";
const ULID_B = "01KABCDEFGHJKMNPQRSTVWXYZ1";
const MENTION = { userId: ULID_B, start: 0, end: 6 };
const TEXT = "[UNIT_TEST]564決まった内容";

describe("#564 AC-4 番号付きの入力では、mentions・attachmentIds は省略か空の配列だけ（仕様書の定義が受け付けるか）", () => {
  it("#564 AC-4 対照: 評価器が仕様書の既存の制約で断る（追加の項目・添付11件・重複・指名の形の誤り）。断れないなら、ほかの確かめは意味を持たない", () => {
    for (const accept of [roomAccepts, createAccepts]) {
      expect(accept({ body: TEXT })).toBe(true);
      expect(accept({ body: TEXT, extra564: true })).toBe(false);
      expect(
        accept({
          body: TEXT,
          attachmentIds: Array.from(
            { length: 11 },
            (_, i) => `01KABCDEFGHJKMNPQRSTVWXY${String(i).padStart(2, "0")}`,
          ),
        }),
      ).toBe(false);
      expect(accept({ body: TEXT, attachmentIds: [ULID_A, ULID_A] })).toBe(
        false,
      );
      expect(
        accept({ body: TEXT, mentions: [{ userId: ULID_B, start: 0 }] }),
      ).toBe(false);
    }
  });

  it("#564 AC-4: 番号付きで、mentions・attachmentIds をそれぞれ省略するか空の配列にした入力は受け付ける", () => {
    const key = SAMPLE_UUID;
    expect(roomAccepts({ body: TEXT, decisionShareKey: key })).toBe(true);
    expect(
      roomAccepts({ body: TEXT, decisionShareKey: key, mentions: [] }),
    ).toBe(true);
    expect(
      roomAccepts({ body: TEXT, decisionShareKey: key, attachmentIds: [] }),
    ).toBe(true);
    expect(
      roomAccepts({
        body: TEXT,
        decisionShareKey: key,
        mentions: [],
        attachmentIds: [],
      }),
    ).toBe(true);
  });

  it("#564 AC-4: 番号付きで、mentions か attachmentIds に1件以上ある入力は受け付けない", () => {
    const key = SAMPLE_UUID;
    expect(
      roomAccepts({ body: TEXT, decisionShareKey: key, mentions: [MENTION] }),
    ).toBe(false);
    expect(
      roomAccepts({
        body: TEXT,
        decisionShareKey: key,
        attachmentIds: [ULID_A],
      }),
    ).toBe(false);
    expect(
      roomAccepts({
        body: TEXT,
        decisionShareKey: key,
        mentions: [],
        attachmentIds: [ULID_A],
      }),
    ).toBe(false);
  });

  it("#564 AC-3: 番号なしの入力は、受け付けるかが MessageCreate（従来の投稿の入力）と同じ", () => {
    const samples: Json[] = [
      { body: TEXT },
      { body: TEXT, mentions: [] },
      { body: TEXT, mentions: [MENTION] },
      { body: TEXT, attachmentIds: [ULID_A] },
      { body: "", attachmentIds: [ULID_A] },
      { body: TEXT, mentions: [MENTION], attachmentIds: [ULID_A, ULID_B] },
      { body: "x".repeat(4001) },
      { body: null },
      { mentions: [] },
      { body: TEXT, attachmentIds: ["not-a-ulid"] },
    ];
    expect(samples.map(roomAccepts)).toEqual(samples.map(createAccepts));
    // 番号なしでメンション・添付が付いた入力は、番号付きの制約に巻き込まれず受け付ける
    expect(roomAccepts({ body: TEXT, mentions: [MENTION] })).toBe(true);
    expect(roomAccepts({ body: TEXT, attachmentIds: [ULID_A] })).toBe(true);
  });
});
