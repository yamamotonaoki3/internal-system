import { describe, expect, it } from "vitest";
import { duplicateFieldOf } from "./client.repository";

describe("#412 AC-3: 一意制約の対象から重複した欄を分類する", () => {
  it.each([
    {
      label: "コードの直接のエラー",
      error: new Error(
        "D1_ERROR: UNIQUE constraint failed: clients.code: SQLITE_CONSTRAINT",
      ),
      field: "code",
    },
    {
      label: "名前の直接のエラー",
      error: new Error(
        "D1_ERROR: UNIQUE constraint failed: clients.name_normalized: SQLITE_CONSTRAINT",
      ),
      field: "name",
    },
    {
      label: "コードの cause",
      error: new Error("Failed query", {
        cause: new Error(
          "D1_ERROR: UNIQUE constraint failed: clients.code: SQLITE_CONSTRAINT",
        ),
      }),
      field: "code",
    },
    {
      label: "名前の cause",
      error: new Error("Failed query", {
        cause: new Error(
          "D1_ERROR: UNIQUE constraint failed: clients.name_normalized: SQLITE_CONSTRAINT",
        ),
      }),
      field: "name",
    },
    {
      label: "2 段の cause",
      error: new Error("Failed query", {
        cause: new Error("D1_ERROR", {
          cause: new Error("UNIQUE constraint failed: clients.code"),
        }),
      }),
      field: "code",
    },
    {
      label: "5 段目の既知の列",
      error: new Error("outer", {
        cause: new Error("wrapper1", {
          cause: new Error("wrapper2", {
            cause: new Error("wrapper3", {
              cause: new Error(
                "UNIQUE constraint failed: clients.name_normalized",
              ),
            }),
          }),
        }),
      }),
      field: "name",
    },
    {
      label: "6 段目はたどらない",
      error: new Error("outer", {
        cause: new Error("wrapper1", {
          cause: new Error("wrapper2", {
            cause: new Error("wrapper3", {
              cause: new Error("wrapper4", {
                cause: new Error("UNIQUE constraint failed: clients.code"),
              }),
            }),
          }),
        }),
      }),
      field: null,
    },
    {
      label: "未知の列",
      error: new Error("UNIQUE constraint failed: clients.id"),
      field: null,
    },
    {
      label: "似ている列",
      error: new Error("UNIQUE constraint failed: clients.code_x"),
      field: null,
    },
    {
      label: "UNIQUE の節の外の列名",
      error: new Error("insert into clients.code failed"),
      field: null,
    },
    {
      label: "未知の対象と節の外の既知の列",
      error: new Error(
        "insert into clients.code failed: UNIQUE constraint failed: clients.id",
      ),
      field: null,
    },
    {
      label: "最初の未知の制約を優先",
      error: new Error("UNIQUE constraint failed: clients.id", {
        cause: new Error("UNIQUE constraint failed: clients.code"),
      }),
      field: null,
    },
    {
      label: "Error ではない文字列",
      error: "UNIQUE constraint failed: clients.code",
      field: null,
    },
    {
      label: "Error ではないオブジェクト",
      error: { message: "UNIQUE constraint failed: clients.code" },
      field: null,
    },
    { label: "null", error: null, field: null },
  ])(
    "#412 AC-3: duplicateFieldOf は UNIQUE の対象が既知の列と完全に一致するときだけ欄を返す（$label）",
    ({ error, field }) => {
      expect(duplicateFieldOf(error)).toBe(field);
    },
  );
});
