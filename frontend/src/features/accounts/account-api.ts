// アカウント管理の通信には共通の apiClient（services/）を使う（C-46）。
import { z } from "zod";
import type { AccountListState } from "../../../../shared/account-rules";
import { ULID_PATTERN } from "../../../../shared/ulid-rules";
import { apiClient } from "../../services/api-client";

const departmentOptionSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});
const departmentOptionsSchema = z.object({
  items: z.array(departmentOptionSchema),
});
const accountSchema = z.object({
  id: z.string().min(1),
  loginId: z.string(),
  displayName: z.string(),
  department: departmentOptionSchema.nullable(),
  email: z.string(),
  extension: z.string().nullable(),
  jobTitle: z.string().nullable(),
  active: z.boolean(),
  mustChangePassword: z.boolean(),
  createdAt: z.string(),
});
const accountPageSchema = z.object({
  items: z.array(accountSchema),
  nextCursor: z.string().nullable(),
});
const createdSchema = z.object({
  id: z.string().min(1),
  loginId: z.string(),
  displayName: z.string(),
  departmentId: z.string(),
  mustChangePassword: z.boolean(),
  createdAt: z.string(),
  initialPassword: z.string().min(1),
});

export type DepartmentOption = z.infer<typeof departmentOptionSchema>;
export type AccountListItem = z.infer<typeof accountSchema>;
export type AccountPage = z.infer<typeof accountPageSchema>;
export type AccountCreated = z.infer<typeof createdSchema>;

export type AccountListFilter = {
  q?: string;
  department?: string;
  state: AccountListState;
};

export type AccountCreateRequest = {
  loginId: string;
  legalName: string;
  displayName: string;
  email: string;
  emailConfirmed: true;
  departmentId: string;
  extension?: string;
  jobTitle?: string;
};

export type AccountInfoRequest = {
  email?: string;
  emailConfirmed?: true;
  extension?: string | null;
  jobTitle?: string | null;
};

export async function updateAccountInfo(
  id: string,
  input: AccountInfoRequest,
): Promise<void> {
  await apiClient.patch(`/admin/accounts/${encodeURIComponent(id)}`, input);
}

export async function fetchDepartmentOptions(): Promise<DepartmentOption[]> {
  const response = await apiClient.get("/admin/accounts/department-options");
  return departmentOptionsSchema.parse(response.data).items;
}

export async function fetchAdminAccounts(
  filter: AccountListFilter,
  cursor?: string,
  signal?: AbortSignal,
): Promise<AccountPage> {
  const response = await apiClient.get("/admin/accounts", {
    params: { ...filter, cursor },
    signal,
  });
  return accountPageSchema.parse(response.data);
}

// 初期パスワードを含む応答を返す。TanStack Query の useMutation には載せない
// （MutationCache に応答と入力が残るため）。呼び出し側が、画面の中だけで扱う。
export async function submitAccount(
  input: AccountCreateRequest,
): Promise<AccountCreated> {
  const response = await apiClient.post("/admin/accounts", input);
  return createdSchema.parse(response.data);
}

const oneTimePasswordResponseSchema = z.object({
  id: z.string().min(1),
  initialPassword: z.string().min(1),
});
const passwordReissueResponseSchema = z
  .object({
    id: z.string().regex(ULID_PATTERN),
    initialPassword: z.string().min(1),
  })
  .strict();

export type AccountReactivated = z.infer<typeof oneTimePasswordResponseSchema>;
export type AccountPasswordReissued = z.infer<
  typeof passwordReissueResponseSchema
>;

export async function deactivateAccount(id: string): Promise<void> {
  await apiClient.post(`/admin/accounts/${encodeURIComponent(id)}/deactivate`);
}

// 一時パスワードを含む応答を返す。submitAccount と同じく useMutation には載せない（MutationCache に残るため）
export async function reactivateAccount(
  id: string,
  input: { departmentId: string },
): Promise<AccountReactivated> {
  const response = await apiClient.post(
    `/admin/accounts/${encodeURIComponent(id)}/reactivate`,
    input,
  );
  return oneTimePasswordResponseSchema.parse(response.data);
}

export async function reissueAccountPassword(
  id: string,
): Promise<AccountPasswordReissued> {
  const response = await apiClient.post(
    `/admin/accounts/${encodeURIComponent(id)}/password-reissue`,
  );
  const parsed = passwordReissueResponseSchema.safeParse(response.data);
  if (!parsed.success || parsed.data.id !== id) {
    throw new Error("パスワード再発行の成功応答が不正です");
  }
  return parsed.data;
}

export async function transferAccount(
  id: string,
  input: { departmentId: string },
): Promise<void> {
  await apiClient.post(
    `/admin/accounts/${encodeURIComponent(id)}/transfer`,
    input,
  );
}
