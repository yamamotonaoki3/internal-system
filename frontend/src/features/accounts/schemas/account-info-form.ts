import { z } from "zod";
import type { AccountInfoRequest, AccountListItem } from "../account-api";
import {
  emailFormField,
  extensionFormField,
  jobTitleFormField,
} from "./account-form";

export const accountInfoFormSchema = (initialEmail: string) =>
  z
    .object({
      email: emailFormField,
      emailConfirmed: z.boolean(),
      extension: extensionFormField,
      jobTitle: jobTitleFormField,
    })
    .refine(
      ({ email, emailConfirmed }) => email === initialEmail || emailConfirmed,
      {
        path: ["emailConfirmed"],
        message: "メールアドレスが会社発行のものか、確認してください",
      },
    );

export type AccountInfoFormValues = z.infer<
  ReturnType<typeof accountInfoFormSchema>
>;

export function buildAccountInfoChanges(
  values: AccountInfoFormValues,
  initial: Pick<AccountListItem, "email" | "extension" | "jobTitle">,
): AccountInfoRequest {
  const jobTitle = values.jobTitle || null;
  const extension = values.extension || null;
  const { email } = values;
  return {
    ...(jobTitle === initial.jobTitle ? {} : { jobTitle }),
    ...(extension === initial.extension ? {} : { extension }),
    ...(email === initial.email ? {} : { email, emailConfirmed: true }),
  };
}
