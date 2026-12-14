import { z } from "zod";
import { COMPANY_SCOPE } from "../../../constants/channel-scope";
import { apiClient } from "../../../services/api-client";

const folderSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  sortOrder: z.number().int().positive(),
  version: z.number().int().positive(),
});
const channelSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  visibility: z.enum(["public", "private"]),
  purpose: z.enum([
    "normal",
    "department",
    "company_general",
    "announcement",
    "case",
  ]),
  joined: z.boolean(),
});
const pageSchema = z.object({
  items: z.array(folderSchema.extend({ channels: z.array(channelSchema) })),
  unfiledChannels: z.array(channelSchema),
  nextCursor: z.string().nullable(),
  canManage: z.boolean(),
});
const movedSchema = z.object({
  items: z.array(folderSchema.omit({ name: true })),
});
export type ChannelFolder = z.infer<typeof folderSchema>;
export type FolderChannel = z.infer<typeof channelSchema>;
export type ChannelFolderPage = z.infer<typeof pageSchema>;
export type FolderView = "normal" | "manage";
export type MoveDirection = "up" | "down";

function scopePath(scope: string): string {
  return scope === COMPANY_SCOPE
    ? "/company/channel-folders"
    : `/departments/${encodeURIComponent(scope)}/channel-folders`;
}
const folderPath = (id: string) => `/channel-folders/${encodeURIComponent(id)}`;
const itemPath = (folderId: string, channelId: string) =>
  `${folderPath(folderId)}/channels/${encodeURIComponent(channelId)}`;

export async function fetchChannelFolders(
  scope: string,
  view: FolderView,
  cursor?: string,
  signal?: AbortSignal,
): Promise<ChannelFolderPage> {
  const response = await apiClient.get(scopePath(scope), {
    params: { view, cursor },
    signal,
  });
  return pageSchema.parse(response.data);
}
export async function createChannelFolder(
  scope: string,
  input: { name: string },
): Promise<ChannelFolder> {
  return folderSchema.parse(
    (await apiClient.post(scopePath(scope), input)).data,
  );
}
export async function renameChannelFolder(
  folderId: string,
  input: { name: string; version: number },
): Promise<ChannelFolder> {
  return folderSchema.parse(
    (await apiClient.patch(folderPath(folderId), input)).data,
  );
}
export async function deleteChannelFolder(folderId: string): Promise<void> {
  await apiClient.delete(folderPath(folderId));
}
export async function putFolderChannel(
  folderId: string,
  channelId: string,
): Promise<void> {
  await apiClient.put(itemPath(folderId, channelId));
}
export async function removeFolderChannel(
  folderId: string,
  channelId: string,
): Promise<void> {
  await apiClient.delete(itemPath(folderId, channelId));
}
export async function moveChannelFolder(
  folderId: string,
  input: { direction: MoveDirection; version: number },
): Promise<z.infer<typeof movedSchema>> {
  return movedSchema.parse(
    (await apiClient.post(`${folderPath(folderId)}/move`, input)).data,
  );
}
