import { z } from "zod";
import { ULID_PATTERN } from "./ulid-rules";

export const PERSONAL_TARGET_TYPES = [
  "channel",
  "file",
  "message",
  "case",
  "dm",
] as const;
export const PERSONAL_SOURCE_STATUSES = [
  "available",
  "deleted",
  "inaccessible",
  "archived",
] as const;
export const PERSONAL_UNFILED = "none";

export type PersonalTargetType = (typeof PERSONAL_TARGET_TYPES)[number];

const id = z.string().regex(ULID_PATTERN);
const roomKind = z.enum(["channel", "direct", "case"]);
const roomDisplay = z.object({ roomName: z.string(), roomKind });
const messageDestination = z.object({
  roomId: id,
  roomKind,
  messageId: id,
  parentMessageId: id.nullable(),
});

const personalItemBase = z.object({
  itemId: id,
  targetId: id,
  folderId: id.nullable(),
  registeredAt: z.iso.datetime(),
});
const availablePersonalItem = personalItemBase.extend({
  sourceStatus: z.literal("available"),
});
const availableTarget = z.discriminatedUnion("targetType", [
  availablePersonalItem.extend({
    targetType: z.literal("channel"),
    display: z.object({
      name: z.string(),
      visibility: z.enum(["public", "private"]),
    }),
    destination: z.object({ channelId: id }),
  }),
  availablePersonalItem.extend({
    targetType: z.literal("dm"),
    display: z.object({
      partnerDisplayName: z.string(),
      partnerRetired: z.boolean(),
    }),
    destination: z.object({ roomId: id }),
  }),
  availablePersonalItem.extend({
    targetType: z.literal("case"),
    display: z.object({ caseNumber: z.string(), title: z.string() }),
    destination: z.object({ caseId: id }),
  }),
  availablePersonalItem.extend({
    targetType: z.literal("message"),
    display: roomDisplay.extend({
      authorDisplayName: z.string(),
      createdAt: z.iso.datetime(),
      isReply: z.boolean(),
      excerpt: z.string(),
      hasBody: z.boolean(),
      hasAttachments: z.boolean(),
    }),
    destination: messageDestination,
  }),
  availablePersonalItem.extend({
    targetType: z.literal("file"),
    display: roomDisplay.extend({ name: z.string() }),
    destination: messageDestination.extend({ attachmentId: id }),
  }),
]);

export const personalItemSchema = z.union([
  availableTarget,
  personalItemBase.extend({
    targetType: z.enum(PERSONAL_TARGET_TYPES),
    sourceStatus: z.enum(PERSONAL_SOURCE_STATUSES).exclude(["available"]),
    display: z.null(),
    destination: z.null(),
  }),
]);

export type PersonalItem = z.infer<typeof personalItemSchema>;
export type PersonalDestination = NonNullable<PersonalItem["destination"]>;
