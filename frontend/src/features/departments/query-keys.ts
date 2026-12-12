export const departmentKeys = {
  all: ["departments"] as const,
  allForUser: (userId: string | undefined) =>
    ["departments", "all", userId] as const,
  list: (cursor?: string) => ["departments", "list", cursor] as const,
  deactivationScope: (userId: string | undefined) =>
    ["departments", "deactivation", userId] as const,
  deactivation: (id: string, userId: string | undefined) =>
    [...departmentKeys.deactivationScope(userId), id] as const,
  ownerCandidates: ["departments", "owner-candidates"] as const,
};
