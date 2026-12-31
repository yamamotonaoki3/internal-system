// Drizzle のスキーマ（D1）。最初の1つのテーブルは例（架空の名前）。自分のアプリの表に置き換える。
import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  ATTACHMENT_KINDS,
  DEFAULT_PUBLICATION_VISIBILITY,
  PUBLICATION_VISIBILITIES,
} from "../../shared/attachment-rules";
import { USER_STATUS_KINDS } from "../../shared/profile-rules";
import { FOLDER_NAME_MAX_LENGTH } from "../../shared/folder-name-rules";
import { PERSONAL_TARGET_TYPES } from "../../shared/personal-space-rules";
import {
  ANNOUNCEMENT_REASON_MAX,
  CHANGE_REQUEST_KINDS,
  EMERGENCY_DELETION_STATUSES,
} from "../../shared/announcement-rules";

export const sampleUsers = sqliteTable("sample_users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(CURRENT_TIMESTAMP)`),
});

// 監査ログ（data-model.md）。actor_id は外部キーにしない（ログイン失敗など、利用者が特定できない記録も残すため）。
export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    occurredAt: text("occurred_at")
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    result: text("result").notNull(),
    traceId: text("trace_id").notNull(),
    detail: text("detail"),
  },
  (t) => [
    index("audit_logs_occurred_at_id_idx").on(t.occurredAt, t.id),
    // 閲覧（#156）の絞り込みと「新しい順」に合わせる索引。result は2値で選択性が低いので索引にしない
    index("audit_logs_actor_occurred_idx").on(t.actorId, t.occurredAt, t.id),
    index("audit_logs_action_occurred_idx").on(t.action, t.occurredAt, t.id),
    index("audit_logs_target_occurred_idx").on(
      t.targetType,
      t.targetId,
      t.occurredAt,
      t.id,
    ),
    check(
      "audit_logs_result_check",
      sql`${t.result} in ('success', 'failure')`,
    ),
  ],
);

// CHECK 制約の値の並び（shared/profile-rules.ts が定義元。固定の値だけなので sql.raw に渡してよい）
const STATUS_KIND_LIST = USER_STATUS_KINDS.map((kind) => `'${kind}'`).join(
  ", ",
);

const nowUtc = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

// 会社の設定（会社のワークスペースを表す1件だけの表。2-1 AC-5）。id を 'company' に固定して、2件目を入れられなくする。
export const companySettings = sqliteTable(
  "company_settings",
  {
    id: text("id").primaryKey(),
    companyName: text("company_name").notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [check("company_settings_id_check", sql`${t.id} = 'company'`)],
);

// 部署。name_normalized は前後の空白を除いて小文字にした値（アプリ側で作る）。大文字・小文字だけが違う名前も重複にする（2-1 AC-12）。
// オーナーは持たない（user_role_assignments の role_owner・部署範囲で表す）。
export const departments = sqliteTable("departments", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  nameNormalized: text("name_normalized").notNull().unique(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull().default(nowUtc),
  description: text("description").notNull().default(""),
  version: integer("version").notNull().default(1),
  // ADD COLUMN は式の既定値を付けられないため NULL を許す。アプリが作成・改名・交代のたびに値を入れる
  updatedAt: text("updated_at"),
});

// 社員のアカウント。legal_name は暗号化した値（"v1:<iv>:<暗号文>"）。メール・社員IDの正規化の値は小文字。
// ステータス（#130）：status_kind は既定が在席。status_updated_by は最後に設定した人（本人の変更なら本人、代理設定ならその操作者）。
// 一覧は有効かつ所属ありの社員を、表示名・ID の順に読む（users_directory_idx は部署で絞る場合、users_display_name_idx は全社）。
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    loginId: text("login_id").notNull(),
    loginIdNormalized: text("login_id_normalized").notNull().unique(),
    displayName: text("display_name").notNull(),
    legalName: text("legal_name").notNull(),
    avatarKey: text("avatar_key"),
    email: text("email").notNull(),
    emailNormalized: text("email_normalized").notNull().unique(),
    emailVerifiedBy: text("email_verified_by").references(
      (): AnySQLiteColumn => users.id,
    ),
    emailVerifiedAt: text("email_verified_at"),
    departmentId: text("department_id").references(() => departments.id),
    extension: text("extension"),
    jobTitle: text("job_title"),
    passwordHash: text("password_hash").notNull(),
    mustChangePassword: integer("must_change_password", { mode: "boolean" })
      .notNull()
      .default(true),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    deactivatedAt: text("deactivated_at"),
    createdAt: text("created_at").notNull().default(nowUtc),
    statusKind: text("status_kind", { enum: USER_STATUS_KINDS })
      .notNull()
      .default("available"),
    statusReturnAt: text("status_return_at"),
    statusMessage: text("status_message"),
    statusUpdatedAt: text("status_updated_at"),
    statusUpdatedBy: text("status_updated_by").references(
      (): AnySQLiteColumn => users.id,
    ),
  },
  (t) => [
    check(
      "users_status_kind_check",
      sql`${t.statusKind} in (${sql.raw(STATUS_KIND_LIST)})`,
    ),
    index("users_directory_idx").on(t.departmentId, t.displayName, t.id),
    index("users_display_name_idx").on(t.displayName, t.id),
  ],
);

export const avatarCleanupQueue = sqliteTable(
  "avatar_cleanup_queue",
  {
    storageKey: text("storage_key").primaryKey(),
    readyAt: text("ready_at").notNull(),
    purgeFailedAt: text("purge_failed_at"),
    attempts: integer("attempts").notNull().default(0),
  },
  (table) => [
    index("avatar_cleanup_queue_ready_at_idx").on(
      table.readyAt,
      table.storageKey,
    ),
  ],
);

// ロール。第1段階は固定の3つ（マイグレーション seed_initial_roles で入れる）。
export const roles = sqliteTable(
  "roles",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    scopeType: text("scope_type", {
      enum: ["company", "department"],
    }).notNull(),
    departmentId: text("department_id").references(() => departments.id),
    isSystem: integer("is_system", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [
    check(
      "roles_scope_type_check",
      sql`${t.scopeType} in ('company', 'department')`,
    ),
  ],
);

// ロールと権限の対応。権限IDは文字列（一覧はコードの定数 lib/permissions.ts）
export const rolePermissions = sqliteTable(
  "role_permissions",
  {
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id),
    permissionId: text("permission_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })],
);

// 利用者へのロールの割り当て（誰が・どのロールを・どの範囲で持つか）。
// 全体管理者は常に1件、部署のオーナーは部署ごとに1件（部分一意インデックス）。一般メンバーの割り当ては作らない（アプリ側で導く）。
export const userRoleAssignments = sqliteTable(
  "user_role_assignments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id),
    scopeType: text("scope_type", {
      enum: ["company", "department"],
    }).notNull(),
    departmentId: text("department_id").references(() => departments.id),
    assignedAt: text("assigned_at").notNull().default(nowUtc),
  },
  (t) => [
    check(
      "user_role_assignments_scope_check",
      sql`(${t.scopeType} = 'company' and ${t.departmentId} is null) or (${t.scopeType} = 'department' and ${t.departmentId} is not null)`,
    ),
    uniqueIndex("user_role_assignments_global_admin_unique")
      .on(t.roleId)
      .where(sql`${t.roleId} = 'role_global_admin'`),
    uniqueIndex("user_role_assignments_owner_department_unique")
      .on(t.departmentId)
      .where(sql`${t.roleId} = 'role_owner'`),
    index("user_role_assignments_user_id_idx").on(t.userId),
  ],
);

// ログインのセッション（ADR-0003）。id はトークンの SHA-256（16進）で、トークンそのものは保存しない。時刻は ISO 8601（UTC）の文字列。
// 失効（revoked_at）・無操作30分・ログインから24時間は、読み取り時に判定する。期限の切れた行は Cron（auth-cleanup）で消す。
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(nowUtc),
    lastActiveAt: text("last_active_at").notNull().default(nowUtc),
    // 再認証の時刻（0-5。再認証が必要な操作の機能が使う）
    reauthenticatedAt: text("reauthenticated_at"),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("sessions_user_id_created_at_idx").on(t.userId, t.createdAt)],
);

// 試行制限（ADR-0008）。bucket_key は HMAC-SHA256(LOGIN_THROTTLE_KEY, 値) の16進（生のIP・社員IDは保存しない）。
// 接続元（'source'=ログイン、'setup_source'=初回セットアップ）：attempt_count（受付数。成功も数える）・window_started_at・locked_until を使う。
// 社員ID（'account'）：failed_count・last_failed_at を使う（ロックはせず、失敗数に応じて遅らせる）。
// updated_at は最後に更新した時刻で、掃除（auth-cleanup）が使う。
export const loginAttempts = sqliteTable(
  "login_attempts",
  {
    bucketType: text("bucket_type").notNull(),
    bucketKey: text("bucket_key").notNull(),
    attemptCount: integer("attempt_count"),
    failedCount: integer("failed_count"),
    windowStartedAt: text("window_started_at"),
    lockedUntil: text("locked_until"),
    lastFailedAt: text("last_failed_at"),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    primaryKey({ columns: [t.bucketType, t.bucketKey] }),
    check(
      "login_attempts_bucket_type_check",
      sql`${t.bucketType} in ('source', 'account', 'setup_source')`,
    ),
    index("login_attempts_updated_at_idx").on(t.updatedAt),
  ],
);

export const clients = sqliteTable(
  "clients",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull().unique(),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [index("clients_code_id_idx").on(t.code, t.id)],
);

export const clientApiRateLimits = sqliteTable(
  "client_api_rate_limits",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    bucketType: text("bucket_type").notNull(),
    windowStartedAtMs: integer("window_started_at_ms").notNull(),
    attemptCount: integer("attempt_count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.bucketType] }),
    check(
      "client_api_rate_limits_bucket_type_check",
      sql`${t.bucketType} in ('read', 'write')`,
    ),
  ],
);

// チャンネルとDMの共通の入れ物（メッセージ #201 は room_id で結ぶ）。
export const rooms = sqliteTable(
  "rooms",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["channel", "direct"] }).notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [check("rooms_kind_check", sql`${t.kind} in ('channel', 'direct')`)],
);

// チャンネル。purpose：normal=通常、department=部署の専用、announcement=部署のお知らせ専用、company_general=全社連絡、case=案件（値の予約だけ）。
// name_normalized はアーカイブ済み（deleted_at あり）を含めて会社内で一意（V-25・C-124）。参加は channel_members の行の有無で表す。
// CHECK の値を増やすときは、表の作り直しのマイグレーションが要る（docs/design/department-management.md）。
export const channels = sqliteTable(
  "channels",
  {
    roomId: text("room_id")
      .primaryKey()
      .references(() => rooms.id),
    departmentId: text("department_id").references(() => departments.id),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull().unique(),
    description: text("description").notNull().default(""),
    visibility: text("visibility", { enum: ["public", "private"] }).notNull(),
    purpose: text("purpose", {
      enum: ["normal", "department", "announcement", "company_general", "case"],
    }).notNull(),
    createdBy: text("created_by").references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by").references(() => users.id),
  },
  (t) => [
    check(
      "channels_visibility_check",
      sql`${t.visibility} in ('public', 'private')`,
    ),
    check(
      "channels_purpose_check",
      sql`${t.purpose} in ('normal', 'department', 'announcement', 'company_general', 'case')`,
    ),
    check(
      "channels_department_purpose_check",
      sql`${t.purpose} not in ('department', 'announcement') or (${t.departmentId} is not null and ${t.visibility} = 'public')`,
    ),
    check(
      "channels_company_general_check",
      sql`${t.purpose} <> 'company_general' or ${t.departmentId} is null`,
    ),
    uniqueIndex("channels_department_purpose_unique")
      .on(t.departmentId, t.purpose)
      .where(sql`${t.purpose} in ('department', 'announcement')`),
    // 全社連絡は会社で1つだけ（Q-3）。列は purpose で、条件の行（company_general）の間で重複を拒否する
    uniqueIndex("channels_company_general_unique")
      .on(t.purpose)
      .where(sql`${t.purpose} = 'company_general'`),
    index("channels_department_id_idx").on(t.departmentId),
    uniqueIndex("channels_archive_guard_unique").on(t.roomId, t.deletedAt),
  ],
);

export const channelPurges = sqliteTable(
  "channel_purges",
  {
    roomId: text("room_id").primaryKey(),
    requestId: text("request_id").notNull().unique(),
    visibility: text("visibility", { enum: ["public", "private"] }).notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    requestedAt: text("requested_at").notNull(),
    completedAt: text("completed_at"),
    leaseUntil: text("lease_until"),
    leaseToken: text("lease_token"),
    lastAttemptedAt: text("last_attempted_at"),
    guardRoomId: text("guard_room_id"),
    guardArchivedAt: text("guard_archived_at"),
  },
  (t) => [
    check(
      "channel_purges_visibility_check",
      sql`${t.visibility} IN ('public', 'private')`,
    ),
    check(
      "channel_purges_guard_check",
      sql`
      (${t.guardRoomId} IS NULL AND ${t.guardArchivedAt} IS NULL)
      OR (${t.guardRoomId} IS NOT NULL AND ${t.guardRoomId} = ${t.roomId} AND ${t.guardArchivedAt} IS NOT NULL)`,
    ),
    // 削除の記録を読まない旧版でも、参照中のアーカイブ時刻は変更できない。
    foreignKey({
      columns: [t.guardRoomId, t.guardArchivedAt],
      foreignColumns: [channels.roomId, channels.deletedAt],
      name: "channel_purges_archive_guard_fk",
    }).onDelete("set null"),
    index("channel_purges_archive_guard_idx").on(
      t.guardRoomId,
      t.guardArchivedAt,
    ),
    index("channel_purges_unfinished_idx")
      .on(t.lastAttemptedAt, t.requestedAt, t.roomId)
      .where(sql`${t.completedAt} IS NULL`),
  ],
);

export const channelPurgeViewers = sqliteTable(
  "channel_purge_viewers",
  {
    roomId: text("room_id")
      .notNull()
      .references(() => channelPurges.roomId),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.userId] })],
);

export const channelMembers = sqliteTable(
  "channel_members",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.roomId),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    joinedAt: text("joined_at").notNull().default(nowUtc),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId] }),
    index("channel_members_user_id_idx").on(t.userId),
  ],
);

// NULL は会社直属。同じ範囲の名前・並び順は、生成列の一意索引で保証する。
export const channelFolders = sqliteTable(
  "channel_folders",
  {
    id: text("id").primaryKey(),
    departmentId: text("department_id").references(() => departments.id),
    scopeKey: text("scope_key")
      .notNull()
      .generatedAlwaysAs(sql`ifnull(department_id, '')`, { mode: "virtual" }),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    sortOrder: integer("sort_order").notNull(),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    uniqueIndex("channel_folders_scope_name_unique").on(t.scopeKey, t.nameKey),
    uniqueIndex("channel_folders_scope_order_unique").on(
      t.scopeKey,
      t.sortOrder,
    ),
    check(
      "channel_folders_name_length_check",
      sql`length(${t.name}) between 1 and ${sql.raw(String(FOLDER_NAME_MAX_LENGTH))}`,
    ),
  ],
);

export const channelFolderItems = sqliteTable(
  "channel_folder_items",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.roomId),
    folderId: text("folder_id")
      .notNull()
      .references(() => channelFolders.id),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [index("channel_folder_items_folder_id_idx").on(t.folderId)],
);

export const personalFolders = sqliteTable(
  "personal_folders",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    nameKey: text("name_key").notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    uniqueIndex("personal_folders_user_name_unique").on(t.userId, t.nameKey),
    uniqueIndex("personal_folders_id_user_unique").on(t.id, t.userId),
    check(
      "personal_folders_name_check",
      sql`length(${t.name}) between 1 and ${sql.raw(String(FOLDER_NAME_MAX_LENGTH))}`,
    ),
  ],
);

export const personalItems = sqliteTable(
  "personal_items",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    targetType: text("target_type", { enum: PERSONAL_TARGET_TYPES }).notNull(),
    // 元が消えた後も登録は保持し、部屋で先に今の閲覧資格を確かめる。
    targetId: text("target_id").notNull(),
    accessRoomId: text("access_room_id").notNull(),
    folderId: text("folder_id"),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [
    uniqueIndex("personal_items_user_target_unique").on(
      t.userId,
      t.targetType,
      t.targetId,
    ),
    index("personal_items_user_folder_id_idx").on(t.userId, t.folderId, t.id),
    foreignKey({
      columns: [t.folderId, t.userId],
      foreignColumns: [personalFolders.id, personalFolders.userId],
    }),
    check(
      "personal_items_target_type_check",
      sql`${t.targetType} in (${sql.join(
        PERSONAL_TARGET_TYPES.map((type) => sql.raw(`'${type}'`)),
        sql`, `,
      )})`,
    ),
  ],
);

// DM（1対1）。direct_key は2人の組を一意にするキー（同じ2人のDMを重ねて作らない）。
export const conversations = sqliteTable("conversations", {
  roomId: text("room_id")
    .primaryKey()
    .references(() => rooms.id),
  directKey: text("direct_key").notNull().unique(),
  createdAt: text("created_at").notNull().default(nowUtc),
});

export const conversationMembers = sqliteTable(
  "conversation_members",
  {
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.roomId),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    index("conversation_members_user_id_idx").on(t.userId),
  ],
);

// メッセージ（#201）。room_id でチャンネル・DM・案件の共通の親（rooms）に結ぶ。
// sender_display_name は投稿時点の表示名のスナップショット（後で表示名を変えても過去の投稿は変わらない）。
// 本文の上限は UTF-16 の単位で数えるためアプリ側で検証する（SQLite の length は文字数で数え方が違う）。DB では空の本文だけを拒否する。
// 部屋の中では、コミットの順に id が必ず増える（「最後のID以降」で取りこぼさないため。message.repository の条件付き INSERT が保つ）。
export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    senderId: text("sender_id")
      .notNull()
      .references(() => users.id),
    senderDisplayName: text("sender_display_name").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
    // 編集・削除（#134）。削除は本文を残して印を付けるだけで、API は削除済みの本文を返さない
    editedAt: text("edited_at"),
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by").references(() => users.id),
    // スレッドの返信（#137）。返信は親（parent_message_id が NULL の投稿）と同じ部屋で、1段だけ（返信への返信は Service が拒否する）。
    // 返信を持つ親の行は消せない（外部キー。投稿の削除は deleted_at の印だけで行は消さない）。必ず最後の列にする（message.repository の INSERT … SELECT の列の並びと合わせるため）。
    parentMessageId: text("parent_message_id").references(
      (): AnySQLiteColumn => messages.id,
    ),
  },
  (t) => [
    check("messages_body_check", sql`length(${t.body}) >= 1`),
    index("messages_room_id_id_idx").on(t.roomId, t.id),
    index("messages_parent_message_id_id_idx").on(t.parentMessageId, t.id),
    // スレッド一覧（#137）が「自分が親の投稿者のスレッド・自分が返信したスレッド」を、自分の投稿だけから引くため（会社全体の返信を読まない）
    index("messages_sender_id_parent_message_id_idx").on(
      t.senderId,
      t.parentMessageId,
    ),
  ],
);

// 検索の対応の表（#155・C-152(3)）。検索用の表 search_fts（FTS5 trigram。手で書いた migration で作り、ここには書かない）の rowid は、この表の id。
// 中身（記号を除いた本文）は search_fts が持ち、ここは元の行との対応・絞り込みの列・写しの元の本文（source_body）を持つ。
// 更新は backend/src/db/search-index.sql.ts の組だけで行う。元の行を消す後始末に縛られないよう、外部キーは張らない
// 種類：message（本文）・attachment（添付のファイル名）・case_title（案件の件名。155-C で使う。表の作り直しを1回で済ませるため先に許す）
export const SEARCH_DOCUMENT_KINDS = [
  "message",
  "attachment",
  "case_title",
] as const;
const SEARCH_DOCUMENT_KIND_LIST = SEARCH_DOCUMENT_KINDS.map(
  (kind) => `'${kind}'`,
).join(", ");
export const searchDocuments = sqliteTable(
  "search_documents",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    refId: text("ref_id").notNull(),
    roomId: text("room_id"),
    messageId: text("message_id"),
    createdAt: text("created_at").notNull(),
    sourceBody: text("source_body").notNull(),
  },
  (t) => [
    check(
      "search_documents_kind_check",
      sql`${t.kind} IN (${sql.raw(SEARCH_DOCUMENT_KIND_LIST)})`,
    ),
    uniqueIndex("search_documents_kind_ref_id_unique").on(t.kind, t.refId),
    index("search_documents_room_id_created_at_id_idx").on(
      t.roomId,
      t.createdAt,
      t.id,
    ),
    index("search_documents_kind_created_at_id_idx").on(
      t.kind,
      t.createdAt,
      t.id,
    ),
  ],
);

// メッセージの指名。1人を本文の複数位置で指名でき、一覧は位置順に返す。
export const messageMentions = sqliteTable(
  "message_mentions",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    start: integer("start").notNull(),
    end: integer("end").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.start] }),
    index("message_mentions_user_id_message_id_idx").on(t.userId, t.messageId),
    check(
      "message_mentions_range_check",
      sql`${t.start} >= 0 and ${t.end} > ${t.start}`,
    ),
  ],
);

// メッセージのリアクション（#138）。1人が1つの投稿に付けられる種類ごとに1行（重複は主キーで防ぐ）。
// kind は emoji（固定の一覧の絵文字）か stamp（固定のスタンプの id）。値の検査は shared/reaction-rules.ts（サーバー・画面とも）。
// value の長さの上限は安全のための余裕（実際の値は16以下）。
export const messageReactions = sqliteTable(
  "message_reactions",
  {
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.kind, t.value, t.userId] }),
    index("message_reactions_user_id_idx").on(t.userId),
    check("message_reactions_kind_check", sql`${t.kind} in ('emoji', 'stamp')`),
    check(
      "message_reactions_value_check",
      sql`length(${t.value}) between 1 and 64`,
    ),
  ],
);

// メッセージの添付（#140）。実体は R2（binding ATTACHMENTS）に乱数のキーで置き、行には元の名前と検査の結果を持つ。
// message_id が NULL の行は未投稿（アップロード済みで、まだどの投稿にも結び付いていない）。24時間を過ぎたら Cron が消す。
// thread_parent_id はアップロードの文脈（通常の投稿用は NULL、返信用は親の ID）。結び付けは同じ文脈の投稿・返信にだけ許す。
// content_type はサーバーの検査の結果の固定の値だけ（定義元は shared/attachment-rules.ts の ATTACHMENT_CONTENT_TYPES）。
// CHECK にしないのは、値の「;」（text/plain; charset=utf-8）を drizzle-kit の生成が文の区切りとして切ってしまうため。
const ATTACHMENT_KIND_LIST = ATTACHMENT_KINDS.map((kind) => `'${kind}'`).join(
  ", ",
);
const PUBLICATION_VISIBILITY_LIST = PUBLICATION_VISIBILITIES.map(
  (value) => `'${value}'`,
).join(", ");

export const attachmentStorageOperations = sqliteTable(
  "attachment_storage_operations",
  {
    storageKey: text("storage_key").primaryKey(),
    roomId: text("room_id").notNull(),
    state: text("state", { enum: ["uploading", "cleanup"] }).notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
  },
  (t) => [
    check(
      "attachment_storage_operations_state_check",
      sql`${t.state} IN ('uploading', 'cleanup')`,
    ),
    index("attachment_storage_operations_room_idx").on(
      t.roomId,
      t.state,
      t.storageKey,
    ),
    index("attachment_storage_operations_cleanup_idx").on(
      t.state,
      t.createdAt,
      t.storageKey,
    ),
  ],
);

export const messageAttachments = sqliteTable(
  "message_attachments",
  {
    id: text("id").primaryKey(),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    threadParentId: text("thread_parent_id").references(() => messages.id),
    messageId: text("message_id").references(() => messages.id),
    uploaderId: text("uploader_id")
      .notNull()
      .references(() => users.id),
    storageKey: text("storage_key").notNull().unique(),
    originalName: text("original_name").notNull(),
    kind: text("kind").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: text("created_at").notNull().default(nowUtc),
    // 公開範囲（#148。要件 5-2 AC-8）。値の意味は案件の部屋の行だけで、ほかの部屋の行は既定値のまま
    // （「案件の部屋だけ」はほかの表の情報なので CHECK に書けない）。読み取りの資格には使わない
    publicationVisibility: text("publication_visibility")
      .notNull()
      .default(DEFAULT_PUBLICATION_VISIBILITY),
    // 削除の印（#270。要件 1-6 AC-4）。印の付いた行はどこにも出さず、後始末が R2 の実体を消してから行を消す
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by").references(() => users.id),
    // 実体（R2）の削除に最後に失敗した時刻（#270 のコードレビューの指摘1）。後始末は、失敗したことのない行を先に読み、
    // 失敗した行をこの時刻の古い順に後で読む（失敗し続ける行が、後ろの行を止めないため）
    purgeFailedAt: text("purge_failed_at"),
  },
  (t) => [
    index("message_attachments_message_id_idx").on(t.messageId),
    // 後始末（attachmentPurgeJob）が (deleted_at, id) の順に読む。条件は列の名前だけで書く（表の名前を付けない索引の定義にする）
    index("message_attachments_deleted_at_idx")
      .on(t.deletedAt, t.id)
      .where(sql`"deleted_at" IS NOT NULL`),
    index("message_attachments_uploader_id_message_id_idx").on(
      t.uploaderId,
      t.messageId,
    ),
    index("message_attachments_pending_created_at_idx")
      .on(t.createdAt)
      .where(sql`${t.messageId} IS NULL`),
    check(
      "message_attachments_original_name_check",
      sql`length(${t.originalName}) between 1 and 255`,
    ),
    check(
      "message_attachments_kind_check",
      sql`${t.kind} in (${sql.raw(ATTACHMENT_KIND_LIST)})`,
    ),
    check("message_attachments_size_bytes_check", sql`${t.sizeBytes} > 0`),
    check(
      "message_attachments_publication_visibility_check",
      sql`${t.publicationVisibility} in (${sql.raw(PUBLICATION_VISIBILITY_LIST)})`,
    ),
  ],
);

// お知らせの直接削除の記録（#480）。投稿者の通知が理由を読み直せるよう保持する。
export const announcementDeletions = sqliteTable(
  "announcement_deletions",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .unique()
      .references(() => messages.id),
    deletedBy: text("deleted_by")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    deletedAt: text("deleted_at").notNull(),
  },
  (t) => [
    check(
      "announcement_deletions_reason_length_check",
      sql`length(${t.reason}) between 1 and 500`,
    ),
  ],
);

// 対応済みと無効の行も、依頼した本人かどうかを判断するために保持する。
export const PENDING_CHANGE_REQUEST_INDEX =
  "message_change_requests_pending_unique";
export const messageChangeRequests = sqliteTable(
  "message_change_requests",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    kind: text("kind", { enum: CHANGE_REQUEST_KINDS }).notNull(),
    reason: text("reason"),
    status: text("status", { enum: ["pending", "resolved", "void"] }).notNull(),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
    closedAt: text("closed_at"),
  },
  (t) => [
    check(
      "message_change_requests_kind_check",
      sql`${t.kind} IN (${sql.raw(CHANGE_REQUEST_KINDS.map((kind) => `'${kind}'`).join(", "))})`,
    ),
    check(
      "message_change_requests_reason_check",
      sql`${t.reason} IS NULL OR length(${t.reason}) BETWEEN 1 AND ${sql.raw(String(ANNOUNCEMENT_REASON_MAX))}`,
    ),
    check(
      "message_change_requests_status_check",
      sql`${t.status} IN ('pending', 'resolved', 'void')`,
    ),
    check(
      "message_change_requests_dates_check",
      sql`
      (${t.status} = 'pending' AND ${t.resolvedAt} IS NULL AND ${t.closedAt} IS NULL)
      OR (${t.status} = 'resolved' AND ${t.resolvedAt} IS NOT NULL AND ${t.closedAt} IS NULL)
      OR (${t.status} = 'void' AND ${t.resolvedAt} IS NULL AND ${t.closedAt} IS NOT NULL)`,
    ),
    uniqueIndex(PENDING_CHANGE_REQUEST_INDEX)
      .on(t.messageId, t.kind)
      .where(sql`${t.status} = 'pending'`),
    index("message_change_requests_message_requester_idx").on(
      t.messageId,
      t.requestedBy,
    ),
  ],
);

// 決定共有の受付（#564）。共有の1回の操作の番号（operation_key）と、その操作で保存した投稿を1対1で結ぶ。
// 同じ送信者・同じ番号の要求が再び届いたら、新しい投稿を作らずこの行の投稿を返す。投稿と同じ寿命にするため、投稿の物理削除で一緒に消える（期限は設けない）。
// sender_id は投稿の行の送信者を写したもの（受付の挿入は投稿の行から作る）。投稿の送信者が users を参照するため、ここでは users への外部キーを重ねて張らない
// （利用者の行は投稿が残る間は消せず、投稿を消せば受付も消える。重ねると、表を消す順によっては連動の削除で親の表が無いエラーになる）。
// body_digest は初回に受け付けた本文の SHA-256（16進）。編集の後も初回の本文で照合する。
export const decisionShareReceipts = sqliteTable(
  "decision_share_receipts",
  {
    senderId: text("sender_id").notNull(),
    operationKey: text("operation_key").notNull(),
    messageId: text("message_id")
      .notNull()
      .unique()
      .references(() => messages.id, { onDelete: "cascade" }),
    bodyDigest: text("body_digest").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.senderId, t.operationKey] })],
);

export const PENDING_EMERGENCY_DELETION_INDEX =
  "emergency_deletion_requests_pending_unique";
export const emergencyDeletionRequests = sqliteTable(
  "emergency_deletion_requests",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id")
      .notNull()
      .references(() => messages.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    reason: text("reason").notNull(),
    status: text("status", { enum: EMERGENCY_DELETION_STATUSES }).notNull(),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: text("decided_at"),
    rejectReason: text("reject_reason"),
    closedAt: text("closed_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    check(
      "emergency_deletion_requests_reason_check",
      sql`length(${t.reason}) BETWEEN 1 AND ${sql.raw(String(ANNOUNCEMENT_REASON_MAX))}`,
    ),
    check(
      "emergency_deletion_requests_reject_reason_check",
      sql`${t.rejectReason} IS NULL OR length(${t.rejectReason}) BETWEEN 1 AND ${sql.raw(String(ANNOUNCEMENT_REASON_MAX))}`,
    ),
    check(
      "emergency_deletion_requests_status_check",
      sql`${t.status} IN (${sql.raw(EMERGENCY_DELETION_STATUSES.map((status) => `'${status}'`).join(", "))})`,
    ),
    check(
      "emergency_deletion_requests_dates_check",
      sql`
      (${t.status} = 'pending' AND ${t.decidedBy} IS NULL AND ${t.decidedAt} IS NULL
        AND ${t.closedAt} IS NULL AND ${t.rejectReason} IS NULL)
      OR (${t.status} IN ('approved', 'rejected') AND ${t.decidedBy} IS NOT NULL
        AND ${t.decidedAt} IS NOT NULL AND ${t.closedAt} IS NULL
        AND (${t.status} = 'rejected' OR ${t.rejectReason} IS NULL))
      OR (${t.status} IN ('cancelled', 'void') AND ${t.decidedBy} IS NULL
        AND ${t.decidedAt} IS NULL AND ${t.closedAt} IS NOT NULL AND ${t.rejectReason} IS NULL)`,
    ),
    uniqueIndex(PENDING_EMERGENCY_DELETION_INDEX)
      .on(t.messageId)
      .where(sql`${t.status} = 'pending'`),
    index("emergency_deletion_requests_status_created_idx").on(
      t.status,
      t.createdAt,
      t.id,
    ),
  ],
);

// 通知（#124）。文言は持たず、種類と対象の ID だけを保存する（文言・移動先は画面で組み立てる。本名・本文を行に入れない）。
// kind に CHECK は付けない（種類を足すたびに表の作り直しが要るため。値は shared/notification-kinds.ts で守る）。
// room_id・message_id・target_id は外部キーにしない（直接削除・物理削除の通知が、消えた対象を指しうるため）。
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    roomId: text("room_id"),
    messageId: text("message_id"),
    targetId: text("target_id"),
    createdAt: text("created_at").notNull().default(nowUtc),
    readAt: text("read_at"),
  },
  (t) => [
    index("notifications_user_id_created_at_id_idx").on(
      t.userId,
      t.createdAt,
      t.id,
    ),
    index("notifications_user_id_unread_idx")
      .on(t.userId)
      .where(sql`${t.readAt} is null`),
  ],
);

// 既読位置（#237。ADR-0006）。利用者×部屋ごとに、最後に読んだメッセージの ID を持つ。未読数はこの ID より後のメッセージを上限つきで数え直して得る（カウンターは持たない）。
// last_read_message_id は外部キーにしない（メッセージの直接削除・物理削除を止めず、既読位置が一緒に消えることも避けるため。notifications.message_id と同じ判断。C-169）。
// 後戻りさせない更新は、DAO の条件付き upsert（read-position-advance.sql.ts）が行う。追加の索引は作らない（主キーで「利用者×部屋」を引く）。
export const readPositions = sqliteTable(
  "read_positions",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    roomId: text("room_id")
      .notNull()
      .references(() => rooms.id),
    lastReadMessageId: text("last_read_message_id").notNull(),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.roomId] }),
    index("read_positions_room_id_idx").on(t.roomId),
  ],
);

// スレッドの既読位置（#137。C-147）。利用者×親の投稿ごとに、最後に読んだ返信の ID を持つ。未読数は部屋と同じ考え方で、この ID より後の返信を上限つきで数え直す。
// last_read_message_id は read_positions と同じく外部キーにしない（C-169 (5)）。後戻りさせない更新は DAO の条件付き upsert（thread-read-advance.sql.ts）が行う。
export const threadReadPositions = sqliteTable(
  "thread_read_positions",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    parentMessageId: text("parent_message_id")
      .notNull()
      .references(() => messages.id),
    lastReadMessageId: text("last_read_message_id").notNull(),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.parentMessageId] }),
    index("thread_read_positions_parent_message_id_idx").on(t.parentMessageId),
  ],
);

// チャンネルの作成申請（#131。2-2）。チャンネルは承認の時に初めて作り、申請の内容はこの表に持つ（承認待ちの間は channels に行がない）。
// department_id が null なら会社直属。name は整形後、name_normalized は重複判定の比較キー（channelNameKey）。
// 承認待ち同士の名前の重複は、部分一意索引（status = 'pending'）で拒否する。却下・取り下げ・承認済みの名前は比較から外れる（承認済みは channels 側で拾う）。
// version は二重決裁の検出用。decided_by は、取り下げでは申請者本人。channel_id は承認で作ったチャンネルの room_id で、
// 将来の物理削除（2-6 AC-6）を止めないため外部キーにしない。決裁の履歴は、この行の列と監査ログで残す。
export const channelCreationRequests = sqliteTable(
  "channel_creation_requests",
  {
    id: text("id").primaryKey(),
    departmentId: text("department_id").references(() => departments.id),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    description: text("description").notNull().default(""),
    visibility: text("visibility", { enum: ["public", "private"] }).notNull(),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    status: text("status", {
      enum: ["pending", "approved", "rejected", "withdrawn"],
    })
      .notNull()
      .default("pending"),
    version: integer("version").notNull().default(1),
    decidedBy: text("decided_by").references(() => users.id),
    decisionReason: text("decision_reason"),
    channelId: text("channel_id"),
    requestedAt: text("requested_at").notNull().default(nowUtc),
    decidedAt: text("decided_at"),
  },
  (t) => [
    check(
      "channel_creation_requests_visibility_check",
      sql`${t.visibility} in ('public', 'private')`,
    ),
    check(
      "channel_creation_requests_status_check",
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    check(
      "channel_creation_requests_rejected_reason_check",
      sql`${t.status} <> 'rejected' or ${t.decisionReason} is not null`,
    ),
    check(
      "channel_creation_requests_approved_channel_check",
      sql`${t.status} <> 'approved' or ${t.channelId} is not null`,
    ),
    check(
      "channel_creation_requests_decided_check",
      sql`${t.status} = 'pending' or (${t.decidedAt} is not null and ${t.decidedBy} is not null)`,
    ),
    uniqueIndex("channel_creation_requests_pending_name_unique")
      .on(t.nameNormalized)
      .where(sql`${t.status} = 'pending'`),
    index("channel_creation_requests_requested_by_id_idx").on(
      t.requestedBy,
      t.id,
    ),
    index("channel_creation_requests_status_department_id_idx").on(
      t.status,
      t.departmentId,
      t.id,
    ),
  ],
);

// 案件の作成申請（#146）。approved・rejected は 146-B で使うが、CHECK の作り直しを避けるため先に入れる。
// auto_cancelled は、申請者の無効化による自動取消（5-3 AC-8）。case_id は将来の案件の物理削除を止めないため外部キーにしない
export const caseCreationRequests = sqliteTable(
  "case_creation_requests",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    dueDate: text("due_date"),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    status: text("status", {
      enum: ["pending", "approved", "rejected", "withdrawn", "auto_cancelled"],
    })
      .notNull()
      .default("pending"),
    version: integer("version").notNull().default(1),
    decidedBy: text("decided_by").references(() => users.id),
    decisionReason: text("decision_reason"),
    caseId: text("case_id"),
    resubmittedFrom: text("resubmitted_from").references(
      (): AnySQLiteColumn => caseCreationRequests.id,
    ),
    requestedAt: text("requested_at").notNull().default(nowUtc),
    decidedAt: text("decided_at"),
  },
  (t) => [
    check(
      "case_creation_requests_status_check",
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn', 'auto_cancelled')`,
    ),
    check(
      "case_creation_requests_rejected_reason_check",
      sql`${t.status} <> 'rejected' or ${t.decisionReason} is not null`,
    ),
    check(
      "case_creation_requests_approved_case_check",
      sql`${t.status} <> 'approved' or ${t.caseId} is not null`,
    ),
    check(
      "case_creation_requests_decided_check",
      sql`${t.status} = 'pending' or (${t.decidedAt} is not null and ${t.decidedBy} is not null)`,
    ),
    check(
      "case_creation_requests_due_date_check",
      sql`${t.dueDate} is null or ${t.dueDate} glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'`,
    ),
    index("case_creation_requests_requested_by_id_idx").on(t.requestedBy, t.id),
    index("case_creation_requests_status_id_idx").on(t.status, t.id),
    index("case_creation_requests_client_id_title_idx").on(t.clientId, t.title),
  ],
);

export const caseCreationRequestDepartments = sqliteTable(
  "case_creation_request_departments",
  {
    requestId: text("request_id")
      .notNull()
      .references(() => caseCreationRequests.id),
    departmentId: text("department_id")
      .notNull()
      .references(() => departments.id),
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.departmentId] }),
    index("case_creation_request_departments_department_id_idx").on(
      t.departmentId,
    ),
  ],
);

export const caseCreationRequestCandidates = sqliteTable(
  "case_creation_request_candidates",
  {
    requestId: text("request_id")
      .notNull()
      .references(() => caseCreationRequests.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    addedBy: text("added_by")
      .notNull()
      .references(() => users.id),
    addedAt: text("added_at").notNull().default(nowUtc),
  },
  (t) => [primaryKey({ columns: [t.requestId, t.userId] })],
);

// 退職処理の申請（#128）。部署のオーナーが全体管理者へ申請し、全体管理者の無効化で完了、却下・申請者の取り下げで終わる。
// department_id は申請の時点の部署（その後に対象が異動しても変えない）。取り下げは申請者が決めるため decided_by＝申請者
export const retirementRequests = sqliteTable(
  "retirement_requests",
  {
    id: text("id").primaryKey(),
    targetUserId: text("target_user_id")
      .notNull()
      .references(() => users.id),
    requestedBy: text("requested_by")
      .notNull()
      .references(() => users.id),
    departmentId: text("department_id")
      .notNull()
      .references(() => departments.id),
    status: text("status", {
      enum: ["pending", "approved", "rejected", "withdrawn"],
    })
      .notNull()
      .default("pending"),
    decisionReason: text("decision_reason"),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: text("decided_at"),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    check(
      "retirement_requests_status_check",
      sql`${t.status} in ('pending', 'approved', 'rejected', 'withdrawn')`,
    ),
    check(
      "retirement_requests_rejected_reason_check",
      sql`${t.status} <> 'rejected' or ${t.decisionReason} is not null`,
    ),
    check(
      "retirement_requests_decided_check",
      sql`${t.status} = 'pending' or (${t.decidedAt} is not null and ${t.decidedBy} is not null)`,
    ),
    uniqueIndex("retirement_requests_pending_target_unique")
      .on(t.targetUserId)
      .where(sql`${t.status} = 'pending'`),
    index("retirement_requests_requested_by_id_idx").on(t.requestedBy, t.id),
    index("retirement_requests_status_id_idx").on(t.status, t.id),
  ],
);

// 案件（#146 の 146-B）。承認の batch で、申請から作る。number_client_id は発行時の取引先（案件番号の英字の元）、client_id は現在の取引先。
// request_id は申請の case_id と同じく外部キーにしない（将来の物理削除を止めないため）。アーカイブの列は #150 以降で足す
export const cases = sqliteTable(
  "cases",
  {
    id: text("id").primaryKey(),
    caseNumber: text("case_number").notNull().unique(),
    numberClientId: text("number_client_id")
      .notNull()
      .references(() => clients.id),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id),
    channelId: text("channel_id")
      .notNull()
      .unique()
      .references(() => channels.roomId),
    requestId: text("request_id").notNull().unique(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    dueDate: text("due_date"),
    status: text("status", { enum: ["active", "closed"] })
      .notNull()
      .default("active"),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    approvedBy: text("approved_by")
      .notNull()
      .references(() => users.id),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull().default(nowUtc),
    updatedAt: text("updated_at").notNull().default(nowUtc),
  },
  (t) => [
    check(
      "cases_case_number_check",
      // D1 は GLOB のパターンの長さに上限があるため、英字・日付・連番の部分ごとに確かめる
      sql`length(${t.caseNumber}) = 15 and substr(${t.caseNumber}, 1, 3) glob '[A-Z][A-Z][A-Z]' and substr(${t.caseNumber}, 4, 1) = '-' and substr(${t.caseNumber}, 5, 6) glob '[0-9][0-9][0-9][0-9][0-9][0-9]' and substr(${t.caseNumber}, 11, 1) = '-' and substr(${t.caseNumber}, 12, 4) glob '[0-9][0-9][0-9][0-9]'`,
    ),
    check("cases_status_check", sql`${t.status} in ('active', 'closed')`),
    index("cases_client_id_title_idx").on(t.clientId, t.title),
  ],
);

export const caseDepartments = sqliteTable(
  "case_departments",
  {
    caseId: text("case_id")
      .notNull()
      .references(() => cases.id),
    departmentId: text("department_id")
      .notNull()
      .references(() => departments.id),
  },
  (t) => [
    primaryKey({ columns: [t.caseId, t.departmentId] }),
    index("case_departments_department_id_idx").on(t.departmentId),
  ],
);

// 案件番号の連番（取引先ごと・日本時間の西暦の年ごと）。案件を消しても戻さない（C-117）
export const caseNumberSequences = sqliteTable(
  "case_number_sequences",
  {
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id),
    year: integer("year").notNull(),
    lastNumber: integer("last_number").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.clientId, t.year] }),
    check(
      "case_number_sequences_last_number_check",
      sql`${t.lastNumber} between 1 and 9999`,
    ),
  ],
);

// チャンネルのアーカイブの記録（#143）。アーカイブ1回ごとに1行。今アーカイブ中かは channels.deleted_at を正とする。
// 通知の target_id がこの行を指すため、再アーカイブしても古い通知はその回の理由を引ける。復元では行を消さずに閉じる
export const channelArchiveEvents = sqliteTable(
  "channel_archive_events",
  {
    id: text("id").primaryKey(),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.roomId),
    archivedBy: text("archived_by")
      .notNull()
      .references(() => users.id),
    archivedAt: text("archived_at").notNull(),
    reason: text("reason"),
    restoredBy: text("restored_by").references(() => users.id),
    restoredAt: text("restored_at"),
  },
  (t) => [
    check(
      "channel_archive_events_reason_check",
      sql`${t.reason} is null or length(${t.reason}) between 1 and 500`,
    ),
    check(
      "channel_archive_events_restored_check",
      sql`(${t.restoredAt} is null) = (${t.restoredBy} is null)`,
    ),
    // 開いている（復元していない）記録は、チャンネルごとに1つだけ
    uniqueIndex("channel_archive_events_open_unique")
      .on(t.channelId)
      .where(sql`${t.restoredAt} is null`),
    index("channel_archive_events_channel_id_archived_at_idx").on(
      t.channelId,
      t.archivedAt,
    ),
  ],
);

// 書き込み中の報告（#501。C-249・ADR-0052）。端末のタブ（ページを開くたびの UUID）ごとに1行で、最後に採用した報告の番号・状態・時刻を持つ。
// 本文・欄の種類・氏名は持たない。古い行は報告の書き込みの機会に消す（10分）。アーカイブでは消さずに ended にする（番号の守りを残すため）。
// 外部キーを CASCADE にして、チャンネルの物理削除と利用者の削除（cleanup.sql）で一緒に消す。人数・掃除は channel_id で絞るので、主キーの索引で足りる
export const channelComposers = sqliteTable(
  "channel_composers",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.roomId, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tabId: text("tab_id").notNull(),
    seq: integer("seq").notNull(),
    state: text("state", { enum: ["composing", "ended"] }).notNull(),
    reportedAtMs: integer("reported_at_ms").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.userId, t.tabId] }),
    check("channel_composers_seq_check", sql`${t.seq} >= 1`),
    check(
      "channel_composers_state_check",
      sql`${t.state} in ('composing', 'ended')`,
    ),
  ],
);

// アーカイブ前の呼びかけ（#501 PR-B2。C-239・C-249・ADR-0054）。「待つ」を押すたびに端末が作る wait_id ごとに1行（待機1回）。
// expires_at_ms は、停止していない行では印を出す期限（最後に採用した開始・延長 + 30秒）、停止した行では停止の時刻（掃除の起点）。
// 停止しても行は消さず10分残し、遅れて届いた同じ回の開始・延長を断る。索引は主キーだけ（印・掃除は channel_id で絞る）
export const channelCloseCalls = sqliteTable(
  "channel_close_calls",
  {
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.roomId, { onDelete: "cascade" }),
    calledBy: text("called_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    waitId: text("wait_id").notNull(),
    expiresAtMs: integer("expires_at_ms").notNull(),
    stopped: integer("stopped").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.channelId, t.calledBy, t.waitId] }),
    check("channel_close_calls_stopped_check", sql`${t.stopped} in (0, 1)`),
  ],
);

// 案件の TODO（#149）。削除は論理削除（5-4 AC-12・AC-13 が削除後の閲覧と復元を求めるため）。
// recorded_assignee_* は担当した時点の人と表示名で、現在の担当が外れても残す（5-4 AC-6・C-74）。completed_assignee_* は完了した時の担当（AC-11）
export const caseTodos = sqliteTable(
  "case_todos",
  {
    id: text("id").primaryKey(),
    caseId: text("case_id")
      .notNull()
      .references(() => cases.id),
    title: text("title").notNull(),
    assigneeId: text("assignee_id").references(() => users.id),
    recordedAssigneeId: text("recorded_assignee_id").references(() => users.id),
    recordedAssigneeName: text("recorded_assignee_name"),
    completedAssigneeId: text("completed_assignee_id").references(
      () => users.id,
    ),
    completedAssigneeName: text("completed_assignee_name"),
    isDone: integer("is_done").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    deletedAt: text("deleted_at"),
    deletedBy: text("deleted_by").references(() => users.id),
  },
  (t) => [
    check("case_todos_is_done_check", sql`${t.isDone} in (0, 1)`),
    check(
      "case_todos_assignee_check",
      sql`${t.assigneeId} is null or (${t.recordedAssigneeId} is not null and ${t.assigneeId} = ${t.recordedAssigneeId})`,
    ),
    check(
      "case_todos_recorded_assignee_check",
      sql`(${t.recordedAssigneeId} is null) = (${t.recordedAssigneeName} is null)`,
    ),
    check(
      "case_todos_completed_assignee_check",
      sql`(${t.completedAssigneeId} is null) = (${t.completedAssigneeName} is null) and (${t.isDone} = 1 or ${t.completedAssigneeId} is null)`,
    ),
    check(
      "case_todos_deleted_check",
      sql`(${t.deletedAt} is null) = (${t.deletedBy} is null)`,
    ),
    index("case_todos_case_id_id_idx").on(t.caseId, t.id),
    // 無効化（全案件）で、外れた人が担当の TODO を探すため（#149 の 149-D。決定 Q6）
    index("case_todos_assignee_id_id_idx").on(t.assigneeId, t.id),
  ],
);

// TODO の変更の記録（#149。5-4 AC-10〜AC-13）。書き換えない・消さない。監査ログとは別の業務のデータ（S-17 で参加者に見せる）
export const caseTodoEvents = sqliteTable(
  "case_todo_events",
  {
    id: text("id").primaryKey(),
    todoId: text("todo_id")
      .notNull()
      .references(() => caseTodos.id),
    caseId: text("case_id")
      .notNull()
      .references(() => cases.id),
    kind: text("kind", {
      enum: [
        "create",
        "title_change",
        "assignee_change",
        "complete",
        "uncomplete",
        "delete",
        "restore",
        "auto_unassign",
      ],
    }).notNull(),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id),
    title: text("title"),
    previousTitle: text("previous_title"),
    assigneeId: text("assignee_id"),
    assigneeName: text("assignee_name"),
    previousAssigneeId: text("previous_assignee_id"),
    previousAssigneeName: text("previous_assignee_name"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    check(
      "case_todo_events_kind_check",
      sql`${t.kind} in ('create', 'title_change', 'assignee_change', 'complete', 'uncomplete', 'delete', 'restore', 'auto_unassign')`,
    ),
    index("case_todo_events_todo_id_id_idx").on(t.todoId, t.id),
  ],
);
