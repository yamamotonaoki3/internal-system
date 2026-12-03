export const departmentKeys = {
  all: ["departments"] as const,
  allForUser: (userId: string | undefined) =>
    ["departments", "all", userId] as const,
  list: (cursor?: string) => ["departments", "list", cursor] as const,
  ownerCandidates: ["departments", "owner-candidates"] as const,
};
