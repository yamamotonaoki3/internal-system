import { z } from "zod";
import { apiClient } from "../../services/api-client";

const departmentSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isActive: z.boolean(),
  ownerUserId: z.string().nullable(),
  ownerDisplayName: z.string().nullable(),
  memberCount: z.number().int(),
  version: z.number().int(),
  dedicatedChannelId: z.string().min(1).nullable(),
  announcementChannelId: z.string().min(1).nullable(),
});
const departmentPageSchema = z.object({
  items: z.array(departmentSchema),
  nextCursor: z.string().nullable(),
});
const candidateSchema = z.object({
  id: z.string().min(1),
  displayName: z.string(),
  loginId: z.string().min(1),
  departmentId: z.string().nullable(),
  ownedDepartmentId: z.string().nullable(),
  isGlobalAdmin: z.boolean(),
});
const candidatePageSchema = z.object({
  items: z.array(candidateSchema),
  nextCursor: z.string().nullable(),
});
const createdSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string(),
  ownerUserId: z.string().min(1),
  dedicatedChannelId: z.string().min(1),
  announcementChannelId: z.string().min(1),
  version: z.number().int(),
  createdAt: z.string(),
});
const renamedSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  version: z.number().int(),
  updatedAt: z.string(),
});
const ownerChangedSchema = z.object({
  departmentId: z.string().min(1),
  ownerUserId: z.string().min(1),
  version: z.number().int(),
  updatedAt: z.string(),
});
const deactivationStatusSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isActive: z.boolean(),
  version: z.number().int().positive(),
  memberCount: z.number().int().nonnegative(),
  ownerHandedOver: z.boolean(),
  caseCount: z.number().int().nonnegative(),
  requestCount: z.number().int().nonnegative(),
  canDeactivate: z.boolean(),
});
const deactivatedSchema = z.object({
  id: z.string().min(1),
  isActive: z.literal(false),
  version: z.number().int().positive(),
  updatedAt: z.string(),
});

export type DeactivationStatus = z.infer<typeof deactivationStatusSchema>;
export type DeactivatedDepartment = z.infer<typeof deactivatedSchema>;

export async function fetchDeactivationStatus(
  id: string,
  signal: AbortSignal,
): Promise<DeactivationStatus> {
  const response = await apiClient.get(
    `/admin/departments/${encodeURIComponent(id)}/deactivation`,
    { signal },
  );
  return deactivationStatusSchema.parse(response.data);
}

export async function deactivateDepartment(
  id: string,
  version: number,
  signal: AbortSignal,
): Promise<DeactivatedDepartment> {
  const response = await apiClient.post(
    `/admin/departments/${encodeURIComponent(id)}/deactivate`,
    { version },
    { signal },
  );
  return deactivatedSchema.parse(response.data);
}

const reassignmentTargetSchema = z.object({
  kind: z.enum(["case", "case_request"]),
  id: z.string().min(1),
  title: z.string(),
  caseNumber: z.string().nullable(),
  status: z.enum(["active", "closed", "pending"]),
  departments: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      isActive: z.boolean(),
    }),
  ),
});
const reassignmentTargetsSchema = z.object({
  items: z.array(reassignmentTargetSchema),
  nextCursor: z.string().nullable(),
  targetToken: z.string().regex(/^[0-9a-f]{64}$/),
});
const count = z.number().int().nonnegative();
const reassignedSchema = z.object({
  departmentId: z.string().min(1),
  version: z.number().int().positive(),
  updatedAt: z.string(),
  caseCount: count,
  requestCount: count,
  caseJoinCount: count,
  notifiedRequestCount: count,
});

export type ReassignmentTarget = z.infer<typeof reassignmentTargetSchema>;
export type ReassignmentTargetPage = z.infer<typeof reassignmentTargetsSchema>;
export type ReassignedDepartment = z.infer<typeof reassignedSchema>;
export type ReassignmentChoice = Pick<ReassignmentTarget, "kind" | "id"> & {
  toDepartmentId: string;
};
export type ReassignInput = {
  toDepartmentId: string;
  version: number;
  expectedCaseCount: number;
  expectedRequestCount: number;
  targetToken: string;
  overrides: ReassignmentChoice[];
};

export async function fetchReassignmentTargets(
  id: string,
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<ReassignmentTargetPage> {
  const response = await apiClient.get(
    `/admin/departments/${encodeURIComponent(id)}/reassignment-targets`,
    { params: { cursor }, signal },
  );
  return reassignmentTargetsSchema.parse(response.data);
}

export async function reassignDepartment(
  id: string,
  input: ReassignInput,
  signal: AbortSignal,
): Promise<ReassignedDepartment> {
  const response = await apiClient.post(
    `/admin/departments/${encodeURIComponent(id)}/reassign`,
    input,
    { signal },
  );
  return reassignedSchema.parse(response.data);
}

export type Department = z.infer<typeof departmentSchema>;
export type DepartmentPage = z.infer<typeof departmentPageSchema>;
export type OwnerCandidate = z.infer<typeof candidateSchema>;
export type OwnerAssignment = {
  ownerUserId: string;
  previousDepartmentSuccessorUserId?: string;
};

// 一度に読み込む候補の上限ページ数（社員が極端に多いときに無限に読み込まないための保険）
const MAX_CANDIDATE_PAGES = 40;

export async function fetchDepartments(
  cursor: string | undefined,
  signal: AbortSignal,
): Promise<DepartmentPage> {
  const response = await apiClient.get("/admin/departments", {
    params: { cursor },
    signal,
  });
  return departmentPageSchema.parse(response.data);
}

/** オーナー候補（有効な社員）を、最後のページまで読み込む。選択欄に全員を出すため */
export async function fetchOwnerCandidates(
  signal: AbortSignal,
): Promise<OwnerCandidate[]> {
  const candidates: OwnerCandidate[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_CANDIDATE_PAGES; page += 1) {
    const response = await apiClient.get(
      "/admin/departments/owner-candidates",
      {
        params: { cursor },
        signal,
      },
    );
    const parsed = candidatePageSchema.parse(response.data);
    candidates.push(...parsed.items);
    if (parsed.nextCursor === null) return candidates;
    cursor = parsed.nextCursor;
  }
  throw new Error("オーナー候補が多すぎるため、すべて読み込めませんでした");
}

export async function createDepartment(
  input: { name: string; description: string } & Partial<OwnerAssignment>,
  signal?: AbortSignal,
) {
  const response = await apiClient.post("/departments", input, { signal });
  return createdSchema.parse(response.data);
}

export async function renameDepartment(
  id: string,
  input: { name: string; version: number },
  signal?: AbortSignal,
) {
  const response = await apiClient.patch(
    `/admin/departments/${encodeURIComponent(id)}`,
    input,
    { signal },
  );
  return renamedSchema.parse(response.data);
}

export async function changeDepartmentOwner(
  id: string,
  input: OwnerAssignment & {
    version: number;
    expectedOwnerDepartmentId?: string | null;
    expectedOwnerIsGlobalAdmin?: boolean;
  },
  signal?: AbortSignal,
) {
  const response = await apiClient.put(
    `/departments/${encodeURIComponent(id)}/owner`,
    input,
    { signal },
  );
  return ownerChangedSchema.parse(response.data);
}
