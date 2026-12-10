// サイドバー・ドロワー・下部メニューの項目の定義。固定のリンクを足す場所は、この1か所だけ。
// データを取るセクション（チャンネル・DM・案件など）は、機能の部品を SidebarNav.tsx の決まった位置に差し込む（docs/design/app-shell.md）。

// 権限ID。セッションの応答に権限が入るまで、型は文字列として扱う（権限の一覧はバックエンドが持つ）
export type Permission = string;

export type NavItem = {
  id: string;
  label: string;
  to: string;
};

export type AdminNavItem = NavItem & {
  requires: Permission;
  matchesSearch?: (search: URLSearchParams) => boolean;
};

export type AdminNavGroup = {
  id: "approval" | "account" | "department" | "master-log";
  label: string;
  items: AdminNavItem[];
};

export const homeNavItem: NavItem = { id: "home", label: "ホーム", to: "/" };

// 通知（S-14）。サイドバーには置かず、ヘッダーのベル（パソコン幅）と下部メニュー（スマホ幅）から開く
export const notificationsNavItem: NavItem = {
  id: "notifications",
  label: "通知",
  to: "/notifications",
};

// DM（S-06 の入口）。ダイレクトメッセージはログイン後の全員が使える（権限の条件は付けない）。サイドバーでは DmSection が出し、下部メニューでは固定のリンクにする
export const dmsNavItem: NavItem = { id: "dms", label: "DM", to: "/dms" };

// メッセージの検索（S-15）への入口。768px 未満はヘッダーに検索欄を出さないため、ドロワーの先頭に置く（SidebarNav には置かない。パソコンはヘッダーに検索欄がある）
export const searchNavItem: NavItem = {
  id: "search",
  label: "メッセージを検索",
  to: "/search",
};

export const primaryNavItems: NavItem[] = [
  homeNavItem,
  { id: "channels", label: "チャンネルを探す", to: "/channels" },
  { id: "members", label: "社員一覧", to: "/members" },
  // 自分が関わるスレッドの一覧（S-35）。ログイン後の全員が使える（権限の条件は付けない）
  { id: "threads", label: "スレッド", to: "/threads" },
  // 案件一覧（S-16。#147）。ログイン後の全員が見られる（権限の条件は付けない）。案件の作成の申請（S-18）は S-16 から開く
  { id: "cases", label: "案件", to: "/cases" },
  {
    id: "personal-space",
    label: "自分専用の整理スペース",
    to: "/personal-space",
  },
];

// 管理メニューの4つのまとまり。項目は、画面を作る後続のIssueが items に足す
export const adminNavGroups: AdminNavGroup[] = [
  {
    id: "approval",
    label: "承認",
    items: [
      {
        id: "channel-approvals",
        label: "チャンネル承認",
        to: "/channel-approvals",
        requires: "perm.channel.request.approve.owner",
      },
      // 案件作成の承認（S-29。#146）。全体管理者かいずれかの部署のオーナー
      {
        id: "case-approvals",
        label: "案件承認",
        to: "/case-approvals",
        requires: "perm.case.request.approve",
      },
      {
        id: "emergency-deletion-review",
        label: "緊急削除の申請",
        to: "/emergency-deletion-requests",
        requires: "perm.announcement.edit_delete",
        matchesSearch: (search) => search.get("view") !== "mine",
      },
      {
        id: "emergency-deletion-mine",
        label: "自分の緊急削除の申請",
        to: "/emergency-deletion-requests?view=mine",
        requires: "perm.workspace.manage",
        matchesSearch: (search) => search.get("view") === "mine",
      },
    ],
  },
  {
    id: "account",
    label: "アカウント",
    items: [
      {
        id: "accounts",
        label: "アカウント管理",
        to: "/accounts",
        requires: "perm.account.create",
      },
    ],
  },
  {
    id: "department",
    label: "部署",
    items: [
      {
        id: "departments",
        label: "部署管理",
        to: "/departments",
        requires: "perm.workspace.create",
      },
      // チャンネル管理（S-39。#143-b）。全体管理者かいずれかの部署のオーナー
      {
        id: "channel-management",
        label: "チャンネル管理",
        to: "/channel-management",
        requires: "perm.channel.edit",
      },
      {
        id: "channel-folders",
        label: "共通フォルダ",
        to: "/channel-folders",
        requires: "perm.channel.folder.manage",
      },
    ],
  },
  {
    id: "master-log",
    label: "マスタ・記録",
    items: [
      {
        id: "clients",
        label: "取引先管理",
        to: "/clients",
        requires: "perm.client.manage",
      },
      {
        id: "audit-logs",
        label: "監査ログ",
        to: "/audit-logs",
        requires: "perm.audit_log.view",
      },
    ],
  },
];

// アーカイブ（S-38。#143-b）。管理メニューの外に、独立して置く（C-124）。全体管理者かいずれかの部署のオーナー
export const archiveNavItem: AdminNavItem = {
  id: "archive",
  label: "アーカイブ",
  to: "/archive",
  requires: "perm.channel.delete",
};

/** 持っている権限の項目だけを残し、項目が0件のまとまりは除く。定義は書き換えない */
export function visibleAdminGroups(
  groups: readonly AdminNavGroup[],
  permissions: ReadonlySet<Permission>,
): AdminNavGroup[] {
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => permissions.has(item.requires)),
    }))
    .filter((group) => group.items.length > 0);
}
