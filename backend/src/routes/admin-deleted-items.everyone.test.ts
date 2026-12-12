import { afterEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import { cleanupChannelManageScenario } from "../../test/channel-manage-fixtures";
import { insertDepartment } from "../../test/role-fixtures";
import { insertModifyUser } from "../../test/message-modify-fixtures";

const PATH = "/api/admin/deleted-items";

afterEach(cleanupChannelManageScenario);

it("#499 2-6 AC-6（AC-1）: 一般社員の空の一覧を no-store 付きの 200 で返す", async () => {
  const dept = await insertDepartment("499b 結合");
  const user = await insertModifyUser("testuser_499b_empty", dept);
  const response = await apiRequest("GET", PATH, { token: user.token });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ items: [], nextCursor: null });
});

it("#499 2-6 AC-6（AC-1）: 入力が不正でも、未ログインならまず 401 を返す", async () => {
  const response = await apiRequest("GET", `${PATH}?type=case&unknown=1`, {
    token: null,
  });
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: "UNAUTHENTICATED" });
});
