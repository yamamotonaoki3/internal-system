// API 層：認証の通信はここに書く。共通の apiClient（services/）を使う（C-46）。
import { apiClient, type ReadFailureMode } from "../../../services/api-client";
import { z } from "zod";

/** セッションの取得のパス（baseURL を除く）。409 の後の確かめの要求の見分けも、これを使う */
export const SESSION_PATH = "/auth/session";

export type SessionInfo = {
  user: { id: string; displayName: string; loginId: string };
  mustChangePassword: boolean;
  reauthenticatedAt: string | null;
  permissions?: (
    | "perm.client.manage"
    | "perm.account.create"
    | "perm.workspace.create"
    | "perm.channel.request.approve.owner"
    | "perm.workspace.manage"
    | "perm.case.request.approve"
    | "perm.audit_log.view"
    | "perm.channel.edit"
    | "perm.channel.delete"
    | "perm.channel.folder.manage"
    | "perm.announcement.edit_delete"
  )[];
};

export type LoginRequest = { loginId: string; password: string };
export type PasswordChangeRequest = {
  currentPassword: string;
  newPassword: string;
};
export type ReauthenticateRequest = { password: string };
export type ReauthenticateResponse = { reauthenticatedAt: string };

const reauthenticatedAtSchema = z.iso.datetime();
const sessionInfoSchema = z.object({
  user: z.object({
    id: z.string(),
    displayName: z.string(),
    loginId: z.string(),
  }),
  mustChangePassword: z.boolean(),
  reauthenticatedAt: reauthenticatedAtSchema.nullable(),
});
const sessionWithPermissionsSchema = sessionInfoSchema.extend({
  permissions: z.array(
    z.enum([
      "perm.client.manage",
      "perm.account.create",
      "perm.workspace.create",
      "perm.channel.request.approve.owner",
      "perm.workspace.manage",
      "perm.case.request.approve",
      "perm.audit_log.view",
      "perm.channel.edit",
      "perm.channel.delete",
      "perm.channel.folder.manage",
      "perm.announcement.edit_delete",
    ]),
  ),
});
const reauthenticateResponseSchema = z.object({
  reauthenticatedAt: reauthenticatedAtSchema,
});

async function readSession(
  readFailureMode?: ReadFailureMode,
): Promise<SessionInfo> {
  const response = await apiClient.get<SessionInfo>(SESSION_PATH, {
    readFailureMode,
  });
  return sessionWithPermissionsSchema.parse(response.data);
}

// 引数を取らない（Query の queryFn にそのまま渡されても、Query の文脈・中断の信号を読まないため）
export function fetchSession(): Promise<SessionInfo> {
  return readSession();
}

/** 復元の守りの直接の確かめ専用（#391）：覆いの間でも、読み取りの失敗を待たせずに返す（守りが自分の確かめの答えを待って止まらないため） */
export function fetchSessionForVerification(): Promise<SessionInfo> {
  return readSession("immediate");
}

export async function login(input: LoginRequest): Promise<SessionInfo> {
  const response = await apiClient.post<SessionInfo>("/auth/login", input);
  return sessionInfoSchema.parse(response.data);
}

export async function logout(): Promise<void> {
  await apiClient.post("/auth/logout");
}

export async function changePassword(
  input: PasswordChangeRequest,
): Promise<SessionInfo> {
  const response = await apiClient.put<SessionInfo>("/me/password", input);
  return sessionInfoSchema.parse(response.data);
}

export async function reauthenticate(
  input: ReauthenticateRequest,
): Promise<ReauthenticateResponse> {
  const response = await apiClient.post<ReauthenticateResponse>(
    "/auth/reauthenticate",
    input,
  );
  return reauthenticateResponseSchema.parse(response.data);
}
