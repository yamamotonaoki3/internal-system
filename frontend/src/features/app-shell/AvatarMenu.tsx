// アバターメニュー（ネイティブ popover）。
// ヘッダーのアバター（768px以上）と下部メニューの「自分」（768px未満）が、同じ1つの popover を開く。
// 開閉・Esc・外側クリック・最前面は popover="auto" とボタンの popoverTarget に任せる。role="menu" は使わない（矢印キーの約束を作らないため）。
// 中身の並びは プロフィール設定 → ステータス（5種類）→ パスワードを変更 → ログアウト。ヘッダーのステータスの popover とは、同時に1つだけ開く（popover="auto"）。
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type ToggleEvent,
} from "react";
import { Button } from "../../components/Button";
import { Link, useLocation } from "react-router";
import { LogoutButton } from "../auth/components/LogoutButton";
import { useSession } from "../auth/hooks/useSession";
import {
  isTemporaryRefreshError,
  StatusPicker,
  UserAvatar,
  useMyProfile,
} from "../profile";
import { DESKTOP_QUERY, focusMainContent } from "./main-content";

const AVATAR_MENU_ID = "avatar-menu";

const AvatarMenuContext = createContext<{ expanded: boolean } | null>(null);

// 開いていれば閉じ、フォーカスが失われる場合だけ本文へ移す
function closeAndRestoreFocus(panel: HTMLElement | null, tracked: boolean) {
  // toggle イベントは非同期で届くため、開いた直後に幅が変わると追跡が遅れる。その分は :popover-open で補う
  if (panel === null) return;
  if (!tracked && !panel.matches(":popover-open")) return;
  panel.hidePopover();
  const active = document.activeElement;
  const focusLost =
    active === null ||
    active === document.body ||
    (active instanceof HTMLElement &&
      (panel.contains(active) ||
        active.getAttribute("popovertarget") === AVATAR_MENU_ID));
  // 他の有効な要素にフォーカスがあるときは奪わない
  if (focusLost) focusMainContent();
}

export function AvatarMenuProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  // :popover-open には頼らず、toggle イベントの newState で開閉を追う
  const openRef = useRef(false);

  function handleToggle(event: ToggleEvent<HTMLDivElement>) {
    const open = event.nativeEvent.newState === "open";
    openRef.current = open;
    setExpanded(open);
  }

  // 開いたまま 768px の境界を越える（どちらの向きでも）と、起動したボタンが非表示になる。メニューを閉じ、フォーカスが失われないよう本文へ移す。
  // 非表示になったボタンのフォーカスは、ブラウザが先に body へ外すため、開閉は newState の追跡で判定する
  useEffect(() => {
    const query = window.matchMedia(DESKTOP_QUERY);
    function handleChange() {
      closeAndRestoreFocus(panelRef.current, openRef.current);
    }
    query.addEventListener("change", handleChange);
    return () => query.removeEventListener("change", handleChange);
  }, []);

  // メニュー内のリンクで画面が変わっても popover は残るため、場所が変わったら閉じる（初回表示では何もしない）
  const pathname = location.pathname;
  const previousPathname = useRef(pathname);
  useEffect(() => {
    if (previousPathname.current === pathname) return;
    previousPathname.current = pathname;
    closeAndRestoreFocus(panelRef.current, openRef.current);
  }, [pathname]);

  return (
    <AvatarMenuContext value={{ expanded }}>
      {children}
      <div
        id={AVATAR_MENU_ID}
        ref={panelRef}
        popover="auto"
        onToggle={handleToggle}
        className="inset-auto bottom-16 right-2 w-72 max-w-full rounded-md border border-border bg-surface p-3 text-text shadow-float md:bottom-auto md:top-12"
      >
        <Link to="/profile" className="mb-2 block text-primary underline">
          プロフィール設定
        </Link>
        <StatusPicker />
        <Link
          to="/password"
          state={{ from: location.pathname + location.search + location.hash }}
          className="mb-2 block text-primary underline"
        >
          パスワードを変更
        </Link>
        <LogoutButton />
      </div>
    </AvatarMenuContext>
  );
}

/** アバターメニューを開くボタン。variant="avatar" はヘッダー用、"self" は下部メニューの「自分」 */
export function AvatarMenuTrigger({ variant }: { variant: "avatar" | "self" }) {
  const context = useContext(AvatarMenuContext);
  const { data } = useSession();
  const profile = useMyProfile();
  if (context === null) {
    throw new Error("AvatarMenuTrigger は AvatarMenuProvider の中で使う");
  }
  if (data === undefined) return null;
  const common = {
    popoverTarget: AVATAR_MENU_ID,
    "aria-controls": AVATAR_MENU_ID,
    "aria-expanded": context.expanded,
    variant: "ghost",
  } as const;
  if (variant === "self") return <Button {...common}>自分</Button>;
  const name = data.user.displayName;
  const avatarVersion =
    profile.isError && !isTemporaryRefreshError(profile.error)
      ? null
      : (profile.data?.avatarVersion ?? null);
  return (
    <Button {...common} aria-label={`アカウントメニュー（${name}）`}>
      <UserAvatar
        userId={data.user.id}
        displayName={name}
        avatarVersion={avatarVersion}
        size="sm"
        decorative
      />
    </Button>
  );
}
