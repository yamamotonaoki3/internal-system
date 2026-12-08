import { expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

it("#127 AC-1・AC-3: 再発行の入出力とエラーを OpenAPI に記録する", () => {
  const path = "/api/admin/accounts/{id}/password-reissue";
  expect(spec.paths).toHaveProperty([path, "post"]);
  const operation = spec.paths[path].post;
  expect(operation).toMatchObject({ operationId: "reissueAccountPassword" });
  expect(operation).not.toHaveProperty("requestBody");
  const { responses } = operation;
  expect(Object.keys(responses).sort()).toEqual([
    "200",
    "401",
    "403",
    "404",
    "409",
    "422",
    "503",
  ]);
  const success = responses["200"];
  expect(success.headers["Cache-Control"].schema.const).toBe("no-store");
  const { schema } = success.content["application/json"];
  expect(Object.keys(schema.properties).sort()).toEqual([
    "id",
    "initialPassword",
  ]);
  expect([...schema.required].sort()).toEqual(["id", "initialPassword"]);
  expect(schema.additionalProperties).toBe(false);
  expect(responses["401"].description).toContain("失効");
  for (const code of ["REAUTH_REQUIRED", "PASSWORD_CHANGE_REQUIRED"]) {
    expect(responses["403"].description).toContain(code);
  }
  for (const reason of [
    "inactive",
    "target_changed",
    "SESSION_USER_MISMATCH",
  ]) {
    expect(responses["409"].description).toContain(reason);
  }
});
