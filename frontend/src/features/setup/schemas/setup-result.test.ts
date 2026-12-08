import { expect, it } from "vitest";
import { readSetupRegistered } from "./setup-result";

const loginId = "testuser_469_setup";
const initialPassword = "FAKE_SECRET_FOR_TEST_469_SETUP";

it("#469 AC-4 T-H2: 登録応答から表示に使う二つの項目だけを返す", () => {
  expect(
    readSetupRegistered({
      user: { loginId, displayName: "testuser_469_name" },
      initialPassword,
      setupToken: "FAKE_SECRET_FOR_TEST_469_TOKEN",
    }),
  ).toEqual({ loginId, initialPassword });
});

it.each([
  { response: { initialPassword } },
  { response: { user: {}, initialPassword } },
  { response: { user: { loginId: "" }, initialPassword } },
  { response: { user: { loginId: 1 }, initialPassword } },
  { response: { user: { loginId } } },
  { response: { user: { loginId }, initialPassword: "" } },
  { response: { user: { loginId }, initialPassword: 1 } },
  { response: null },
  { response: [] },
])("#469 AC-4 T-H2: 不正な登録応答 %# を受け入れない", ({ response }) => {
  expect(readSetupRegistered(response)).toBeNull();
});
