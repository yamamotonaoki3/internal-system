# 設計書：共通レイアウトの骨格（S-01）

Issue #121（親 #108）で実装した、ログイン後の全画面が使う枠（ヘッダー・サイドバー・本文・下部メニュー・ドロワー・アバターメニュー）の設計。後続のIssueが、**サイドバーの項目・ヘッダーの部品などを足す場所と書き方**を迷わないようにするための文書。コードは書き写さず、ファイル名・関数名・部品の名前で指す。

## 目的と範囲

- ログイン後の全画面が同じ枠（ヘッダー・サイドバー・本文）を使えるようにし、各機能の画面は本文（`<Outlet />`）の中身だけを作ればよい形にする
- 未ログインの利用者はログイン画面（S-02）へ移す（既存の`RequireAuth`が行う）
- 画面の見た目の基準（トークン・部品・768pxの境目）は [style-foundation.md](style-foundation.md) に従う。ライブラリは追加していない（ドロワーはネイティブの`<dialog>`、アバターメニューはネイティブの`popover`）
- S-01の実装ではバックエンドを変更していない。後続の#123では認証応答に`SessionInfo`が加わった（[auth-session.md](auth-session.md)）

### 要件（S-01）との対応表

要件は `docs/requirements/screens.md` の S-01（表の50行目と「S-01」の節、3.1・3.2）。「担当 Issue なし」は、今のIssue一覧に担当が無いもの。

| S-01の要件 | このIssueでの扱い | 後続の担当 |
| --- | --- | --- |
| 枠（ヘッダー・サイドバー・本文・下部メニュー）、ランドマーク、スキップリンク | **作った** | — |
| ログイン後の最初の本文：「ようこそ、{表示名}さん」と短い案内（画面幅で文言が違う） | **作った**（`HomePage`・`WelcomeMessage`） | — |
| ロゴ（ホームへのリンク） | **作った** | — |
| スマホのドロワー | **作った** | — |
| アバターメニュー | **作った**。ヘッダーのアバターと下部メニューの「自分」が同じメニューを開き、パスワード変更とログアウトを行う。**Issue #130で、「プロフィール設定」リンクとステータスの切り替えを足した**（並びは下の「アバターメニュー」） | アバター画像は #141 |
| 管理メニュー（4つのまとまり・まとまりごとの開閉・権限のある項目だけ・項目0なら見出しごと出さない） | **仕組みだけ作った**（権限は空で、今は誰にも出ない）。まとまりの見出しの定義と、出し分けの関数と、開閉（`<details>`）まで | 項目の追加は、最初の管理画面のIssue（#126・#131・#125のうち最初）。`account`のまとまりには、Issue #199で「アカウント管理」（`perm.account.create`を要求。`/accounts`）を足した。`department`のまとまりには、Issue #196で「部署管理」を足した。`approval`のまとまりには、Issue #131で「チャンネル承認」（`perm.channel.request.approve.owner`を要求。`/channel-approvals`）を足した。ほかのまとまりは、取引先管理を除き項目0件のまま（[accounts.md](accounts.md)、[channel-requests.md](channel-requests.md)） |
| 下部メニュー | **ホーム・DM・通知・「自分」**（DM はIssue #136で作った。通知はIssue #124） | #147の147-Aでは、案件はサイドバーにだけ足し、下部メニューには足していない（足すかどうかは未決定） |
| チャンネル（会社・自部署・他部署のセクション） | 作らない（#121の時点）。**Issue #200で、「参加中のチャンネル」の1セクションと、固定リンク「チャンネルを探す」（S-09）を足した**。会社・自部署・他部署のセクション分けは、まだ行っていない | セクション分けは #132・#133・#144・#142・#125 |
| ダイレクトメッセージ・「新しいDM」 | 作らない（#121の時点）。**Issue #136で作った**（サイドバーの`DmSection`。[dms.md](dms.md)） | — |
| 案件のセクション | 作らない（#121の時点）。**Issue #147（147-A）で作った**（サイドバーの`CaseSidebarSection`。見出し「案件」の下に参加している進行中の案件の最初の1ページを出し、件名を押すとS-17へ移る。`SidebarNav.tsx`のDMのセクションの次の1か所で呼ぶ。読み込み中・エラー・0件はこの部品の中に出し、枠全体は壊さない。[cases.md](cases.md)） | — |
| スレッド一覧 | 作らない（#121の時点）。**Issue #137で作った**（`primaryNavItems`に「スレッド」（`/threads`、S-35）を足した。権限の条件は付けない。サイドバーに未読の合計は出さない（#240で検討）。[threads.md](threads.md)） | — |
| 自分専用の整理スペース | 作らない | #144 |
| アーカイブの項目（全体管理者・担当部署のオーナーだけ） | 作らない（#121の時点）。**Issue #143の143-bで作った**（サイドバーの下の方、管理メニューの外の独立した項目。`navigation.ts`の`archiveNavItem`を、`SidebarNav.tsx`が`AdminMenu`の下に、`perm.channel.delete`を持つときだけ出す。ドロワーにも同じ部品で出る。S-38を開く。[channels.md](channels.md)） | 案件のアーカイブの行は #151 |
| ヘッダーの検索 | 作らない（#121の時点）。**Issue #155の155-Aで作り、Issue #337で、768px未満では出さない形にした**（`HeaderSearch`。768px以上だけ、検索欄とボタン「メッセージを検索」を出す。768px未満の入口は、ドロワーの先頭のリンク。[search.md](search.md)） | スマホ幅のヘッダーに置く、アイコンだけの検索ボタンは後の Issue |
| ヘッダーの通知 | 作らない（#121の時点）。**Issue #124で作った**（`NotificationBell`。押すとS-14へ直接移る。[notifications.md](notifications.md)） | — |
| 下部メニューの「通知」 | 作らない（#121の時点）。**Issue #124で作った**（ホーム → 通知 → 自分）。**Issue #136で「DM」を足した**（ホーム → DM → 通知 → 自分） | — |
| ヘッダーのステータスボタン | 作らない（#121の時点）。**Issue #130で作った**（`StatusButton`。[profile-status.md](profile-status.md)） | — |
| 社員一覧（S-20）のナビ | **Issue #130で、`primaryNavItems`に「社員一覧」（`/members`）を足した** | — |
| スレッド一覧（S-35）のナビ | **Issue #137で、`primaryNavItems`に「スレッド」（`/threads`）を足した**（社員一覧の次。ログイン後の全員が使える） | — |
| 案件の作成の申請（S-18）のナビ | **Issue #146（146-A）で、`primaryNavItems`に「案件の申請」（`/case-requests`）を足した**（スレッドの次。全員に出す。権限の条件は付けない。案件一覧（S-16）ができるまでの仮の入口）。**Issue #147（147-A）で、この項目を「案件」（`/cases`。S-16）に置き換えた**（同じ位置。全員に出す。権限の条件は付けない。S-18へは、S-16の「案件の作成を申請」から行く）。設計は[cases.md](cases.md)と[case-requests.md](case-requests.md) | — |
| 他部署の拠点ラベルの印 | 作らない | 担当 Issue なし（C-119 の細部が未決定） |
| 再接続の表示 | 作らない | 担当 Issue なし |

- 動かない仮の項目（押しても何も起きないボタン・準備中のリンク）は置かない。足す場所と書き方だけを、この文書の「後続のIssueが足す場所と書き方」に書く
- 要件の食い違いとして、`screens.md` は下部ナビを5項目と書くが、今は2項目（残りは上の表の後続Issueが足す）

## 構成（ファイルと役割）

置き場所は `frontend/src/features/app-shell/`（以下、ファイル名だけ書く）。

| ファイル | 役割 |
| --- | --- |
| `AppShell.tsx` | レイアウトルートの要素。スキップリンク・`Header`・`Sidebar`・`<main id="main-content" tabIndex={-1}>`（`<Outlet />`）・`MobileNav`・`Drawer`を並べ、`AvatarMenuProvider`で包む。ドロワーの開閉は`useState`で持つ。`body`の左右の余白（ログイン前の画面用）を打ち消して画面いっぱいに広げる【Issue #239：`Header`の直下に、ログアウトの失敗の案内`LogoutFailureNotice`（`features/auth`から公開）を置く。アバターメニュー（popover）は離脱の確認の`showModal()`で閉じ、メニューの中の失敗表示が隠れるため。依存の向きは`app-shell → auth`。[drafts.md](drafts.md)。元の記述は残す】【Issue #338：ヘッダーの下に、資格を失って読み込み直した後の知らせ`AccessLossNotice`（`features/access-loss`から公開）を置く。出す・捨てる判定は`access-loss`が持ち、ここは置き場所だけ。依存の向きは`app-shell → access-loss`。[access-loss.md](access-loss.md)】【#355（C-215）：現在の並びは `Header` → `LogoutFailureNotice` → `SessionCheckFailureNotice` → `AccessLossNotice`。セッションの失敗の知らせは `features/auth/index.ts` から使い、表示の判定は認証の機能が持つ】 |
| `Header.tsx` | `<header>`。左にメニューボタン（768px未満だけ）とロゴ、右に通知（`NotificationBell`。未読の件数の印つきのリンクで、S-14へ直接移る。`StatusButton`の前。Issue #124）とステータスのボタン（`StatusButton`。全幅で出す。取得済みのデータがない場合は灰色の丸と読み上げ名を出す。Issue #130）とアバターのボタン（768px以上だけ） |
| `Sidebar.tsx` | `<nav aria-label="メインメニュー">`。768px以上だけ表示。中身は`SidebarNav` |
| `SidebarNav.tsx` | サイドバーとドロワーが共用するメニューの中身。参加中のチャンネルのセクション（`JoinedChannelsSection`。Issue #200）、その直後のダイレクトメッセージのセクション（`DmSection`。Issue #136）、`primaryNavItems`のリンク、下部の`AdminMenu` |
| `AdminMenu.tsx` | 管理メニュー。`visibleAdminGroups`の結果が0件なら何も描画しない。まとまりごとの開閉は`<details>`と`<summary>` |
| `MobileNav.tsx` | `<nav aria-label="下部メニュー">`。768px未満だけ表示。「ホーム」「DM」（Issue #136。`/dms`へのリンク）「通知」（Issue #124。`/notifications`へのリンク）のリンクと「自分」（アバターメニューを開くボタン） |
| `Drawer.tsx` | スマホのメニュー。ネイティブ`<dialog>`を`showModal()`で開く。`<nav aria-label="メインメニュー">`の中は、先頭に検索（S-15）へのリンク「メッセージを検索」（`navigation.ts`の`searchNavItem`。押すと閉じる。Issue #337）、その後ろに`SidebarNav` |
| `AvatarMenu.tsx` | `AvatarMenuProvider`（popover本体と開閉状態）と`AvatarMenuTrigger`（開くボタン。`variant`が`avatar`ならヘッダー用、`self`なら下部メニューの「自分」）。中身は、`/profile`へのリンク「プロフィール設定」、`StatusPicker`（ステータスの切り替え）、`/password`へのリンク、`LogoutButton`の順（Issue #130。`StatusPicker`は`features/profile/index.ts`から使う） |
| `navigation.ts` | 固定リンクの定義の**唯一の登録場所**。型`NavItem`・`AdminNavItem`・`AdminNavGroup`・`Permission`、`homeNavItem`・`dmsNavItem`（DM。サイドバーでは`DmSection`が出すため、下部メニューが使う。Issue #136）・`notificationsNavItem`（通知。サイドバーには置かず、ヘッダーのベルと下部メニューが使う。Issue #124）・`searchNavItem`（メッセージの検索。`SidebarNav`には置かず、`Drawer.tsx`の先頭だけが使う。パソコン幅はヘッダーに検索欄があるため。Issue #337）・`primaryNavItems`（ホーム・「チャンネルを探す」（Issue #200）・「社員一覧」（Issue #130）など。「案件」の次に全員向けの[自分専用の整理スペース](personal-space.md)を置く。Issue #420）・`adminNavGroups`、純粋関数`visibleAdminGroups` |
| `nav-link-classes.ts` | リンクの見た目のクラスの固定の表`NAV_LINK_CLASSES`（現在のページは色だけでなく太字でも示す） |
| `main-content.ts` | `MAIN_CONTENT_ID`（本文のid）・`DESKTOP_QUERY`（768px以上のメディアクエリ）・`focusMainContent`（幅の変更でメニューを閉じたときのフォーカスの移し先） |

関連する既存のファイルの変更：

| ファイル | 変更 |
| --- | --- |
| `frontend/src/App.tsx` | `RequireAuth`の中に`ReauthProvider`と`AppShell`を置いたレイアウトルートを作り、`HomePage`・`PasswordChangePage`・`NotFoundPage`を子にする。`/login`・`/setup`は枠の外 |
| `frontend/src/pages/HomePage.tsx` | `PageLayout`と`RequireAuth`を外した。`h1`「ホーム」と`WelcomeMessage`だけ（`main`は`AppShell`が持つため二重にしない） |
| `frontend/src/features/auth/components/WelcomeMessage.tsx` | `LogoutButton`を外し（アバターメニューへ移動）、案内文を画面幅で出し分けて2つ出す（768px以上は「サイドバーから…」、未満は「メニューから…」。両方がDOMにあり、CSSで出し分ける） |
| `frontend/src/features/auth/components/RequireAuth.tsx` | 確認中・確認できない・初回パスワード変更を`PageLayout`（`narrow`）で包む（下の「認証ガード」） |
| `frontend/src/pages/PasswordChangePage.tsx` | S-04。`safeReturnPath`で安全なアプリ内戻り先を選び、成功・キャンセル後に戻る |
| `frontend/src/components/Button.tsx` | `variant`に`ghost`（枠も背景もない見た目）を追加 |
| `frontend/src/test/setup.ts` | jsdomにないブラウザ機能の最小のスタブ（`matchMedia`・`<dialog>`・popover） |

## 画面の構造

- ランドマーク：`header`（banner）、`nav`（名前「メインメニュー」と「下部メニュー」）、`main`（1つだけ）
- スキップリンク「本文へ移動」：最初のTabで見え（`sr-only`を`focus:not-sr-only`で解除）、Enterで`#main-content`にフォーカスを移す
- 768px以上（パソコン表示）：左にサイドバー、ヘッダー右に検索欄とボタン「メッセージを検索」（`HeaderSearch`）、ステータスのボタン（色つきの丸＋文字）とアバターのボタン。メニューボタンと下部メニューは出ない
- 768px未満（スマホ表示）：サイドバーは出ず、ヘッダー左に「メニューを開く」ボタン、ヘッダー右にステータスのボタン（色つきの丸だけ。文字は読み上げ用に残す）、下に下部メニュー（ホーム・自分）。ヘッダーに検索欄・検索ボタンは出さず（高さ48を保つため）、検索はドロワーの先頭のリンクから開く。ヘッダーにアバターは出さず、「自分」から同じアバターメニューを開く
- 表示の切り替えは、メディアクエリではなくTailwindの`md:`のクラスで行う（`hidden md:block`など）。そのため、jsdomでは両方がDOMに描画される（単体テストはロールと名前で絞る）。実際の出し分けはE2Eで確かめる
- 現在のページのリンクは`aria-current="page"`と、太字・背景色で示す

## 後続のIssueが足す場所と書き方

**書き方は、データを取るかどうかで分ける。**

### サイドバーの項目

| 足すもの | 足す場所と書き方 |
| --- | --- |
| データを取らない固定のリンク | `navigation.ts`の`primaryNavItems`に`NavItem`（`id`・`label`・`to`）を1つ足す。`SidebarNav`・ドロワーに同時に出る |
| 管理項目 | `navigation.ts`の`adminNavGroups`の該当するまとまり（`approval`・`account`・`department`・`master-log`）の`items`に`requires`（必要な権限ID）つきで足す。`AdminMenu`が権限で出し分ける |
| データを取るセクション（会社・自部署・他部署のチャンネル、DM、案件） | その機能のフォルダ（`features/<機能>/components/`）に部品を作り、`SidebarNav.tsx`の「ここに差し込む」のコメントの位置に**1行で**差し込む。並び順は、会社 → 自部署 → 他部署 → DM → 案件。**実例（Issue #200）**：`features/channels/components/JoinedChannelsSection.tsx`を、`SidebarNav.tsx`の「ここに差し込む」の位置に1行で差し込んだ。リンクの見た目は枠が決めるため、`navLinkClassName`（`nav-link-classes.ts`を使う）を引数で渡し、機能から枠を参照しない。取得に失敗しても枠は壊さず、このセクションの中にエラーを出す。詳細は [channels.md](channels.md)。**実例（Issue #136）**：`features/dms/components/DmSection.tsx`を、`JoinedChannelsSection`の直後に1行で差し込んだ（見出し・「＋ 新しいDM」・DM の一覧・「DMの一覧」へのリンク。詳細は [dms.md](dms.md)）。**Issue #237で、`JoinedChannelsSection`と`DmItems`に、部屋ごとの未読の件数（`features/unread`の`RoomLinkLabel`）を足した。`SidebarNav.tsx`・`MobileNav.tsx`・`navigation.ts`・`Header.tsx`は変えていない。下部メニューに合計の件数は出さない（#240）。詳細は [unread.md](unread.md)** |
| スレッド一覧（S-35）・整理スペース（S-33） | 固定のリンクなので、`primaryNavItems`に足す |
| アーカイブ | 管理の外の独立した項目（全体管理者と担当部署のオーナーだけ）。区切りを置いて、管理メニューの上に出す。権限による出し分けは、アーカイブを担当するIssueで決める（細部は未決定） |

- 並び順の全体：データのセクション（会社・自部署・他部署 → DM → 案件）→ スレッド一覧 → 整理スペース → （区切り）→ アーカイブ → 管理
- ルートは`frontend/src/App.tsx`のレイアウトルートの子（`<Route index ... />`の隣）に足す。画面は`frontend/src/pages/`に置く。`/login`・`/setup`のような枠なしの画面は、レイアウトルートの外に置く
- 項目の`id`は安定した文字列にする（`key`に使う）。クラスは`nav-link-classes.ts`の表を使い、新しいクラスを文字列連結で作らない

### ヘッダー右の部品

- `Header.tsx`の右側に、**検索 → 通知 → ステータス → アバター**の順で、1行ずつ足す（今は検索（Issue #155。`HeaderSearch`）・通知（Issue #124）・ステータス（Issue #130）・アバター）。通知は`NotificationBell`で、`features/notifications/index.ts`を通して使う。ステータスは`StatusButton`で、popoverで5種類と戻り予定を選ぶ（`StatusPicker`のヒント文：入力してから種類を押すと一緒に送る／同じ種類をもう一度押すと戻り予定だけ変える／在席を選ぶと消える）。アバターメニューと同じ`popover="auto"`なので、同時に開くのは1つだけ
- スマホ幅での扱い：検索はヘッダーに出さず（`HeaderSearch`が、検索の form ごと、768px未満では隠れる。`hidden md:block`）、ドロワーの先頭のリンク「メッセージを検索」から開く（Issue #337）。ヘッダーに置くアイコンだけの検索ボタンは後の Issue（通知のアイコン化と一緒に）。通知は今は文字のまま（アイコン化は後続）、ステータスは色つきの丸だけ。アバターはヘッダーに出さず、下部メニューの「自分」から開く（今の作りと同じ）
- Issue #440（C-226）で、ヘッダーの `useMyProfile` は表示中かつ通信できる間に 30 秒ごとに取り直す。前のデータがある状態で一時的に失敗すると、`StatusButton` が全幅で印「!」を添え、読み上げ名に取得失敗を加える。ヘッダーとアバターメニューの `StatusPicker` の先頭に知らせを出す

### アバターメニューの項目

- `AvatarMenu.tsx`の`AvatarMenuProvider`の中の、popoverの中身に足す。順は **プロフィール（S-19）→ ステータス → パスワード変更（S-04）→ ログアウト（最後）**。Issue #130で、プロフィール設定のリンクとステータス（`StatusPicker`）を足し、この順になった
- 項目が増えても、ヘッダーと「自分」は同じ1つのpopoverを開く。アバターメニューのpopoverを2つ作らない（ヘッダーのステータスボタンのpopoverは別で、アバターメニューと同時には開かない）
- `AvatarMenuTrigger` は一時的な取得失敗でも、前の `avatarVersion` で画像を表示する。401・403・404 または画像の版が得られていない場合は、頭文字に戻す（Issue #440）

### 下部メニュー

- `MobileNav.tsx`に、**ホーム → DM → 案件 → 通知**の順で足す（DM（Issue #136）・通知（Issue #124）は追加済み。今は「ホーム」「DM」「通知」「自分」）。「自分」は常に最後に固定する

## 管理メニューの仕組みと権限の扱い

- `visibleAdminGroups(groups, permissions)`は、持っている権限の項目だけを残し、項目が0件のまとまりを除く。定義は書き換えない。`AdminMenu`は結果が0件なら「管理」の見出しも描画しない（一般メンバーには「管理」自体を出さない）
- 【この行は#121時点の記述。#192・#199でセッションの`permissions`が実装され、`perm.client.manage`と`perm.account.create`を持つ利用者にだけ該当項目が出る。詳細は[client-management.md](client-management.md)・[accounts.md](accounts.md)】**今は権限が空の`Set`を渡している**（`SidebarNav.tsx`の定数）。管理項目も0件のため、誰にも「管理」は出ない
- **これは表示の制御であり、認可ではない**。操作の可否は、サーバー側が毎回確かめる。サーバー側の認可は、各機能のIssueで行う
- セッションの応答（`GET /api/auth/session`）は`SessionInfo`（`user`・`mustChangePassword`・`reauthenticatedAt`）を返すが、ロール・権限はまだ返さない。次の2つは、**最初の管理項目を足す後続Issue（#126・#131・#125のうち最初に着手するもの）**で行う
  - セッションの応答に権限を追加し、`SidebarNav`が空の`Set`の代わりにそれを渡す
  - まとまりごとの開閉状態の保存（社員ごと）。今の`<details>`は保存せず、閉じた状態で始まる

### C-118（管理メニューのまとまり）の確定と未決定

| 区分 | 内容 |
| --- | --- |
| 確定（実装した） | 4つのまとまり（承認・アカウント・部署・マスタ・記録）／まとまりごとに開閉できる／権限のある項目だけを出す／項目が0個のまとまりは見出しごと出さない／一般メンバーには「管理」自体を出さない |
| 確定（Issue #131で実装した） | 「承認」のまとまりに「チャンネル承認」（`/channel-approvals`）を足した。`requires`は`perm.channel.request.approve.owner`で、全体管理者と、いずれかの部署のオーナーに出す（`GET /api/auth/session`の`permissions`が根拠。表示の制御であり、認可はサーバーが申請ごとに行う）。`navigation.ts`の`adminNavGroups`の`approval`の`items`に1件足しただけで、`AdminMenu`の出し分けの仕組みは変えていない。設計は[channel-requests.md](channel-requests.md) |
| 確定（Issue #146の146-Bで実装した） | 「承認」のまとまりに「案件承認」（`/case-approvals`）を足した。`requires`は`perm.case.request.approve`で、全体管理者と、いずれかの部署のオーナーに出す（チャンネル承認と同じ判定の結果。`GET /api/auth/session`の`permissions`が根拠。表示の制御であり、認可はサーバーが申請ごとに行う）。`navigation.ts`の`adminNavGroups`の`approval`の`items`に1件足しただけで、`AdminMenu`の出し分けの仕組みは変えていない。権限のない人が`/case-approvals`を開くと「ページが見つかりません」。設計は[case-requests.md](case-requests.md) |
| 確定（Issue #156で実装した。名前は#143の143-bで「マスタ・記録」に直した） | 「マスタ・ログ」（#143の143-bで「マスタ・記録」に直した）のまとまり（`navigation.ts`の`master-log`）に「監査ログ」（`/audit-logs`）を足した。`requires`は`perm.audit_log.view`で、全体管理者だけに出す（`GET /api/auth/session`の`permissions`が根拠。表示の制御であり、認可はサーバーが毎回行う）。まとまりの名前は、実装した時点ではコードのまま「マスタ・ログ」だった（`screens.md`の「マスタ・記録」との違いは、利用者に確認中）【**C-183（Issue #143の143-b）で「マスタ・記録」に決定し、コードの表示名を直した**。`id`は`master-log`のまま】。設計は[audit-logs.md](audit-logs.md) |
| 確定（Issue #143の143-bで実装した） | 「部署」のまとまりに「チャンネル管理」（`/channel-management`。S-39。`requires`は`perm.channel.edit`で、全体管理者と、いずれかの部署のオーナーに出す。`GET /api/auth/session`の`permissions`が根拠。表示の制御であり、認可はサーバーが毎回行う）を足した。`navigation.ts`の`adminNavGroups`の`department`の`items`に1件足しただけで、`AdminMenu`の出し分けの仕組みは変えていない。サイドバーの独立した「アーカイブ」（`archiveNavItem`。管理メニューの外）は上の表。権限のない人が`/channel-management`・`/archive`を直接開いたときは、`App.tsx`の`ChannelAdminRoute`が「ページが見つかりません」を出す（確認中は「確認中です」）。下部メニュー（スマートフォン）は変えていない。設計は[channels.md](channels.md) |
| 確定（Issue #418で実装した） | 「部署」のまとまりに「共通フォルダ」（`/channel-folders`。S-32。`requires`は`perm.channel.folder.manage`で、全体管理者と、いずれかの部署のオーナーに出す。`GET /api/auth/session`の`permissions`が根拠。表示の制御であり、認可はサーバーが毎回行う）を、「チャンネル管理」の後に足した。`navigation.ts`の`adminNavGroups`に1件足しただけで、出し分けの仕組みは変えていない。権限のない人が直接開いたときは、`NotFoundPage`（「ページが見つかりません」）を出す（2026-12-03 の利用者の決定）。サイドバーの「フォルダを管理」は#419で足す。設計は[channel-folders.md](channel-folders.md) |
| 確定（Issue #196で実装した） | 「部署」のまとまりに「部署管理」（`/departments`。`perm.workspace.create`がある人にだけ出す）を足した。メニューの項目はS-24（一覧）の1つで、S-08（作成）は一覧の「部署を作成」から開く（下の未決定「1項目にまとめるか」は、この実装を暫定として残す）。設計は[department-management.md](department-management.md) |
| 確定（後続が実装） | 開閉状態を社員ごとに保存する（サイドバーのセクションの開閉と同じ仕組み）／各まとまりに入る項目（承認はS-11（Issue #131で実装済み）・S-29・S-37、アカウントはS-22・S-23・S-28、部署のS-13、マスタ・記録はS-36・S-25） |
| 未決定（決まるまで推測で作らない） | S-24とS-08を管理メニュー内で1項目にまとめるか／アーカイブの位置の細部／第2段階の画面（S-30・S-31）の置き場／全体管理者が任命された部署の扱い／サイドバーのセクションの折りたたみの細部 |

【C-238 により追記】「承認」のまとまりに、会社の範囲で `perm.announcement.edit_delete` がある利用者向けの「緊急削除の申請」と、`perm.workspace.manage` があるオーナー向けの「自分の緊急削除の申請」を置く。どちらも S-37 を開き、本人用は URL に `view=mine` を指定する。ログインした人は本人用を開ける。決裁用の一覧の取得と承認・却下の認可は API で毎回行う。

## 認証ガードの各状態

`RequireAuth`は`AppShell`を包む**外側のガード**で、枠（サイドバー・ヘッダー）の外にいる状態は、自分で`PageLayout`（`narrow`）の`main`と`h1`を持つ。1画面に`main`と`h1`が1つずつになるようにするため。

| 状態 | 表示 |
| --- | --- |
| セッションの確認中 | `h1`「ログイン状態の確認」と「確認中です」。枠なし |
| 確認できない（取得済みのデータが無い失敗、一時的でない失敗、見張りが隠すと決めた状態での失敗） | `h1`「ログイン状態の確認」と「ログイン状態を確認できませんでした。」・再試行ボタン。枠なし。409 の後の確かめ由来の失敗も含み、一時的でも隠す（C-209 (5)） |
| 取得済みで、通常の取り直しが一時的な失敗（通信の失敗・時間切れ・HTTP 500〜599）かつ、隠すと決めた状態でない（#355。C-215） | 子と同じ入力要素・値・フォーカスを保ち、ヘッダーの下の `SessionCheckFailureNotice` で失敗を知らせる。7 つの権限つきのガードも取得済みの権限で表示を続ける。認可はサーバーが行う |
| 未ログイン（401） | `/login`へ置き換えて移る（AC-2） |
| パスワードの変更が必要（`mustChangePassword`） | `h1`「パスワードの変更が必要です」とS-03の`PasswordChangeForm`・ログアウト。枠なし。`/`・`/password`・未知のURLで強制し、変更成功後はホームへ移る |
| ログイン済み | `children`（`AppShell`）を出す |

【#355（C-215）】初回パスワード変更は `AppShell` の外なので、`RequireAuth` の `PageLayout` 内、`PasswordChangePending` の前にも `SessionCheckFailureNotice` を置く。通常の画面と同じ条件で入力を保つ。知らせの文は「ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。」、ボタンは「確認し直す」。取得中は押せず、成功すると消える。警告の `Alert` に `role="status"` を付け、フォーカスを動かさない。領域を文と同時に差し込むので、読み上げの道具によっては読み上げないことがある（未検証。既存の知らせと同じ書き方）。見張りと判定の詳細、案件の申請などの残る範囲は [auth-session.md](auth-session.md) の「セッションの取り直しの失敗の分け方」。

### パスワード画面のルーティング（Issue #123）

通常の`/password`は共通レイアウト内のS-04として`PasswordChangePage`を表示する。アバターメニューは遷移元のパス・検索文字列・hashをstateに渡し、`safeReturnPath`は安全なアプリ内の戻り先だけを許可する。直接訪問、`/password`自身、外部URLはホームに戻す。キャンセルと成功は履歴を置き換えて戻る。

初回変更が必要な場合は`RequireAuth`が内側のルートを描画せず、枠なしのS-03を表示する。そのため未知のURLも強制変更画面になり、通常利用者の未知URLは`NotFoundPage`になる。`/login`はログイン済みなら`/`へ移り、`/setup`はレイアウトルートの外にあり変更しない。

## アバターメニュー

Issue #141 でパソコン幅のヘッダーに画像を表示する。`AvatarMenuTrigger` はステータスボタンと同じ `useMyProfile` から画像の版を取り、未設定・取得中・取得失敗の場合には表示名の頭文字を出す。ボタンの読み上げ名は「アカウントメニュー（表示名）」。[アバター画像の設計](avatar.md)

- ネイティブの`popover="auto"`と、ボタンの`popoverTarget`で作る。外側クリックで閉じる・Escで閉じる・最前面に出る・閉じたときに開いたボタンへフォーカスが戻る、をブラウザ標準に任せる（JavaScriptもライブラリも足さず、CSPを緩めない）。`<details>`は外側クリック・Escに対応しないため採らない
- `role="menu"`と`aria-haspopup`は**使わない**。`role="menu"`にすると矢印キーで項目を移る約束を作る必要があるが、中身はTabで操作するボタンだけのため。付けるのは`aria-expanded`・`aria-controls`・ボタンの名前（ヘッダーは「アカウントメニュー（{表示名}）」、下部メニューは「自分」）
- ヘッダーのアバターと下部メニューの「自分」は、`AvatarMenuProvider`が持つ**同じ1つのpopover**を開く。開閉状態（`aria-expanded`）は、popoverの`toggle`イベントで更新する
- 開いたまま768pxの境界を越えたとき（どちらの向きでも）、起動したボタンが非表示になる。popoverを閉じ（`hidePopover`）、フォーカスがメニューの中・起動ボタン・`body`にあれば`#main-content`に移す。他の有効な要素にフォーカスがあるときは奪わない。「閉じたら必ず起動ボタンへ戻る」とは書かない（ネイティブの復帰動作に任せ、外側クリックで閉じたときはクリックした先を尊重する）
- 画面遷移（`location.pathname`の変化）でも、同じ処理で閉じる（Issue #229）。メニュー内のリンクで移ってもpopoverが残るため。幅の境界の処理と画面遷移の`useEffect`の両方が、`AvatarMenu.tsx`の`closeAndRestoreFocus`（開いていれば`hidePopover`し、フォーカスが失われる場合だけ`#main-content`へ移す）を呼ぶ。初回表示では何もしない。`aria-expanded`は`toggle`イベントに任せる

## ドロワー

- ネイティブの`<dialog>`を`showModal()`で開く。フォーカスの閉じ込め・背面の無効化（`inert`）・Escは`<dialog>`に任せる。`Drawer.tsx`が受け持つのは、開閉の状態との同期・backdropクリック・フォーカスの戻し先・幅の変更で閉じること
- 開くと「メニューを閉じる」ボタンにフォーカスを移す
- 閉じる操作：Esc、閉じるボタン、backdropのクリック、項目の選択。backdropのクリックは`event.target`が`dialog`自身のときだけ閉じる（中身をラッパーで覆っているため、内側の余白のクリックでは閉じない）
- フォーカスの戻り先は、閉じた理由で決め、**一度だけ**戻す。通常の終了は開いたボタン（`drawerOpenerRef`）へ。幅の変更による終了は`#main-content`へ（`close`イベント側で、非表示になる開いたボタンへ戻そうとしない）
- Tabの循環：実ブラウザ（Chromium）のモーダル`dialog`は背面を`inert`にするだけで、端の部品でTabを押すとフォーカスがブラウザ側へ抜けるため、`handleKeyDown`で端から反対の端へ回す
- 開いたまま768px以上になると、`matchMedia`の`change`で閉じ、フォーカスを`#main-content`へ移す。767pxに戻しても閉じたまま
- 中身の並び：見出し「メニュー」と閉じるボタンの行 → `<nav aria-label="メインメニュー">`（先頭に「メッセージを検索」のリンク（`searchNavItem`）→ `SidebarNav`）。開いたときのフォーカスは「メニューを閉じる」のままで、Tab の次が検索のリンクになる。端から端へ回す仕組みは、リンクを足しても変わらない
- ドロワーの中にログアウトは置かない（アバターメニューの「ログアウト」と重ならないようにするため）

## 実機で見つかった不具合の記録（toggleイベントは非同期で届く）

アバターメニューの開閉は`toggle`イベントの`newState`で追っている（`:popover-open`の疑似クラスだけには頼らない。起動ボタンが非表示になったとき、ブラウザが先にフォーカスを`body`へ外すため、フォーカスの位置では開閉を判定できない）。ただし`toggle`イベントは**非同期**で届く。開いた直後に画面幅が変わると、追跡が遅れて「閉じている」と判定され、メニューが開いたまま残る不具合が、E2Eの実ブラウザで見つかった。

- 対処：幅の変更を受けたとき、`toggle`で追った状態が「閉じている」でも、パネルが`:popover-open`に一致するかを併せて見る（`AvatarMenu.tsx`の幅の変更のハンドラ）。どちらかが開いていれば閉じる
- この不具合はjsdomの単体テストでは再現できない。E2Eの「アバターメニューを開いたまま768pxの境界を越える」「『自分』のメニューを開いたまま…」の2つが保証する

## 本番形（CSP）での動き

- popover・dialog・`<details>`は、すべて外部CSSのクラスと、ブラウザ標準の属性だけで動く。`style`属性も`<style>`要素も使わない（開いた状態でも）。ドロワーの背景（`backdrop:`）、popoverの位置（`inset-auto bottom-16 right-2 md:bottom-auto md:top-12`）もクラスで指定している
- 本番形のE2E（`e2e-prod/csp-style.spec.ts`の「#121 AC-1」の2件）で、パソコン幅（アバターメニューを開いた後）とスマホ幅（ドロワーを開いた後）の`style`要素・`style`属性が0件で、CSP違反がないことを確かめる。本番形ではログインが503になるため、セッションの確認の応答だけをテストの中で差し替える（架空の利用者。DBは使わない）

## テストの場所と、jsdomの制約

jsdomは、メディアクエリを適用せず、`<dialog>`の`showModal`・`close`、popoverの`showPopover`・`hidePopover`・`togglePopover`を実装していない。そのため、役割を分ける。

| 内容 | 場所 |
| --- | --- |
| 属性とイベントへの反応（単体） | `frontend/src/features/app-shell/`の`*.test.tsx`（`AppShell`・`AdminMenu`・`AvatarMenu`・`Drawer`・`MobileNav`）、`navigation.test.ts`・`navigation.channels.test.ts`（「チャンネルを探す」。Issue #200）、`navigation.dms.test.ts`（DM。Issue #136）、`frontend/src/features/auth/components/RequireAuth.states.test.tsx`、`frontend/src/pages/HomePage.test.tsx` |
| スタブ | 全テスト共通の最小のスタブは`frontend/src/test/setup.ts`。幅の切り替えや開閉の呼び出しを確かめるテスト用の差し込みは`frontend/src/test/app-shell-harness.tsx`（`installDomStubs`・`pressEscapeOn`・`fireToggle`・`renderApp`・`respondShellUser`）。本番のコードにテスト都合の開閉処理は足さない |
| 実ブラウザの動き（E2E） | `e2e/app-shell.spec.ts`。メディアクエリによる出し分け、Tab循環、背面が押せないこと、Esc、backdrop、popoverの外側クリックと最前面、幅の変更。360と1280で、ヘッダーの高さ48・見えている文字の折り返しなし・横のはみ出しなし、検索の出し分け（360はヘッダーに検索欄・ボタンなし、ドロワーの先頭のリンクから`/search`へ移れる。1280は検索欄の幅・ボタンの高さ・ラベルが画面に見えないこと）（Issue #337） |
| ヘッダーの検索と再認証（単体） | `frontend/src/features/search/components/HeaderSearch.reauth.test.tsx`（`App`全体を描画し、再認証を通った後も、検索欄の語が残ること。枠が作り直される退行を検出する。Issue #337）。ドロワーの先頭のリンクと、サイドバーに「メッセージを検索」がないことは`Drawer.test.tsx` |
| 本番形（CSP） | `e2e-prod/csp-style.spec.ts` |
| セッションの取り直しの一時的な失敗（#355） | `frontend/src/session-refetch-failure.app.test.tsx`（同じヘッダー・検索・投稿・再認証の入力と知らせ）・`frontend/src/admin-routes.session-refetch-failure.test.tsx`（7 つのガード）。実ブラウザの入力とフォーカス・知らせの表示と確認し直しは `e2e/bfcache-access-loss.spec.ts` の `#355 AC-2・AC-6（#391 AC-4 の対照を置き換え）`（[e2e.md](../testing/e2e.md)） |

- 単体テストで確かめるのは、対象のid・属性（`popover`・`popovertarget`・`aria-controls`・`aria-expanded`）、`toggle`イベント（`newState`を持つもの）による状態の反映、`cancel`・`close`イベントへの反応、パネル内に「ログアウト」があること、まで
- 実際のボタン操作による開閉・Tab順・Esc・外側クリック・最前面は、**E2Eで保証する**。スタブを通ったからといって実ブラウザで動くとは限らない
- 単体テストは、クラス名ではなくロールと名前で探す。表示の出し分けで両方のナビが描画されるため、`within(getByRole("navigation", { name }))`で絞る
- 既存テストの変更（利用者の承認済み）：`HomePage.test.tsx`と`e2e/login.spec.ts`のログアウトの手順を、「アバターメニューを開いてから押す」に変えた。確かめる内容は変えていない

## 関係するIssueとADR

- Issue #121（親 #108）、#123（S-03・S-04の認証画面接続）。依存：#120（ログイン）、#171（デザインの土台）
- 後続：S-01の対応表の各Issue
- Issue #355（関係 #337・#391。C-215）。[ADR-0040](../adr/0040-keep-screen-on-transient-session-refetch-failure.md)：セッションの一時的な取り直しの失敗では枠を保ち、失敗の知らせをヘッダーの下に置く
- [ADR-0015](../adr/0015-style-foundation.md)（スタイルの方針。複雑な部品はまずネイティブで足りるかを確かめる）、[ADR-0012](../adr/0012-zero-trust-principle.md)（権限は毎回サーバー側で確認する。表示の制御は認可ではない）
- 設計書：[style-foundation.md](style-foundation.md)、[auth-session.md](auth-session.md)、[access-loss.md](access-loss.md)（#338 の知らせの置き場所）
