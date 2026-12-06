import type { AccountListFilter } from "./account-api";

export const accountKeys = {
  all: ["accounts"] as const,
  list: ["accounts", "list"] as const,
  listOf: (filter: AccountListFilter) => [...accountKeys.list, filter] as const,
  departmentOptions: ["accounts", "department-options"] as const,
};
