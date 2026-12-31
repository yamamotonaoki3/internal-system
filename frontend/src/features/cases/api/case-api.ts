// API 層：案件の一覧・概要・詳細（#147。EP-5-06〜08。概要の進捗は #149）と、参加者の追加・削除・納期の変更（147-B。EP-5-09・10）、
// 終了・再開（#150。EP-5-11・12）、添付の一覧（#148。EP-5-19）と添付の公開範囲の変更（#148。EP-1-23）の通信はここに書く。
// 共通の apiClient（services/）を使い、応答は Zod で検証する。
import { z } from "zod";
import {
  ATTACHMENT_KINDS,
  PUBLICATION_VISIBILITIES,
  type PublicationVisibility,
} from "../../../../../shared/attachment-rules";
import { apiClient, type ReadFailureMode } from "../../../services/api-client";

export const CASE_LIST_SCOPES = ["joined", "all"] as const;
export const CASE_STATUSES = ["active", "closed"] as const;
export const CASE_AUTO_ROLES = ["global_admin", "department_owner"] as const;

const namedSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isActive: z.boolean(),
});
/** TODO の進捗（削除済みを除く。0件は null）。TODO の一覧の応答（case-todo-api.ts）も同じ形 */
export const todoProgressSchema = z
  .object({ done: z.number().int(), total: z.number().int() })
  .nullable();
const summarySchema = z.object({
  id: z.string().min(1),
  caseNumber: z.string(),
  title: z.string(),
  status: z.enum(CASE_STATUSES),
  client: namedSchema,
  departments: z.array(namedSchema),
  dueDate: z.string().nullable(),
  isParticipant: z.boolean(),
  canManage: z.boolean(),
  participantCount: z.number().int().nullable(),
  canEditDueDate: z.boolean(),
  progress: todoProgressSchema,
  // 有効な参加者だけ値。ほかは null
  lastActivityAt: z.string().nullable(),
  channelId: z.string().min(1).nullable(),
  // アーカイブ中の案件は、中身を読める人（151-d 以降の全体管理者）にだけ true で返る。サーバーが送らないあいだは省略（#151）
  archived: z.boolean().optional(),
});
const pageSchema = z.object({
  items: z.array(summarySchema),
  nextCursor: z.string().nullable(),
});
const detailSchema = summarySchema.extend({
  description: z.string(),
  /** 案件の版（内容の編集の衝突の検知に送る。詳細だけにある） */
  version: z.number().int(),
  channelId: z.string().min(1),
  createdBy: z.string().min(1),
  participants: z.array(
    z.object({
      userId: z.string().min(1),
      displayName: z.string(),
      departmentName: z.string().nullable(),
      isActive: z.boolean(),
      isCreator: z.boolean(),
      autoRole: z.enum(CASE_AUTO_ROLES).nullable(),
      removable: z.boolean(),
    }),
  ),
});

export type CaseListScope = (typeof CASE_LIST_SCOPES)[number];
export type CaseStatus = (typeof CASE_STATUSES)[number];
export type CaseAutoRole = (typeof CASE_AUTO_ROLES)[number];
export type CaseSummary = z.infer<typeof summarySchema>;
export type CasePage = z.infer<typeof pageSchema>;
export type CaseDetail = z.infer<typeof detailSchema>;
export type CaseParticipant = CaseDetail["participants"][number];
export type TodoProgress = z.infer<typeof todoProgressSchema>;

export async function fetchCases(
  scope: CaseListScope,
  status: CaseStatus,
  cursor?: string,
): Promise<CasePage> {
  const response = await apiClient.get("/cases", {
    params: { scope, status, cursor },
  });
  return pageSchema.parse(response.data);
}

async function readCaseSummary(
  caseId: string,
  readFailureMode?: ReadFailureMode,
): Promise<CaseSummary> {
  const response = await apiClient.get(`/cases/${encodeURIComponent(caseId)}`, {
    readFailureMode,
  });
  return summarySchema.parse(response.data);
}

// 引数は案件の ID だけ（Query の文脈・中断の信号を受け取らないため）
export function fetchCaseSummary(caseId: string): Promise<CaseSummary> {
  return readCaseSummary(caseId);
}

/** 守り・見張り・中継の直接の確かめ専用（#391）：覆いの間でも、読み取りの失敗を待たせずに返す（確かめが答えを待って止まらないため） */
export function fetchCaseSummaryForVerification(
  caseId: string,
): Promise<CaseSummary> {
  return readCaseSummary(caseId, "immediate");
}

export async function fetchCaseDetail(caseId: string): Promise<CaseDetail> {
  const response = await apiClient.get(
    `/cases/${encodeURIComponent(caseId)}/detail`,
  );
  return detailSchema.parse(response.data);
}

const addedSchema = z.object({
  caseId: z.string().min(1),
  userId: z.string().min(1),
});
const dueDateChangedSchema = z.object({
  caseId: z.string().min(1),
  dueDate: z.string().nullable(),
});

const participantsPath = (caseId: string) =>
  `/cases/${encodeURIComponent(caseId)}/participants`;

export async function addCaseParticipant(
  caseId: string,
  userId: string,
): Promise<z.infer<typeof addedSchema>> {
  const response = await apiClient.post(participantsPath(caseId), { userId });
  return addedSchema.parse(response.data);
}

/** userId が本人なら退出 */
export async function removeCaseParticipant(
  caseId: string,
  userId: string,
): Promise<void> {
  await apiClient.delete(
    `${participantsPath(caseId)}/${encodeURIComponent(userId)}`,
  );
}

const statusChangedSchema = z.object({
  caseId: z.string().min(1),
  status: z.enum(CASE_STATUSES),
});
export type CaseStatusChanged = z.infer<typeof statusChangedSchema>;

/** 終了（本文なし） */
export async function closeCase(caseId: string): Promise<CaseStatusChanged> {
  const response = await apiClient.post(
    `/cases/${encodeURIComponent(caseId)}/close`,
  );
  return statusChangedSchema.parse(response.data);
}

/** 再開のときの参加者の選び直し。participantIds は確認の画面で見た有効な参加者（選び直さないときは、追加・除外を空にする） */
export type CaseReopenBody = {
  participantIds: string[];
  addUserIds: string[];
  removeUserIds: string[];
};

/** 再開（参加者の選び直しつき） */
export async function reopenCase(
  caseId: string,
  body: CaseReopenBody,
): Promise<CaseStatusChanged> {
  const response = await apiClient.post(
    `/cases/${encodeURIComponent(caseId)}/reopen`,
    body,
  );
  return statusChangedSchema.parse(response.data);
}

/** null は未定に戻す */
/**
 * 案件の内容の編集（EP-5-20）の本文：変える項目だけと、衝突の検知の値（参加者は詳細の version、参加していない管理者は概要で見た expected）
 */
export type CaseEditBody = {
  title?: string;
  description?: string;
  clientId?: string;
  departmentIds?: string[];
} & (
  | { version: number }
  | { expected: { title: string; clientId: string; departmentIds: string[] } }
);

const editedSchema = z.object({
  caseId: z.string().min(1),
  titleFormatted: z.boolean(),
});

export async function editCase(
  caseId: string,
  body: CaseEditBody,
): Promise<z.infer<typeof editedSchema>> {
  const response = await apiClient.patch(
    `/cases/${encodeURIComponent(caseId)}`,
    body,
  );
  return editedSchema.parse(response.data);
}

export async function changeCaseDueDate(
  caseId: string,
  dueDate: string | null,
): Promise<z.infer<typeof dueDateChangedSchema>> {
  const response = await apiClient.patch(
    `/cases/${encodeURIComponent(caseId)}/due-date`,
    { dueDate },
  );
  return dueDateChangedSchema.parse(response.data);
}

const attachmentItemSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  kind: z.enum(ATTACHMENT_KINDS),
  contentType: z.string(),
  size: z.number().int(),
  uploadedAt: z.string(),
  messageId: z.string().min(1),
  threadParentId: z.string().min(1).nullable(),
  uploader: z.object({
    id: z.string().min(1),
    displayName: z.string(),
    isActive: z.boolean(),
  }),
  publicationVisibility: z.enum(PUBLICATION_VISIBILITIES),
  /** 閲覧者が公開範囲を変えられるか（表示の制御だけ。認可はサーバー） */
  canChangeVisibility: z.boolean(),
});
const attachmentPageSchema = z.object({
  items: z.array(attachmentItemSchema),
  nextCursor: z.string().nullable(),
});

export type CaseAttachment = z.infer<typeof attachmentItemSchema>;
export type CaseAttachmentPage = z.infer<typeof attachmentPageSchema>;

export async function fetchCaseAttachments(
  caseId: string,
  cursor?: string,
): Promise<CaseAttachmentPage> {
  const response = await apiClient.get(
    `/cases/${encodeURIComponent(caseId)}/attachments`,
    { params: { cursor } },
  );
  return attachmentPageSchema.parse(response.data);
}

const visibilityChangedSchema = z.object({
  id: z.string().min(1),
  publicationVisibility: z.enum(PUBLICATION_VISIBILITIES),
});

export async function changeAttachmentVisibility(
  attachmentId: string,
  publicationVisibility: PublicationVisibility,
): Promise<z.infer<typeof visibilityChangedSchema>> {
  const response = await apiClient.patch(
    `/attachments/${encodeURIComponent(attachmentId)}`,
    { publicationVisibility },
  );
  return visibilityChangedSchema.parse(response.data);
}

const archivedSchema = z.object({
  id: z.string().min(1),
  archivedAt: z.string().min(1),
});

/** アーカイブ（EP-5-21。#151）。理由は任意（なければ送らない） */
export async function archiveCase(
  caseId: string,
  input: { reason?: string },
): Promise<z.infer<typeof archivedSchema>> {
  const response = await apiClient.post(
    `/cases/${encodeURIComponent(caseId)}/delete`,
    input,
  );
  return archivedSchema.parse(response.data);
}
