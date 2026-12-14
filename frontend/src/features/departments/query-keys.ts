export const departmentKeys = {
  all: ["departments"] as const,
  allForUser: (userId: string | undefined) =>
    [...departmentKeys.management(userId), "all"] as const,
  management: (userId: string | undefined) =>
    ["departments", "management", userId] as const,
  list: (userId: string, cursor?: string) =>
    [...departmentKeys.management(userId), "list", cursor] as const,
  deactivation: (id: string, userId: string) =>
    [...departmentKeys.management(userId), "deactivation", id] as const,
  reassignTargets: (id: string, userId: string) =>
    [...departmentKeys.management(userId), "reassignment-targets", id] as const,
  ownerCandidates: (userId: string | undefined) =>
    [...departmentKeys.management(userId), "owner-candidates"] as const,
  managementAccess: (userId: string) =>
    ["departments", "management-access", userId] as const,
  write: (userId: string | undefined) => ["department-write", userId] as const,
};
