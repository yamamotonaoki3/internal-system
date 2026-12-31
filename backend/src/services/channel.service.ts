// Service：チャンネルの一覧・詳細・参加の業務ルール（#200）。HTTP も DB のライブラリも知らない。
// 認可は「ログイン済みの有効な社員」で足りる（セッションの層で無効な社員は 401）。見てよいかはチャンネルごとに判定する。
// 参加の判定の順（この順を変えない）：
//   ① 見えるか（見えなければ 404。非公開・アーカイブ済み・存在しないものを区別しない）
//   → ② 部署が無効なら 409 → ③ 参加済みならそのまま 200（べき等。監査ログは書かない）
//   → ④ 参加できるか（できなければ 404）→ 参加する。
// 招待（#135）の判定の順（この順を変えない）：
//   閲覧可否（404）→ 招待者の参加（公開で未参加は 403。audit に記録）→ 権限 perm.channel.invite（403）→ 再認証（403 REAUTH_REQUIRED）
//   → チャンネルの状態（案件・部署が無効は 409）→ 相手の有効性（存在しない・無効は同じ 404）→ 参加済み（409）→ 書き込み。
//   書き込みが0行なら、招待者が有効か（401）→ 同じ順で読み直す（再認証はやり直さない）。どれにも当たらなければ例外（成功にしない）。
//   参加済みの判定を最後にするので、招待者が見えなくなった場合に相手の参加状態は漏れない。
// S-05 メンバー一覧（listChannelMembers。C-252）の判定の順：閲覧可否（詳細と同じ read の規則。404）→ 案件専用チャンネル（部屋の用途か案件の行）・未参加（404。人数も名前も返さない）
//   → 別のチャンネルの cursor（422）→ 人数と行を同じ条件で読む（0人なら詳細と同じく読み直して 404）。
import { canPostToChannel } from "../../../shared/message-rules";
import {
  withChannels,
  type ChannelInvitee,
  type ChannelListOptions,
  type ChannelMember,
  type ChannelMemberPage,
  type ChannelRepository,
  type ChannelViewRow,
} from "../db/channel.repository";
import {
  withRoleAssignments,
  type RoleAssignmentRepository,
} from "../db/role-assignment.repository";
import { AppError, CHANNEL_DELETED_MESSAGE } from "../lib/app-error";
import type { CursorPayload } from "../lib/cursor";
import {
  MEMBERS_PREVIEW_LIMIT,
  canInviteToChannel,
  canJoinChannel,
  canReadChannel,
  canViewChannel,
  channelManageActions,
  channelScopeOf,
  type ChannelVisibility,
} from "../lib/channel-rules";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { assertRecentReauth } from "./credentials.service";

export type ChannelActor = { userId: string; traceId: string };

/** 招待は再認証が必要（#135） */
export type ChannelInviteActor = ChannelActor & {
  reauthenticatedAt: string | null;
};

export type ChannelDetail = {
  id: string;
  roomId: string;
  name: string;
  description: string;
  visibility: ChannelVisibility;
  departmentId: string | null;
  joined: boolean;
  /** このチャンネルに投稿できるか（参加者で、お知らせ専用なら部署のオーナーか全体管理者）。EP-2-06 */
  canPost: boolean;
  /** チャンネルの部署が無効で読み取り専用か（C-143(1)）。投稿の権限とは別で、編集・削除のボタンの表示に使う */
  readOnly: boolean;
  /** アーカイブ中のチャンネルは読む操作だけを出す（C-239）。 */
  archived: boolean;
  /** 案件専用チャンネルか（#148） */
  isCaseChannel: boolean;
  /** 案件専用チャンネルなら、その案件の ID（画面が案件の画面へ移るため。#148）。それ以外は null */
  caseId: string | null;
  /** 管理の操作（#143）が送る版 */
  version: number;
  /** 閲覧者に出してよい管理の操作（表示用。判定は管理の API が毎回行う） */
  manage: ChannelManageView;
  /** お知らせ専用の投稿に出す操作の表示用。 */
  moderation: "admin" | "owner" | null;
  isAnnouncement: boolean;
  /** 参加者にだけ返す */
  memberCount?: number;
  members?: ChannelMember[];
};

export type ChannelManageView = {
  canRename: boolean;
  canEditDescription: boolean;
  canArchive: boolean;
};

export type ChannelJoined = {
  channelId: string;
  roomId: string;
  joinedAt: string;
};

export type ChannelInvited = {
  channelId: string;
  userId: string;
  joinedAt: string;
};

const NOT_FOUND_MESSAGE = "チャンネルが見つかりません";
// 相手が存在しない・無効を区別しない
const INVITEE_NOT_FOUND_MESSAGE = "社員が見つかりません";
const INVITE_FORBIDDEN_MESSAGE =
  "このチャンネルに参加していないため、招待できません";
const CASE_CHANNEL_MESSAGE = "案件専用のチャンネルには招待できません";
const DEPARTMENT_INACTIVE_MESSAGE =
  "部署が無効になっているため、招待できません";
const DEPARTMENT_INACTIVE_JOIN_MESSAGE =
  "部署が無効になっているため、参加できません";
const ALREADY_JOINED_MESSAGE = "この社員はすでにチャンネルに参加済みです";

function assertJoinDepartmentActive(channel: ChannelViewRow): void {
  if (channel.departmentId !== null && !channel.departmentIsActive)
    throw new AppError("CONFLICT", DEPARTMENT_INACTIVE_JOIN_MESSAGE);
}

export function withChannelService<T>(
  env: Env,
  run: (service: ReturnType<typeof createChannelService>) => Promise<T>,
): Promise<T> {
  return withChannels(env, (repository) =>
    withRoleAssignments(env, (roles) =>
      run(createChannelService(repository, roles)),
    ),
  );
}

// roles は詳細の canPost（お知らせ専用の権限）の判定に使う。canPost の判定は `can` で行い、拒否を監査に記録しない（記録するのは投稿APIだけ）
type ChannelServiceDependencies = {
  /** 招待の権限（perm.channel.invite）・案件の閲覧の権限（perm.case.view）の判定。省略時は roles から操作者ごとに組む */
  authorizer?: Pick<ReturnType<typeof createAppAuthorizer>, "authorize">;
};

export function createChannelService(
  repository: ChannelRepository,
  roles?: RoleAssignmentRepository,
  deps: ChannelServiceDependencies = {},
) {
  // 拒否は authorize が logger.audit に記録し、FORBIDDEN を投げる
  async function authorizeCompany(
    actor: ChannelActor,
    permission: "perm.channel.invite" | "perm.case.view",
  ): Promise<void> {
    if (deps.authorizer !== undefined)
      return deps.authorizer.authorize({ userId: actor.userId }, permission, {
        type: "company",
      });
    if (roles === undefined)
      throw new Error("権限の判定に必要な Repository が渡されていません");
    return createAppAuthorizer(roles, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    }).authorize({ userId: actor.userId }, permission, { type: "company" });
  }

  async function canPostAnnouncement(
    actor: ChannelActor,
    departmentId: string | null,
  ): Promise<boolean> {
    // お知らせ専用は部署に属する（DBの CHECK）。部署がなければ権限の範囲を決められないため、投稿できない
    if (departmentId === null) return false;
    if (roles === undefined)
      throw new Error("権限の判定に必要な Repository が渡されていません");
    return createAppAuthorizer(roles, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    }).can({ userId: actor.userId }, "perm.announcement.post", {
      type: "department",
      departmentId,
    });
  }

  async function moderationOf(
    actor: ChannelActor,
    channel: ChannelViewRow,
  ): Promise<ChannelDetail["moderation"]> {
    if (channel.purpose !== "announcement" || channel.departmentId === null)
      return null;
    if (roles === undefined)
      throw new Error("権限の判定に必要な Repository が渡されていません");
    const authorizer = createAppAuthorizer(roles, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    });
    const permission = "perm.announcement.edit_delete";
    if (await authorizer.can(actor, permission, { type: "company" }))
      return "admin";
    return (await authorizer.can(actor, permission, {
      type: "department",
      departmentId: channel.departmentId,
    }))
      ? "owner"
      : null;
  }

  // 表示用の管理の操作（#143）。can で判定し、拒否を監査に記録しない（記録するのは管理の API だけ）
  async function manageOf(
    actor: ChannelActor,
    channel: {
      purpose: ChannelViewRow["purpose"];
      deletedAt: string | null;
      departmentId: string | null;
    },
  ): Promise<ChannelManageView> {
    const actions = channelManageActions(channel);
    const needsEdit = actions.rename || actions.editDescription;
    if (!needsEdit && !actions.archive)
      return { canRename: false, canEditDescription: false, canArchive: false };
    if (roles === undefined)
      throw new Error("権限の判定に必要な Repository が渡されていません");
    const authorizer = createAppAuthorizer(roles, {
      logger: createLogger({ traceId: actor.traceId, userId: actor.userId }),
    });
    const scope = channelScopeOf(channel);
    const principal = { userId: actor.userId };
    const [canEdit, canDelete] = await Promise.all([
      needsEdit
        ? authorizer.can(principal, "perm.channel.edit", scope)
        : Promise.resolve(false),
      actions.archive
        ? authorizer.can(principal, "perm.channel.delete", scope)
        : Promise.resolve(false),
    ]);
    return {
      canRename: actions.rename && canEdit,
      canEditDescription: actions.editDescription && canEdit,
      canArchive: actions.archive && canDelete,
    };
  }

  async function rejectRead(
    roomId: string,
    actor: ChannelActor,
  ): Promise<never> {
    if (await repository.isDeletedForViewer(roomId, actor.userId))
      throw new AppError("CHANNEL_DELETED", CHANNEL_DELETED_MESSAGE);
    throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
  }

  async function requireVisible(
    roomId: string,
    actor: ChannelActor,
    operation: "read" | "join",
  ) {
    const channel =
      operation === "read"
        ? await repository.findForViewer(roomId, actor.userId, true)
        : await repository.findForViewer(roomId, actor.userId);
    const canSee = operation === "read" ? canReadChannel : canViewChannel;
    if (channel === null || !canSee(channel, channel.joinedAt !== null)) {
      if (operation === "read") return rejectRead(roomId, actor);
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    }
    return channel;
  }

  /**
   * 招待の判定（閲覧可否 → 招待の権限 →（beforeState）→ チャンネルの状態）。
   * 最初の判定では beforeState で再認証を確かめ、0行の後の読み直しでは渡さない。
   */
  async function assertCanInvite(
    actor: ChannelActor,
    roomId: string,
    beforeState?: () => void,
  ): Promise<void> {
    const channel = await repository.findForViewer(roomId, actor.userId);
    const decision =
      channel === null
        ? "not_found"
        : canInviteToChannel(channel, channel.joinedAt !== null);
    if (decision === "not_found")
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    if (decision === "not_member") {
      createLogger({ traceId: actor.traceId, userId: actor.userId }).audit(
        "channel.invite",
        roomId,
        "failure",
        { reason: "not_member" },
      );
      throw new AppError("FORBIDDEN", INVITE_FORBIDDEN_MESSAGE);
    }
    // 権限は見えるチャンネルの参加者についてだけ確かめる（見えないチャンネルを拒否の監査に残さない）
    await authorizeCompany(actor, "perm.channel.invite");
    beforeState?.();
    if (decision === "case_channel")
      throw new AppError("CONFLICT", CASE_CHANNEL_MESSAGE);
    if (decision === "department_inactive")
      throw new AppError("CONFLICT", DEPARTMENT_INACTIVE_MESSAGE);
  }

  /** 相手の有効性（404）→ 参加済み（409） */
  function assertInvitee(invitee: ChannelInvitee | null): void {
    if (invitee === null || !invitee.isActive)
      throw new AppError("NOT_FOUND", INVITEE_NOT_FOUND_MESSAGE);
    if (invitee.joined) throw new AppError("CONFLICT", ALREADY_JOINED_MESSAGE);
  }

  return {
    async list(actor: ChannelActor, options: ChannelListOptions) {
      if (
        options.departmentId !== undefined &&
        !(await repository.departmentExists(options.departmentId))
      )
        throw new AppError("NOT_FOUND", "部署が見つかりません");
      return repository.list(actor.userId, options);
    },
    async get(actor: ChannelActor, roomId: string): Promise<ChannelDetail> {
      const channel = await requireVisible(roomId, actor, "read");
      // 案件専用チャンネルは非公開なので、ここまで来るのは参加者だけ（非参加者は 404 で、案件の存在を明かさない）
      const { caseId } = channel;
      if (caseId !== null) await authorizeCompany(actor, "perm.case.view");
      const isAnnouncement = channel.purpose === "announcement";
      const archived = channel.deletedAt !== null;
      const [manage, moderation] = await Promise.all([
        manageOf(actor, channel),
        moderationOf(actor, channel),
      ]);
      const base = {
        id: channel.roomId,
        roomId: channel.roomId,
        name: channel.name,
        description: channel.description,
        visibility: channel.visibility,
        departmentId: channel.departmentId,
        isCaseChannel: caseId !== null,
        caseId,
        readOnly: !channel.departmentIsActive,
        archived,
        version: channel.version,
        manage,
        moderation,
        isAnnouncement,
      } as const;
      if (channel.joinedAt === null)
        return { ...base, joined: false, canPost: false };
      const [memberPreview, canPostByRole] = await Promise.all([
        repository.readMemberPreview(
          roomId,
          MEMBERS_PREVIEW_LIMIT,
          actor.userId,
        ),
        isAnnouncement
          ? canPostAnnouncement(actor, channel.departmentId)
          : Promise.resolve(false),
      ]);
      if (memberPreview === null) return rejectRead(roomId, actor);
      const canPost =
        !archived &&
        channel.departmentIsActive &&
        canPostToChannel({
          purpose: channel.purpose,
          isMember: true,
          canPostAnnouncement: canPostByRole,
        });
      return { ...base, joined: true, canPost, ...memberPreview };
    },
    async members(
      actor: ChannelActor,
      roomId: string,
      cursor?: CursorPayload,
    ): Promise<ChannelMemberPage> {
      const channel = await requireVisible(roomId, actor, "read");
      // 案件専用チャンネルの参加者は案件の画面で扱う（案件の行が読めなくても、部屋の用途で拒否する）。
      // 未参加の公開チャンネルにも人数・名前を返さない
      if (
        channel.purpose === "case" ||
        channel.caseId !== null ||
        channel.joinedAt === null
      )
        throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
      if (cursor !== undefined && cursor.v !== roomId)
        throw new AppError("VALIDATION_ERROR", "入力内容を確かめてください", {
          fields: ["cursor"],
        });
      const page = await repository.readMemberPage(roomId, actor.userId, {
        limit: MEMBERS_PREVIEW_LIMIT,
        ...(cursor === undefined ? {} : { afterUserId: cursor.id }),
      });
      if (page === null) return rejectRead(roomId, actor);
      return page;
    },
    async join(actor: ChannelActor, roomId: string): Promise<ChannelJoined> {
      const channel = await requireVisible(roomId, actor, "join");
      assertJoinDepartmentActive(channel);
      if (channel.joinedAt !== null)
        return { channelId: roomId, roomId, joinedAt: channel.joinedAt };
      if (!canJoinChannel(channel))
        throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
      const joinedAt = await repository.join({
        roomId,
        userId: actor.userId,
        traceId: actor.traceId,
      });
      if (joinedAt !== null) return { channelId: roomId, roomId, joinedAt };
      // 書き込みがなければ、本人と閲覧資格を先に確かめてから部署の状態を伝える。
      if (!(await repository.isUserActive(actor.userId)))
        throw new AppError("UNAUTHENTICATED", "ログインしてください");
      const current = await requireVisible(roomId, actor, "join");
      if (canJoinChannel(current)) assertJoinDepartmentActive(current);
      throw new AppError("NOT_FOUND", NOT_FOUND_MESSAGE);
    },
    async invite(
      actor: ChannelInviteActor,
      roomId: string,
      inviteeId: string,
    ): Promise<ChannelInvited> {
      await assertCanInvite(actor, roomId, () =>
        assertRecentReauth(actor.reauthenticatedAt),
      );
      assertInvitee(await repository.findInvitee(roomId, inviteeId));
      const joinedAt = await repository.invite({
        roomId,
        inviterId: actor.userId,
        inviteeId,
        traceId: actor.traceId,
      });
      if (joinedAt !== null)
        return { channelId: roomId, userId: inviteeId, joinedAt };
      // 確認から書き込みまでの間に状態が変わった。招待者が無効ならセッションの層と同じ 401（チャンネルの状態を伝えない）
      if (!(await repository.isUserActive(actor.userId)))
        throw new AppError("UNAUTHENTICATED", "ログインしてください");
      await assertCanInvite(actor, roomId);
      assertInvitee(await repository.findInvitee(roomId, inviteeId));
      throw new Error("招待の書き込みが0行になった原因を特定できません");
    },
  };
}
