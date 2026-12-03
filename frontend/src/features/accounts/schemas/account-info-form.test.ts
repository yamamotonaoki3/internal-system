import { expect, it } from "vitest";
import {
  accountInfoFormSchema,
  buildAccountInfoChanges,
} from "./account-info-form";

const initial = {
  email: "testuser_info_current@example.com",
  jobTitle: "現在の役職",
  extension: "123",
};
const value = { ...initial, emailConfirmed: false };
const emailAt254 = `${"a".repeat(242)}@example.com`;

it.each([
  [{ email: emailAt254, emailConfirmed: true }],
  [{ jobTitle: "役".repeat(30), extension: "1234-56789" }],
  [{ jobTitle: "", extension: "" }],
])(
  "#221 AC-1b・AC-1c T-25: 上限または空の任意項目を許可する (%j)",
  (changes) => {
    expect(
      accountInfoFormSchema(initial.email).safeParse({ ...value, ...changes })
        .success,
    ).toBe(true);
  },
);

it.each([
  [{ email: `a${emailAt254}`, emailConfirmed: true }, "email"],
  [{ email: "testuser_info_invalid", emailConfirmed: true }, "email"],
  [{ email: "" }, "email"],
  [{ jobTitle: "役".repeat(31) }, "jobTitle"],
  [{ jobTitle: "役職\t" }, "jobTitle"],
  [{ extension: "12345-67890" }, "extension"],
  [{ extension: "０１" }, "extension"],
  [{ email: "testuser_info_change@example.com" }, "emailConfirmed"],
] as const)(
  "#221 AC-1b・AC-1c T-25・T-26: 不正な値は該当の項目を指す (%j)",
  (changes, field) => {
    const result = accountInfoFormSchema(initial.email).safeParse({
      ...value,
      ...changes,
    });
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: [field] }),
    );
  },
);

it("#221 AC-1 T-27・T-28: 変更が無ければ空、空にした項目は null にする", () => {
  expect(buildAccountInfoChanges(value, initial)).toEqual({});
  expect(
    buildAccountInfoChanges({ ...value, extension: "", jobTitle: "" }, initial),
  ).toEqual({ extension: null, jobTitle: null });
  expect(
    buildAccountInfoChanges(
      { ...value, jobTitle: "新しい役職", emailConfirmed: true },
      initial,
    ),
  ).toEqual({ jobTitle: "新しい役職" });
});

it("#221 AC-1b T-28: 大文字・小文字だけの差もメールの変更として送る", () => {
  const email = "TestUser_Info_Current@example.com";
  expect(
    buildAccountInfoChanges({ ...value, email, emailConfirmed: true }, initial),
  ).toEqual({ email, emailConfirmed: true });
});
