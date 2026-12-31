// Service：チャンネルのメッセージの一覧・投稿の業務ルール（#201）。HTTP も DB のライブラリも知らない。
// 判定の順（この順を変えない）：
//   ① 部屋の資格（閲覧は canReadChannel、書き込みは canViewChannel）。非公開の未参加や不存在は同じ 404。
//   → ② 投稿は参加者か（使用中の公開チャンネルでも未参加での投稿は 403）
//   → ③ 案件の書き込み権限と進行中かを確認 → ④ お知らせ専用への投稿は権限（perm.announcement.post。拒否は authorize が監査に残す）
//   → ⑤ チャンネルの部署が無効なら 409（通常の投稿・添付のアップロード）
//   DM の部屋（#136）：当事者か（違えば 404。文言はチャンネルと同じ）
//   → 権限（一覧は perm.dm.message.view、投稿は perm.dm.message.send。拒否は 403）→（投稿だけ）相手が無効なら 409。一覧は相手が無効でも読める。
//   ※ 本文の形の検証（422）は Controller が先に行う。ただし編集の本文の空（#270・C-205）は、①〜⑤の後に edit が見える添付の件数で判定する。
//   本文なしは DB に目印で保存する（db/message-body.ts の toStoredBody。応答は fromStoredBody で空文字）。
// 返信（#137。EP-1-07・EP-1-08）：親を ID で引き、部屋の判定は親の部屋で行う。
//   postReply の判定の順（この順を変えない）：① 親が存在して見えるか（404）→ ② 親が返信でないか（404）→ ③ チャンネルで参加しているか（403）
//   → ④ perm.message.reply（R-30。拒否は authorize が監査に記録する）→ ⑤ 親が削除済みか（409。C-59）→ ⑥ 部屋の状態（部署が無効・DM の相手が無効は 409）→ ⑦ 条件付きの INSERT。
//   お知らせ専用の投稿権限は問わない（U-6）。listReplies は親の部屋の閲覧資格を確かめ、返信できない理由 replyBlockedReason を添える。
// リアクション（#138。EP-1-12・EP-1-13）：requireReactable の判定の順（この順を変えない）
//   ① メッセージがあり部屋が見えるか（DM は perm.dm.message.view、チャンネルは canViewChannel。見えなければ 404）→ ② 参加していない公開チャンネルは 403
//   → ③ perm.reaction.manage.own（拒否は authorize が監査に記録する）→ ④ 削除済みは 409 → ⑤ 部署が無効・DM の相手が無効は 409 → ⑥ 条件付きの書き込み。
//   親の投稿にも返信にも同じ判定を使う（返信は、親が削除済みでも付けられる）。お知らせ専用の投稿権限は問わない。
//   ⑥が 0 行のときは、①〜⑤をやり直して拒否の理由があればその応答にする。理由がなければ、今の状態で分ける（writeReaction）。
// 添付（#140）：投稿・返信と同じ batch で attachmentIds を結び付ける。既存の判定の後、結び付けが合わなければ読み直して分ける：
//   他人の・別の部屋の・別の文脈の・存在しない添付 → 404 → 使用済み → 409 → 合計の超過 → 422（それ以外は状態が変わった 409）。
//   アップロードの入口（services/attachment.service.ts）は、requirePostable・requireReplyable をそのまま使う。
// 案件専用チャンネル（案件の部屋。#148）：既存の資格の判定（非参加者は 404）の後に、読みは perm.case.view、書き込み（リアクション・添付のアップロードを含む）は
//   perm.case.post を判定し（拒否は 403）、書き込みは案件が終了中なら 409（部署の判定の前。拒否は logger.audit に reason case_closed で残し、本文は入れない）。
//   書き込みの SQL にも「案件が進行中」の条件（db/case-room.sql.ts の caseRoomOpen）があり、確認の後に終了した場合は 0 行の読み直しでこの 409 になる。
// 書き込みは条件付きの INSERT 1文。挿入できなかった（0 行）ときは、原因を読み直して分ける：
//   状態が崩れた → 404／403／409、IDが部屋の最大以下 → 最大より大きいIDで作り直して再試行（上限あり。超えたら 503）。
import { AttachmentBindError } from "../db/attachment.repository";
import {
  AnnouncementDeletePreconditionError,
  withMessages,
  type MessageRepository,
} from "../db/message.repository";
import {
  DecisionShareReceiptConflictError,
  type DecisionShareInsert,
} from "../db/decision-share-receipt.sql";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { AppError, CHANNEL_DELETED_MESSAGE } from "../lib/app-error";
import { canReadChannel, canViewChannel } from "../lib/channel-rules";
import { createLogger } from "../lib/logger/logger";
import { newUlid, ulidAfter } from "../lib/ulid";
import {
  isBlankMessageBody,
  MESSAGE_BODY_REQUIRED_MESSAGE,
  messageContentMaybeBlankSchema,
  REPLY_BLOCKED_REASONS,
  type Mention,
} from "../../../shared/message-rules";
import { fromStoredBody, toStoredBody } from "../db/message-body";
import { MAX_ATTACHMENT_TOTAL_BYTES } from "../../../shared/attachment-rules";
import { announcementDeleteReasonSchema } from "../../../shared/announcement-rules";
import {
  MAX_REACTION_TYPES,
  type ReactionKind,
} from "../../../shared/reaction-rules";
import type { Reaction } from "../db/message-reactions.sql";
import { createAppAuthorizer } from "./authorizer";
import { purgeAttachmentsOfMessage } from "./attachment-purge";
import { assertRecentReauth } from "./credentials.service";
import type { CursorPayload } from "../lib/cursor";

export type MessageActor = {
  userId: string;
  traceId: string;
  /** 削除だけが使う（編集は再認証を求めない） */
  reauthenticatedAt?: string | null;
};

export type MessageListQuery =
  { after: string; limit: number } | { cursor?: CursorPayload; limit: number };

export type MessageCreated = { id: string; roomId: string; createdAt: string };

export type ReplyCreated = MessageCreated & { parentMessageId: string };

/** IDの作り直しの上限（最初の1回に加えて） */
const MAX_ID_RETRIES = 3;

const BUSY_MESSAGE = "混み合っています。しばらくしてからもう一度お試しください";
/** 決定共有の同じ番号で、部屋か本文が違う（#564）。先行の投稿の情報は含めない */
const DECISION_SHARE_CONFLICT_MESSAGE =
  "この共有は受け付けられませんでした。確認画面を開き直してから、もう一度共有してください";

/** 決定共有の本文の要約（#564）。初回に受け付けた本文と照合するため、SHA-256 の16進で残す（本文そのものは受付に持たない） */
async function decisionShareDigest(body: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(body),
  );
  return [...new Uint8Array(hash)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const NOT_FOUND_MESSAGE = "チャンネルが見つかりません";

const REACTION_LIMIT_MESSAGE = `リアクションは${MAX_REACTION_TYPES}種類までです`;
const REACTION_CONFLICT_MESSAGE = "状態が変わりました。もう一度お試しください";
const STATE_CHANGED_MESSAGE =
  "状態が変わったため、操作できませんでした。読み込み直してからお試しください";
const INACTIVE_DEPARTMENT_POST_MESSAGES = {
  post: "部署が無効になっているため、投稿できません",
  upload: "部署が無効になっているため、添付できません",
} as const;
export type ReactionsResult = { messageId: string; reactions: Reaction[] };

type Dependencies = {
  authorizer: Pick<ReturnType<typeof createAppAuthorizer>, "authorize"> &
    Partial<Pick<ReturnType<typeof createAppAuthorizer>, "can">>;
  now?: () => Date;
  /** メッセージの削除が成功した後に、その添付の実体の削除を1回試す（#270。省略時は何もしない） */
  purgeAttachmentsOf?: (messageId: string) => Promise<void>;
};

export type MessageEdited = {
  id: string;
  body: string;
  editedAt: string;
  mentions: Mention[];
};

type ModifyOperation = "edit" | "delete";

/** 終了した案件の部屋への書き込みの 409 の文言（操作ごと。#148） */
const CASE_CLOSED_MESSAGES = {
  post: "終了した案件には投稿できません",
  modify: "終了した案件のメッセージは変更できません",
  reaction: "終了した案件にはリアクションできません",
  upload: "終了した案件には添付できません",
} as const;

/** 部屋への書き込みの種類（終了した案件の 409 の文言を選ぶ） */
export type RoomWriteKind = "post" | "upload";

const MODIFY_PERMISSION = {
  edit: "perm.message.edit.own",
  delete: "perm.message.delete.own",
} as const;

export function withMessageService<T>(
  env: Env,
  actor: MessageActor,
  run: (service: ReturnType<typeof createMessageService>) => Promise<T>,
): Promise<T> {
  const logger = createLogger({ traceId: actor.traceId, userId: actor.userId });
  return withMessages(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(
        createMessageService(repository, {
          authorizer: createAppAuthorizer(roles, { logger }),
          purgeAttachmentsOf: (messageId) =>
            purgeAttachmentsOfMessage(env, messageId, logger),
        }),
      ),
    ),
  );
}

/** Markdownのコード範囲内の@を指名にしない。バッククォートの同じ長さで開閉する。 */
function insideCode(body: string, position: number): boolean {
  let open = 0;
  for (let index = 0; index <= position && index < body.length;) {
    if (body[index] === "\\") {
      index += 2;
      continue;
    }
    if (body[index] !== "`") {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (body[end] === "`") end += 1;
    const length = end - index;
    if (open === 0) open = length;
    else if (open === length) open = 0;
    index = end;
  }
  return open !== 0;
}

export function createMessageService(
  repository: MessageRepository,
  { authorizer, now = () => new Date(), purgeAttachmentsOf }: Dependencies,
) {
  /** 本文に選ばれた表示名が存在し、現在有効な社員IDを指すことを確かめる。 */
  async function validateMentions(
    body: string,
    mentions: readonly Mention[],
  ): Promise<void> {
    // 本文の空は、投稿・返信は Controller（添付の有無）、編集は edit（見える添付）が判定する（#270）
    const parsed = messageContentMaybeBlankSchema.safeParse({ body, mentions });
    if (!parsed.success)
      throw new AppError("VALIDATION_ERROR", "指名の範囲を確かめてください", {
        fields: ["mentions"],
      });
    if (mentions.length === 0) return;
    const names = await repository.activeMentionNames(
      mentions.map((mention) => mention.userId),
    );
    for (const mention of mentions) {
      const name = names.get(mention.userId);
      if (
        name === undefined ||
        body.slice(mention.start, mention.end) !== `@${name}` ||
        insideCode(body, mention.start)
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          "指名先と表示を確かめてください",
          { fields: ["mentions"] },
        );
      }
    }
  }

  // チャンネルでなければ DM として探す（チャンネルの経路の問い合わせは増やさない）
  async function findRoom(roomId: string, actor: MessageActor) {
    const channel = await repository.findRoomForViewer(roomId, actor.userId);
    if (channel !== null) return { kind: "channel", channel } as const;
    const direct = await repository.findDirectForParticipant(
      roomId,
      actor.userId,
    );
    return direct === null
      ? null
      : ({ kind: "direct", partnerIsActive: direct.partnerIsActive } as const);
  }

  function authorizeDm(
    actor: MessageActor,
    permission: "perm.dm.message.view" | "perm.dm.message.send",
  ) {
    return authorizer.authorize({ userId: actor.userId }, permission, {
      type: "company",
    });
  }

  type FoundRoom = NonNullable<Awaited<ReturnType<typeof findRoom>>>;

  // 案件の部屋なら、案件の権限を確かめる（案件でない部屋では何もしない）
  async function authorizeCase(
    actor: MessageActor,
    room: FoundRoom,
    permission: "perm.case.view" | "perm.case.post",
  ) {
    if (room.kind === "channel" && room.channel.caseId !== null)
      await authorizer.authorize({ userId: actor.userId }, permission, {
        type: "company",
      });
  }

  // 案件の部屋で案件が終了していれば 409。拒否は audit に残す（本文は入れない）
  function requireCaseOpen(
    actor: MessageActor,
    room: FoundRoom,
    audit: { action: string; target: string },
    message: string,
  ) {
    if (room.kind !== "channel" || room.channel.caseStatus !== "closed") return;
    createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
      audit.action,
      audit.target,
      "failure",
      { reason: "case_closed" },
    );
    throw new AppError("CONFLICT", message);
  }

  async function rejectRoom(
    roomId: string,
    actor: MessageActor,
    reportDeletion: boolean,
  ): Promise<never> {
    if (
      reportDeletion &&
      (await repository.isDeletedForViewer(roomId, actor.userId))
    )
      throw new AppError("CHANNEL_DELETED", CHANNEL_DELETED_MESSAGE);
    throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
  }

  // メッセージ一覧と部屋の印はアーカイブ中も読める。依頼・申請の操作は使用中の部屋を要求する。
  async function requireAccessibleRoom(
    roomId: string,
    actor: MessageActor,
    canSee: typeof canReadChannel,
    reportDeletion = false,
  ) {
    const room = await findRoom(roomId, actor);
    if (
      room === null ||
      (room.kind === "channel" &&
        !canSee(room.channel, room.channel.joinedAt !== null))
    )
      return rejectRoom(roomId, actor, reportDeletion);
    if (room.kind === "direct") {
      await authorizeDm(actor, "perm.dm.message.view");
      return room;
    }
    await authorizeCase(actor, room, "perm.case.view");
    return room;
  }

  function requireRoomVisible(roomId: string, actor: MessageActor) {
    return requireAccessibleRoom(roomId, actor, canViewChannel);
  }

  function requireRoomReadable(
    roomId: string,
    actor: MessageActor,
    reportDeletion = false,
  ) {
    return requireAccessibleRoom(roomId, actor, canReadChannel, reportDeletion);
  }

  // 指名候補と新規投稿で共通の、閲覧・参加の資格（DM は送信権限・相手の有効状態も）を確かめる
  async function requireParticipatingRoom(roomId: string, actor: MessageActor) {
    const room = await findRoom(roomId, actor);
    if (room === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "direct") {
      await authorizeDm(actor, "perm.dm.message.send");
      if (!room.partnerIsActive)
        throw new AppError(
          "CONFLICT",
          "相手のアカウントが無効になっているため、送信できません",
        );
      return room;
    }
    const { channel } = room;
    if (!canViewChannel(channel, channel.joinedAt !== null))
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (channel.joinedAt === null)
      throw new AppError("FORBIDDEN", "このチャンネルには参加していません");
    return room;
  }

  // 新規投稿とその添付は、お知らせ専用の投稿権限と部署の有効性も確認する。
  // 部屋が案件専用チャンネルかを返す（添付の公開範囲の確かめに使う。読み取りを増やさないため）
  async function requirePostable(
    roomId: string,
    actor: MessageActor,
    kind: RoomWriteKind,
  ): Promise<{ caseRoom: boolean }> {
    const room = await requireParticipatingRoom(roomId, actor);
    if (room.kind === "direct") return { caseRoom: false };
    await authorizeCase(actor, room, "perm.case.post");
    requireCaseOpen(
      actor,
      room,
      {
        action: kind === "post" ? "message.post" : "attachment.upload",
        target: roomId,
      },
      CASE_CLOSED_MESSAGES[kind],
    );
    const { channel } = room;
    // 全社連絡（部署なし）は、参加者なら誰でも投稿できる。権限で制限するのはお知らせ専用だけ（canPostToChannel と同じ規則）
    if (channel.purpose === "announcement" && channel.departmentId !== null)
      await authorizer.authorize(
        { userId: actor.userId },
        "perm.announcement.post",
        { type: "department", departmentId: channel.departmentId },
      );
    if (channel.departmentId !== null && !channel.departmentIsActive)
      throw new AppError("CONFLICT", INACTIVE_DEPARTMENT_POST_MESSAGES[kind]);
    return { caseRoom: channel.caseId !== null };
  }

  // 返信の ①〜⑥（上の判定の順）。親と、部屋が案件専用チャンネルかを返す
  async function requireReplyable(
    actor: MessageActor,
    parentId: string,
    kind: RoomWriteKind,
  ) {
    const parent = await repository.findThreadParent(parentId);
    if (parent === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    const room = await findRoom(parent.roomId, actor);
    if (room === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "channel") {
      const { channel } = room;
      if (!canViewChannel(channel, channel.joinedAt !== null))
        throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    }
    if (parent.parentMessageId !== null)
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "channel" && room.channel.joinedAt === null)
      throw new AppError("FORBIDDEN", "このチャンネルには参加していません");
    await authorizer.authorize({ userId: actor.userId }, "perm.message.reply", {
      type: "company",
    });
    if (parent.deletedAt !== null)
      throw new AppError("CONFLICT", "削除された投稿には返信できません");
    await authorizeCase(actor, room, "perm.case.post");
    requireCaseOpen(
      actor,
      room,
      {
        action: kind === "post" ? "message.reply" : "attachment.upload",
        target: parentId,
      },
      CASE_CLOSED_MESSAGES[kind],
    );
    if (room.kind === "direct") {
      if (!room.partnerIsActive)
        throw new AppError(
          "CONFLICT",
          "相手のアカウントが無効になっているため、送信できません",
        );
    } else if (
      room.channel.departmentId !== null &&
      !(await repository.isDepartmentActive(room.channel.departmentId))
    )
      throw new AppError(
        "CONFLICT",
        "部署が無効になっているため、返信できません",
      );
    return {
      ...parent,
      caseRoom: room.kind === "channel" && room.channel.caseId !== null,
    };
  }

  // 返信の取得の ①②（親が見えるか・返信でないか）と、返信できない理由。理由は表示の制御だけで、認可は postReply が改めて行う
  async function requireReadableThread(actor: MessageActor, parentId: string) {
    const parent = await repository.findThreadParent(parentId);
    if (parent === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    const room = await findRoom(parent.roomId, actor);
    if (room === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "direct")
      await authorizeDm(actor, "perm.dm.message.view");
    else if (!canReadChannel(room.channel, room.channel.joinedAt !== null))
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (parent.parentMessageId !== null)
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    await authorizeCase(actor, room, "perm.case.view");
    return { parent, room };
  }

  // 部屋の側の状態（親の削除は含めない）。joined・roomWritable・部屋が原因の理由を、同じ材料から1か所で求める。
  // アーカイブ中は参加の有無にかかわらず read_only。親が削除済みなら呼び出し側で deleted_parent を優先する。
  async function roomReplyState(room: FoundRoom, archived: boolean) {
    if (room.kind === "direct") {
      const reason = room.partnerIsActive
        ? null
        : REPLY_BLOCKED_REASONS.partnerInactive;
      return { joined: true, roomWritable: reason === null, reason };
    }
    if (archived)
      return {
        joined: room.channel.joinedAt !== null,
        roomWritable: false,
        reason: REPLY_BLOCKED_REASONS.readOnly,
      };
    if (room.channel.joinedAt === null)
      return {
        joined: false,
        roomWritable: false,
        reason: REPLY_BLOCKED_REASONS.notJoined,
      };
    if (room.channel.caseStatus === "closed")
      return {
        joined: true,
        roomWritable: false,
        reason: REPLY_BLOCKED_REASONS.caseClosed,
      };
    const inactive =
      room.channel.departmentId !== null &&
      !(await repository.isDepartmentActive(room.channel.departmentId));
    return {
      joined: true,
      roomWritable: !inactive,
      reason: inactive ? REPLY_BLOCKED_REASONS.readOnly : null,
    };
  }

  // 編集・削除してよいかを、①〜⑤の順に確かめる（⑥再認証・⑦書き込みは呼び出し側）。
  // ①見えるか（404。アーカイブ済みも見えない扱い）②本人か（403・audit）③権限④削除済み（409）⑤部屋の状態（未参加403・部署が無効409・DM の相手が無効409）
  // お知らせ専用の投稿権限は問わない（本人の投稿なら、今参加していれば編集・削除できる）。
  async function requireModifiable(
    actor: MessageActor,
    messageId: string,
    operation: ModifyOperation,
  ) {
    const { message, room } = await loadModificationTarget(actor, messageId);
    await requireOwnModifiable(actor, message, room, operation);
    return message;
  }

  async function loadModificationTarget(
    actor: MessageActor,
    messageId: string,
  ) {
    const message = await repository.findForModification(messageId);
    if (message === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    const room = await findModifiableRoom(actor, message.roomId);
    return { message, room };
  }

  async function requireOwnModifiable(
    actor: MessageActor,
    message: NonNullable<
      Awaited<ReturnType<MessageRepository["findForModification"]>>
    >,
    room: FoundRoom,
    operation: ModifyOperation,
  ) {
    if (message.senderId !== actor.userId) {
      createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
        `message.${operation}`,
        message.id,
        "failure",
        { reason: "not_author" },
      );
      throw new AppError("FORBIDDEN", "他の人の投稿は編集・削除できません");
    }
    await authorizer.authorize(
      { userId: actor.userId },
      MODIFY_PERMISSION[operation],
      { type: "company" },
    );
    if (message.deletedAt !== null)
      throw new AppError("CONFLICT", "このメッセージはすでに削除されています");
    await requireRoomModifiable(actor, room, {
      action: `message.${operation}`,
      target: message.id,
    });
  }

  async function requireDeletable(
    actor: MessageActor,
    messageId: string,
    reason: string | undefined,
  ) {
    const { message, room } = await loadModificationTarget(actor, messageId);
    const own = message.senderId === actor.userId;
    if (own && reason !== undefined)
      throw new AppError(
        "VALIDATION_ERROR",
        "自分の投稿を削除するときは理由を指定できません",
        { fields: ["reason"] },
      );
    if (
      own ||
      room.kind !== "channel" ||
      room.channel.purpose !== "announcement" ||
      !(await authorizer.can?.(actor, "perm.announcement.edit_delete", {
        type: "company",
      }))
    ) {
      await requireOwnModifiable(actor, message, room, "delete");
      return { roomId: message.roomId };
    }
    const parsed = announcementDeleteReasonSchema.safeParse(reason ?? "");
    if (!parsed.success)
      throw new AppError(
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "削除の理由を確かめてください",
        { fields: ["reason"] },
      );
    if (message.deletedAt !== null)
      throw new AppError("CONFLICT", "このメッセージはすでに削除されています");
    if (!room.channel.departmentIsActive)
      throw new AppError(
        "CONFLICT",
        "部署が無効のため、このチャンネルは読み取り専用です",
      );
    return { roomId: message.roomId, reason: parsed.data };
  }

  // 編集・削除（メッセージ・添付）の部屋が見えるか（DM は perm.dm.message.view、チャンネルは canViewChannel。見えなければ 404）
  async function findModifiableRoom(actor: MessageActor, roomId: string) {
    const room = await findRoom(roomId, actor);
    if (room === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "direct")
      await authorizeDm(actor, "perm.dm.message.view");
    else if (!canViewChannel(room.channel, room.channel.joinedAt !== null))
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    return room;
  }

  // 編集・削除（メッセージ・添付）の部屋の状態（DM の相手が無効 409・未参加 403・案件の権限と終了 409・部署が無効 409）。拒否は audit の名前で残す
  async function requireRoomModifiable(
    actor: MessageActor,
    room: FoundRoom,
    audit: { action: string; target: string },
  ) {
    if (room.kind === "direct") {
      if (!room.partnerIsActive)
        throw new AppError(
          "CONFLICT",
          "相手のアカウントが無効になっているため、操作できません",
        );
      return;
    }
    const { channel } = room;
    if (channel.joinedAt === null) {
      createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
        audit.action,
        audit.target,
        "failure",
        { reason: "not_member" },
      );
      throw new AppError("FORBIDDEN", "このチャンネルには参加していません");
    }
    await authorizeCase(actor, room, "perm.case.post");
    requireCaseOpen(actor, room, audit, CASE_CLOSED_MESSAGES.modify);
    if (
      channel.departmentId !== null &&
      !(await repository.isDepartmentActive(channel.departmentId))
    )
      throw new AppError(
        "CONFLICT",
        "部署が無効になっているため、操作できません",
      );
  }

  // リアクションを付け外ししてよいかを、①〜⑤の順に確かめる（⑥書き込みは呼び出し側）。
  async function requireReactable(actor: MessageActor, messageId: string) {
    const message = await repository.findForModification(messageId);
    if (message === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    const room = await findRoom(message.roomId, actor);
    if (room === null) throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "direct")
      await authorizeDm(actor, "perm.dm.message.view");
    else if (!canViewChannel(room.channel, room.channel.joinedAt !== null))
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (room.kind === "channel" && room.channel.joinedAt === null)
      throw new AppError("FORBIDDEN", "このチャンネルには参加していません");
    await authorizer.authorize(
      { userId: actor.userId },
      "perm.reaction.manage.own",
      { type: "company" },
    );
    if (message.deletedAt !== null)
      throw new AppError(
        "CONFLICT",
        "削除された投稿にはリアクションを付け外しできません",
      );
    await authorizeCase(actor, room, "perm.case.post");
    requireCaseOpen(
      actor,
      room,
      { action: "message.reaction", target: messageId },
      CASE_CLOSED_MESSAGES.reaction,
    );
    if (room.kind === "direct") {
      if (!room.partnerIsActive)
        throw new AppError(
          "CONFLICT",
          "相手のアカウントが無効になっているため、操作できません",
        );
    } else if (
      room.channel.departmentId !== null &&
      !(await repository.isDepartmentActive(room.channel.departmentId))
    )
      throw new AppError(
        "CONFLICT",
        "部署が無効になっているため、操作できません",
      );
  }

  // 付ける・取り消すの共通の流れ。書き込みが 0 行のときは、判定をやり直し、今の状態で次のどれかにする。
  //   拒否の理由がある → その応答／すでに要求された状態（付けている・外れている）→ 成功（冪等）／20種類に達していて新しい種類 → 409
  //   どれでもない（別の操作で状態が変わった）→ 書き込みを1回だけやり直す。それでも決まらなければ 409（繰り返さない）
  async function writeReaction(
    operation: "add" | "remove",
    actor: MessageActor,
    messageId: string,
    kind: ReactionKind,
    value: string,
  ): Promise<ReactionsResult> {
    await requireReactable(actor, messageId);
    const input = { messageId, userId: actor.userId, kind, value };
    const write = () =>
      operation === "add"
        ? repository.addReactionIfReactable(input)
        : repository.removeReactionIfReactable(input);
    for (let attempt = 1; ; attempt += 1) {
      const result = await write();
      if (result.changes > 0) return { messageId, reactions: result.reactions };
      await requireReactable(actor, messageId);
      const reactions = await repository.loadReactions(messageId, actor.userId);
      if (reactions === null) {
        // 再判定の直後に条件が崩れた。集計は返さず、判定をやり直して拒否の理由があればその応答にする
        await requireReactable(actor, messageId);
        throw new AppError("CONFLICT", REACTION_CONFLICT_MESSAGE);
      }
      const current = reactions.find(
        (reaction) => reaction.kind === kind && reaction.value === value,
      );
      const mine = current?.reactedByMe ?? false;
      if (operation === "add") {
        if (mine) return { messageId, reactions };
        if (current === undefined && reactions.length >= MAX_REACTION_TYPES)
          throw new AppError("CONFLICT", REACTION_LIMIT_MESSAGE);
      } else if (!mine) return { messageId, reactions };
      if (attempt >= 2)
        throw new AppError("CONFLICT", REACTION_CONFLICT_MESSAGE);
    }
  }

  // 書き込みが 0 行のとき、状態を読み直して原因に合う応答にする。原因が分からなくても成功にしない（書き込みはやり直さない）
  // recheck は①〜⑤の後に確かめ直す、操作ごとの条件（本文を空にする編集の、見える添付。#270）
  async function failWrite(
    actor: MessageActor,
    messageId: string,
    operation: ModifyOperation,
    recheck: () => Promise<void> = () => Promise.resolve(),
  ): Promise<never> {
    await requireModifiable(actor, messageId, operation);
    await recheck();
    throw new AppError("CONFLICT", STATE_CHANGED_MESSAGE);
  }

  // 本文を空にする編集で、見える添付がなければ 422（#270）。件数は編集できる条件と同じ batch で読み、
  // 条件が崩れていれば（null）①〜⑤を読み直してその理由で断る。資格のない人に添付の状態を知らせない
  async function requireVisibleAttachment(
    actor: MessageActor,
    messageId: string,
  ): Promise<void> {
    const count = await repository.visibleAttachmentCountIfModifiable(
      messageId,
      actor.userId,
    );
    if (count === null) {
      await requireModifiable(actor, messageId, "edit");
      throw new AppError("CONFLICT", STATE_CHANGED_MESSAGE);
    }
    if (count === 0)
      throw new AppError("VALIDATION_ERROR", MESSAGE_BODY_REQUIRED_MESSAGE, {
        fields: ["body"],
      });
  }

  // 結び付けが取り消されたときの原因を、今の添付の行で分ける（判定の順はファイルの先頭のコメント）
  async function failAttachmentBinding(
    actor: MessageActor,
    context: { roomId: string; threadParentId: string | null },
    attachmentIds: readonly string[],
  ): Promise<never> {
    const rows = await repository.findAttachmentsForBinding(attachmentIds);
    const usable = rows.filter(
      (row) =>
        row.uploaderId === actor.userId &&
        row.roomId === context.roomId &&
        row.threadParentId === context.threadParentId,
    );
    if (usable.length !== attachmentIds.length)
      throw new AppError("NOT_FOUND", "添付が見つかりません");
    if (usable.some((row) => row.messageId !== null))
      throw new AppError("CONFLICT", "添付はすでに使われています");
    const total = usable.reduce((sum, row) => sum + row.sizeBytes, 0);
    if (total > MAX_ATTACHMENT_TOTAL_BYTES)
      throw new AppError("VALIDATION_ERROR", "添付の合計が上限を超えています", {
        fields: ["attachmentIds"],
      });
    // どの理由にも当たらない＝読み直すまでに別の操作で状態が変わった
    throw new AppError(
      "CONFLICT",
      "添付の状態が変わりました。もう一度お試しください",
    );
  }

  /**
   * 決定共有の受付の照合（#564）。呼ぶ前に requirePostable(要求先) が通っていること。書き込みはしない。
   * 受付の読み取りで要求先の資格が無い（判定との食い違い）ときは、判定をやり直し（拒否ならその応答）、1回だけ読み直す。
   * 読み直しでも資格が無ければ、通常の投稿資格の判定を最後に行い、拒否ならその応答。それも通るときだけ 503（照合が安定しない）。
   * 資格があれば：受付なし → null（保存へ）。同じ部屋・初回と同じ本文 → 先行の投稿。部屋か本文が違う → 409。
   * 拒否・409・503 には、受付の有無・番号・先行の投稿の情報を含めない。先行の投稿の部屋の今の資格は見ない（要求先だけで判定する）。
   */
  async function matchDecisionShare(
    actor: MessageActor,
    roomId: string,
    share: DecisionShareInsert,
  ): Promise<MessageCreated | null> {
    const read = () =>
      repository.findDecisionShareReceipt({
        roomId,
        senderId: actor.userId,
        operationKey: share.operationKey,
      });
    let found = await read();
    if (!found.postable) {
      await requirePostable(roomId, actor, "post");
      found = await read();
      if (!found.postable) {
        await requirePostable(roomId, actor, "post");
        createLogger({ traceId: actor.traceId, userId: actor.userId }).warn(
          "決定共有の受付の照合で、要求先の投稿資格が確かめられなかった",
          { roomId },
        );
        throw new AppError("SERVICE_UNAVAILABLE", BUSY_MESSAGE);
      }
    }
    const { receipt } = found;
    if (receipt === null) return null;
    if (receipt.roomId !== roomId || receipt.bodyDigest !== share.bodyDigest)
      throw new AppError("CONFLICT", DECISION_SHARE_CONFLICT_MESSAGE);
    createLogger({ traceId: actor.traceId, userId: actor.userId }).info(
      "決定共有の同じ操作の再到着に、先行の投稿を返した",
      { roomId, messageId: receipt.messageId },
    );
    return { id: receipt.messageId, roomId, createdAt: receipt.createdAt };
  }

  /** 決定共有の番号があれば、要求先が案件の部屋かを確かめ（投稿資格の判定の後。違えば 422）、本文の要約と組にする（#564） */
  async function startDecisionShare(
    roomId: string,
    body: string,
    caseRoom: boolean,
    decisionShareKey: string | undefined,
  ): Promise<DecisionShareInsert | undefined> {
    if (decisionShareKey === undefined) return undefined;
    if (!caseRoom)
      throw new AppError(
        "VALIDATION_ERROR",
        "決定共有は案件の部屋にだけ送れます",
        { fields: ["decisionShareKey"] },
      );
    return {
      operationKey: decisionShareKey,
      bodyDigest: await decisionShareDigest(body),
    };
  }

  /** 挿入が0件・受付の競合の後：要求先の投稿資格を確かめ直し（拒否はその応答）、決定共有なら先行の保存を照合する */
  async function recheckAfterMiss(
    actor: MessageActor,
    roomId: string,
    share: DecisionShareInsert | undefined,
  ): Promise<MessageCreated | null> {
    await requirePostable(roomId, actor, "post");
    return share === undefined
      ? null
      : matchDecisionShare(actor, roomId, share);
  }

  /**
   * 投稿の保存。決定共有で受付の複合の一意の違反（同じ操作の別の要求が先に保存した）なら、照合して先行の投稿を返す。
   * 受付が無ければ挿入し直さず、元の違反をそのまま伝える（500）。ほかのエラーは変えずに伝える
   */
  async function insertOrMatchShare(
    insert: () => Promise<number>,
    actor: MessageActor,
    roomId: string,
    share: DecisionShareInsert | undefined,
  ): Promise<number | MessageCreated> {
    try {
      return await insert();
    } catch (error) {
      if (
        share === undefined ||
        !(error instanceof DecisionShareReceiptConflictError)
      )
        throw error;
      const prior = await recheckAfterMiss(actor, roomId, share);
      if (prior !== null) return prior;
      throw error.cause;
    }
  }

  /** 書き込みを行い、添付の結び付けが合わなければ原因に合う応答にする */
  async function insertWithAttachments(
    insert: () => Promise<number>,
    actor: MessageActor,
    context: { roomId: string; threadParentId: string | null },
    attachmentIds: readonly string[],
  ): Promise<number> {
    try {
      return await insert();
    } catch (error) {
      if (error instanceof AttachmentBindError)
        return failAttachmentBinding(actor, context, attachmentIds);
      throw error;
    }
  }

  return {
    /** 通常の投稿をしてよいか（添付のアップロードの入口も使う。#140） */
    requirePostable: (
      actor: MessageActor,
      roomId: string,
      kind: RoomWriteKind,
    ) => requirePostable(roomId, actor, kind),
    /** 返信してよいか（添付のアップロードの入口も使う。#140）。親を返す */
    requireReplyable: (
      actor: MessageActor,
      parentId: string,
      kind: RoomWriteKind,
    ) => requireReplyable(actor, parentId, kind),
    requireRoomVisible,
    requireRoomReadable,
    async edit(
      actor: MessageActor,
      messageId: string,
      body: string,
      mentions: readonly Mention[] = [],
    ): Promise<MessageEdited> {
      const message = await requireModifiable(actor, messageId, "edit");
      // 本文を空にする編集は、見える添付があるときだけ（#270。決定3）。判定は①〜⑤の後
      const blank = isBlankMessageBody(body);
      if (blank) await requireVisibleAttachment(actor, messageId);
      await validateMentions(body, mentions);
      const editedAt = now().toISOString();
      const storedBody = toStoredBody(body);
      const updated = await repository.updateBodyIfModifiable({
        messageId,
        userId: actor.userId,
        body: storedBody,
        editedAt,
        traceId: actor.traceId,
        roomId: message.roomId,
        parentMessageId: message.parentMessageId ?? messageId,
        mentions,
      });
      if (updated === 0)
        return failWrite(actor, messageId, "edit", () =>
          blank
            ? requireVisibleAttachment(actor, messageId)
            : Promise.resolve(),
        );
      return {
        id: messageId,
        body: fromStoredBody(storedBody),
        editedAt,
        mentions: [...mentions],
      };
    },
    async remove(
      actor: MessageActor,
      messageId: string,
      reason?: string,
    ): Promise<void> {
      const target = await requireDeletable(actor, messageId, reason);
      assertRecentReauth(actor.reauthenticatedAt ?? null, now());
      const input = {
        messageId,
        userId: actor.userId,
        roomId: target.roomId,
        deletedAt: now().toISOString(),
        traceId: actor.traceId,
      };
      if (target.reason === undefined) {
        const deleted = await repository.deleteIfModifiable(input);
        if (deleted === 0) return failWrite(actor, messageId, "delete");
      } else {
        try {
          await repository.deleteByGlobalAdmin({
            ...input,
            reason: target.reason,
          });
        } catch (error) {
          if (!(error instanceof AnnouncementDeletePreconditionError))
            throw error;
          await requireDeletable(actor, messageId, reason);
          throw new AppError(
            "CONFLICT",
            "状態が変わりました。読み込み直してください",
          );
        }
      }
      // 添付の実体の削除を1回試す（#270）。後始末の失敗は削除の結果を変えず、error ログに残す（次の定期の処理が消す）
      if (purgeAttachmentsOf === undefined) return;
      try {
        await purgeAttachmentsOf(messageId);
      } catch (error) {
        createLogger({ traceId: actor.traceId, userId: actor.userId }).error(
          "メッセージの添付の後始末に失敗した",
          { error },
        );
      }
    },
    /**
     * 添付の削除（#270）の③権限・④部屋の状態を確かめる（①見えるか・未投稿・②本人かは attachment.service が先に確かめる）。
     * お知らせ専用の投稿権限は問わない（メッセージの削除と同じ。C-171 U-3）
     */
    async requireAttachmentDeletable(
      actor: MessageActor,
      target: { attachmentId: string; roomId: string },
    ): Promise<void> {
      await authorizer.authorize(
        { userId: actor.userId },
        "perm.attachment.delete.own",
        { type: "company" },
      );
      const room = await findModifiableRoom(actor, target.roomId);
      await requireRoomModifiable(actor, room, {
        action: "attachment.delete",
        target: target.attachmentId,
      });
    },
    addReaction: (
      actor: MessageActor,
      messageId: string,
      kind: ReactionKind,
      value: string,
    ) => writeReaction("add", actor, messageId, kind, value),
    removeReaction: (
      actor: MessageActor,
      messageId: string,
      kind: ReactionKind,
      value: string,
    ) => writeReaction("remove", actor, messageId, kind, value),
    async mentionCandidates(
      actor: MessageActor,
      roomId: string,
      query: { keyword?: string; limit: number; cursor?: CursorPayload },
    ) {
      const room = await requireParticipatingRoom(roomId, actor);
      await authorizeCase(actor, room, "perm.case.view");
      return repository.listMentionCandidates({
        ...query,
        visibleTo: { roomId, viewerId: actor.userId },
      });
    },
    async list(actor: MessageActor, roomId: string, query: MessageListQuery) {
      await requireRoomReadable(roomId, actor, true);
      const nowMs = now().getTime();
      const { readState, ...page } =
        "after" in query
          ? await repository.listAfter(
              roomId,
              query.after,
              query.limit,
              actor.userId,
              nowMs,
            )
          : await repository.listLatest(
              roomId,
              query.limit,
              query.cursor,
              actor.userId,
              nowMs,
            );
      if (readState === null) return rejectRoom(roomId, actor, true);
      // archived は、開いている画面が詳細を取り直す合図。closeCall は、ほかの管理者がアーカイブの前に待っている印（#501 PR-B2）。
      // どちらも表示の制御だけ（認可は各書き込みが改めて行う）で、偽のときは項目を出さない
      return {
        ...page,
        ...(readState.archived ? { archived: true as const } : {}),
        ...(readState.closeCall ? { closeCall: true as const } : {}),
      };
    },
    async listReplies(
      actor: MessageActor,
      parentId: string,
      query: MessageListQuery,
    ) {
      const { parent, room } = await requireReadableThread(actor, parentId);
      const parentItem = await repository.findItem(parentId, actor.userId);
      if (parentItem === null)
        throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
      const nowMs = now().getTime();
      const { readState, ...page } =
        "after" in query
          ? await repository.listRepliesAfter(
              parentId,
              query.after,
              query.limit,
              actor.userId,
              nowMs,
            )
          : await repository.listRepliesLatest(
              parentId,
              query.limit,
              query.cursor,
              actor.userId,
              nowMs,
            );
      if (readState === null)
        throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
      const state = await roomReplyState(room, readState.archived);
      const replyBlockedReason =
        parent.deletedAt !== null
          ? REPLY_BLOCKED_REASONS.deletedParent
          : state.reason;
      // joined・roomWritable・caseRoom は表示の制御用（認可は postReply・アップロードが改めて行う）。caseId は、画面が資格の確認の対象を特定するための情報（#339）
      return {
        parent: parentItem,
        replyBlockedReason,
        joined: state.joined,
        roomWritable: state.roomWritable,
        ...(readState.archived ? { archived: true as const } : {}),
        ...(readState.closeCall ? { closeCall: true as const } : {}),
        caseRoom: room.kind === "channel" && room.channel.caseId !== null,
        caseId: room.kind === "channel" ? room.channel.caseId : null,
        ...page,
      };
    },
    async postReply(
      actor: MessageActor,
      parentId: string,
      body: string,
      mentions: readonly Mention[] = [],
      attachmentIds: readonly string[] = [],
    ): Promise<ReplyCreated> {
      const parent = await requireReplyable(actor, parentId, "post");
      await validateMentions(body, mentions);
      const displayName = await repository.findDisplayName(actor.userId);
      if (displayName === null)
        throw new AppError("UNAUTHENTICATED", "ログインしてください");
      const { roomId } = parent;
      let id = newUlid();
      for (let retry = 0; ; retry += 1) {
        // 作り直したIDの返信が、直前の投稿より過去の時刻にならないよう、試行のたびに取り直す
        const createdAt = new Date().toISOString();
        const inserted = await insertWithAttachments(
          () =>
            repository.insertReplyIfOrdered({
              id,
              roomId,
              parentMessageId: parentId,
              senderId: actor.userId,
              senderDisplayName: displayName,
              body: toStoredBody(body),
              createdAt,
              mentions,
              attachmentIds,
            }),
          actor,
          { roomId, threadParentId: parentId },
          attachmentIds,
        );
        if (inserted > 0)
          return { id, roomId, parentMessageId: parentId, createdAt };
        // 状態が崩れていれば 404／403／409 になる（上限に達した最後の挿入の後も確かめ、503 に隠さない）。崩れていなければ、IDが部屋の最大以下だった
        await requireReplyable(actor, parentId, "post");
        if (retry >= MAX_ID_RETRIES) break;
        const max = await repository.maxId(roomId);
        id = max === null ? newUlid() : ulidAfter(max);
      }
      createLogger({ traceId: actor.traceId, userId: actor.userId }).warn(
        "返信のIDの作り直しが上限を超えた",
        { roomId },
      );
      throw new AppError("SERVICE_UNAVAILABLE", BUSY_MESSAGE);
    },
    /**
     * 部屋への投稿。decisionShareKey があれば決定共有の1回の操作（#564）として扱う：
     * 判定はいつも要求先の今の投稿資格が先（拒否は通常の投稿と同じ応答）→ 案件の部屋でなければ 422 → 受付の照合（matchDecisionShare）。
     * 受付が無ければ投稿と受付を同じ batch で書く。挿入が0件・受付の競合のときは、資格を確かめ直してから受付を照合する。
     */
    async post(
      actor: MessageActor,
      roomId: string,
      body: string,
      mentions: readonly Mention[] = [],
      attachmentIds: readonly string[] = [],
      decisionShareKey?: string,
    ): Promise<MessageCreated> {
      const { caseRoom } = await requirePostable(roomId, actor, "post");
      const share = await startDecisionShare(
        roomId,
        body,
        caseRoom,
        decisionShareKey,
      );
      if (share !== undefined) {
        const prior = await matchDecisionShare(actor, roomId, share);
        if (prior !== null) return prior;
      }
      await validateMentions(body, mentions);
      const displayName = await repository.findDisplayName(actor.userId);
      if (displayName === null)
        throw new AppError("UNAUTHENTICATED", "ログインしてください");
      let id = newUlid();
      for (let retry = 0; ; retry += 1) {
        // 作り直したIDの投稿が、直前の投稿より過去の時刻にならないよう、試行のたびに取り直す
        const createdAt = new Date().toISOString();
        const inserted = await insertOrMatchShare(
          () =>
            insertWithAttachments(
              () =>
                repository.insertIfOrdered({
                  id,
                  roomId,
                  senderId: actor.userId,
                  senderDisplayName: displayName,
                  body: toStoredBody(body),
                  createdAt,
                  mentions,
                  attachmentIds,
                  decisionShare: share,
                }),
              actor,
              { roomId, threadParentId: null },
              attachmentIds,
            ),
          actor,
          roomId,
          share,
        );
        if (typeof inserted !== "number") return inserted;
        if (inserted > 0) return { id, roomId, createdAt };
        // 状態が崩れていれば 404／403／409 になる（上限に達した最後の挿入の後も確かめ、503 に隠さない）。崩れていなければ、IDが部屋の最大以下だった。
        // 決定共有は、同じ操作の別の要求が先に保存していないかも確かめる（最後の回も、503 の前に確かめる）
        const prior = await recheckAfterMiss(actor, roomId, share);
        if (prior !== null) return prior;
        if (retry >= MAX_ID_RETRIES) break;
        const max = await repository.maxId(roomId);
        id = max === null ? newUlid() : ulidAfter(max);
      }
      createLogger({ traceId: actor.traceId, userId: actor.userId }).warn(
        "メッセージのIDの作り直しが上限を超えた",
        { roomId },
      );
      throw new AppError("SERVICE_UNAVAILABLE", BUSY_MESSAGE);
    },
  };
}
