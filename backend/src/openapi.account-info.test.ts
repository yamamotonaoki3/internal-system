import { expect, it } from "vitest";
import spec from "../../docs/api/openapi.json";

const paths: Readonly<Record<string, unknown>> = spec.paths;

it("#221 AC-1 T-34: 社員情報変更の入力・応答と再認証およびセッションの競合を定義する", () => {
  const path = paths["/api/admin/accounts/{id}"];
  expect(path).toMatchObject({
    patch: {
      operationId: "updateAccountInfo",
      responses: {
        "204": expect.any(Object),
        "401": expect.any(Object),
        "403": expect.any(Object),
        "404": expect.any(Object),
        "409": expect.any(Object),
        "422": expect.any(Object),
      },
    },
  });
  const { patch } = path as { patch: { responses: Record<string, unknown> } };
  expect(patch.responses["204"]).not.toHaveProperty("content");
  expect(JSON.stringify(patch.responses["403"])).toContain("REAUTH_REQUIRED");
  const conflict = JSON.stringify(patch.responses["409"]);
  for (const reason of ["SESSION_USER_MISMATCH", "inactive", "email_taken"])
    expect(conflict).toContain(reason);
});

it("#221 AC-2 T-35: 監査の検索と結果に社員情報変更の操作を定義する", () => {
  expect(
    spec.components.schemas.AuditLogSearch.properties.action.enum,
  ).toContain("account.info_change");
  expect(spec.components.schemas.AuditLogItem.properties.action.enum).toContain(
    "account.info_change",
  );
});
