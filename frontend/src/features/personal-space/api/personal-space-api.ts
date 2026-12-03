import { z } from "zod";
import {
  PERSONAL_TARGET_TYPES,
  personalItemSchema,
  type PersonalTargetType,
} from "../../../../../shared/personal-space-rules";
import { ULID_PATTERN } from "../../../../../shared/ulid-rules";
import { apiClient } from "../../../services/api-client";

const folders = "/me/personal-folders";
const items = "/me/personal-items";
const id = z.string().regex(ULID_PATTERN);
const folderSchema = z.object({ id, name: z.string() });
const folderListSchema = z.object({
  items: z.array(
    folderSchema.extend({ itemCount: z.number().int().nonnegative() }),
  ),
  nextCursor: z.string().nullable(),
  unfiledItemCount: z.number().int().nonnegative().nullable(),
});
const itemListSchema = z.object({
  items: z.array(personalItemSchema),
  nextCursor: z.string().nullable(),
});
const itemReference = z.object({ itemId: id, folderId: id.nullable() });
const registerSchema = itemReference.extend({
  targetType: z.enum(PERSONAL_TARGET_TYPES),
  targetId: id,
  alreadyRegistered: z.boolean(),
});

export type PersonalFolder = z.infer<typeof folderListSchema>["items"][number];
export type Registration = { targetType: PersonalTargetType; targetId: string };

export async function fetchPersonalFolders(
  cursor: string | undefined,
  signal: AbortSignal,
) {
  return folderListSchema.parse(
    (await apiClient.get(folders, { params: { cursor }, signal })).data,
  );
}

export async function fetchPersonalItems(
  folder: string,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  return itemListSchema.parse(
    (await apiClient.get(items, { params: { folder, cursor }, signal })).data,
  );
}

export async function registerPersonalItem(input: Registration) {
  return registerSchema.parse((await apiClient.post(items, input)).data);
}

export type ManagementAction =
  | { type: "create"; name: string }
  | { type: "rename"; id: string; name: string }
  | { type: "deleteFolder"; id: string }
  | { type: "move"; id: string; folderId: string | null }
  | { type: "deleteItem"; id: string };

export async function managePersonalSpace(
  action: ManagementAction,
): Promise<void> {
  switch (action.type) {
    case "create":
      folderSchema.parse(
        (await apiClient.post(folders, { name: action.name })).data,
      );
      break;
    case "rename":
      folderSchema.parse(
        (
          await apiClient.patch(`${folders}/${encodeURIComponent(action.id)}`, {
            name: action.name,
          })
        ).data,
      );
      break;
    case "deleteFolder":
      await apiClient.delete(`${folders}/${encodeURIComponent(action.id)}`);
      break;
    case "move":
      itemReference.parse(
        (
          await apiClient.patch(`${items}/${encodeURIComponent(action.id)}`, {
            folderId: action.folderId,
          })
        ).data,
      );
      break;
    case "deleteItem":
      await apiClient.delete(`${items}/${encodeURIComponent(action.id)}`);
      break;
  }
}
