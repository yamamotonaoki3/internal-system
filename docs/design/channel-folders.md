# 共通フォルダの管理（Issue #418。親 #144 の144-A1）

## 目的

部署のオーナーと全体管理者が、チャンネルを整理するための共通フォルダを管理できるようにする。DB・API・監査・管理の画面（S-32）と、その入口を作る。コードは書き写さず、ファイル名・関数名で指す。

フォルダの管理は、同じ要件（2-7）を3回に分けて作る。#418（この文書）は管理の側。社員の画面（フォルダ別の表示）は #419、自分専用の整理スペース（2-8）は #420 で作る（C-220）。

## 範囲

| 区分 | 内容 |
| --- | --- |
| #418 で作ったもの | 表2つ（`channel_folders`・`channel_folder_items`。migration 0037）／API 9操作／監査（対象の種類`channel_folder`・操作6つ）／お知らせ専用チャンネルをフォルダに入れることをサーバーで断る／管理の画面 S-32（`/channel-folders`）と入口（管理メニュー「部署」＞「共通フォルダ」）／セッションの表示用の権限`perm.channel.folder.manage`／名前の規則`shared/folder-name-rules.ts`／レート上限を入れないことの ADR |
| #419 で作ったもの（下の「社員の画面（#419）」） | 左のメニューの「自部署のチャンネル」の欄と参加中の欄からの除外／お知らせの先頭固定の表示／S-09 の「すべて／会社直属／部署」の絞り込みとフォルダ別の並び／ほかの機能の操作の後の取り直し（`channelFolderKeys.all`。部署の名前の変更の後は`profileKeys.all`も）／サイドバーの「フォルダを管理」の入口／それに伴う既存のテストの調整 |
| #420 で作るもの | 自分専用の整理スペース（2-8）。フォルダ名の規則は`shared/folder-name-rules.ts`を使う |
| 作らないもの | レート制限（[ADR-0041](../adr/0041-hold-rate-limit-for-channel-folder-api.md)）／フォルダの入れ子／拠点ラベル（2-7 AC-4 の後半。7-1）／案件専用チャンネルをフォルダに入れること（#46 が未決定）／チャンネルの物理削除（143-c） |

#418 のマージから #419 のマージまでは、フォルダは管理者の S-32 でだけ見え、社員の画面には出なかった。#419 以降は、自部署のフォルダが左のメニューに、会社直属・部署のフォルダが S-09 に出る。

## ファイルと役割

### バックエンド

| ファイル | 役割 |
| --- | --- |
| `shared/folder-name-rules.ts` | 名前の規則の定義元。`FOLDER_NAME_MAX_LENGTH`（50）、`folderNameSchema`（前後の空白を除き、UTF-16 の単位で1〜50文字。制御文字 U+0000〜U+001F・U+007F〜U+009F は拒否）、`folderNameKey`（前後の空白を除いて小文字にした比較キー）、`FOLDER_NAME_TAKEN_MESSAGE`。`backend/db/schema.ts` の CHECK の上限も、ここを参照する |
| `backend/db/schema.ts`、`backend/db/migrations/0037_add_channel_folders.sql`、`meta/` | 表2つと索引。生成した migration（DDL だけ。既存の表は変えない） |
| `backend/src/db/channel-folder.sql.ts` | SQL の部品。`channelFolderManagerSql`（管理の資格を SQL の条件にしたもの）、一覧の SELECT（`folderListQuery`・`folderChannelsQuery`）、隣の取得（`folderNeighborQuery`）、書き込みの文の組（`folder*Statements`）、監査の文 |
| `backend/src/db/channel-folder.repository.ts` | `createChannelFolderRepository`。読み取り・書き込みの batch の実行。制約の違反を専用のエラー（`FolderNameTakenError`・`ChannelFolderConflictError`）に変える。未知の DB エラーはそのまま投げる。`withChannelFolders`が構成する |
| `backend/src/services/channel-folder.service.ts` | `createChannelFolderService`。判定の順・認可・0行の後の読み直し・`AppError`への変換。`withChannelFolderService`が構成する |
| `backend/src/routes/channel-folders.ts` | `departmentChannelFolderRoutes`・`companyChannelFolderRoutes`・`channelFolderRoutes`。対象の解決と認可（`requireFolderManagement`）の後に入力を確かめる。応答は`noStore` |
| `backend/src/lib/channel-folder-cursor.ts` | ページ送りのカーソルの形の知識を1か所にまとめる（`createChannelFolderCursor`・`readChannelFolderCursor`） |
| `backend/src/index.ts` | 3つのルート群を登録する（`/api/departments`・`/api/company/channel-folders`・`/api/channel-folders`） |
| `backend/src/lib/audit-actions.ts` | 対象の種類`channel_folder`と、操作`channel_folder.create`・`.rename`・`.delete`・`.channel_put`・`.channel_remove`・`.move` |
| `backend/src/routes/auth.ts` | セッションの`permissions`に`perm.channel.folder.manage`を足す（既存の`canManageAnyChannel`を使う） |
| `backend/db/seeds/cleanup.sql` | `channel_folder_items`、`channel_folders`の順の後始末と、残数の確認 |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 9操作の API 仕様（操作の総数は118）と、実際のルートとの突き合わせ |
| `stryker.config.json` | ミューテーションの対象に、`shared/folder-name-rules.ts`・`channel-folder.sql.ts`・`channel-folder.repository.ts`・`routes/channel-folders.ts`・`routes/auth.ts`を足した |

### フロントエンド

依存の向きは、pages → features → 共通。`features/channel-folders/`は`index.ts`だけを公開する。

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/channel-folders/api/channel-folder-api.ts` | 9操作の呼び出し。`apiClient`だけを使い、応答は zod で確かめる。範囲（`company`か部署の ID）からパスを決める |
| `frontend/src/features/channel-folders/api/query-keys.ts` | `channelFolderKeys`。`all`と、利用者の ID・範囲・通常/管理を入れた`list` |
| `frontend/src/features/channel-folders/hooks/useChannelFolders.ts`・`useManageChannelFolders.ts` | 一覧の取得（`useInfiniteQuery`。利用者の ID が分かる前は取得しない）と、6つの操作（成功・失敗とも`channelFolderKeys.all`を取り直す） |
| `frontend/src/features/channel-folders/components/ChannelFolderManager.tsx` | S-32 の本体。入口の分岐・範囲の選択・一覧・各操作 |
| `components/FolderNameDialog.tsx`・`FolderDeleteDialog.tsx`・`ScopeSelect.tsx`、`describe-error.ts` | 名前のダイアログ（作成・変更）、削除の確認、範囲の選択欄、エラーの文と 403 の判定 |
| `frontend/src/features/departments/index.ts`・`useAllDepartments.ts`・`query-keys.ts` | 全体管理者の範囲の選択のために、部署を最後のページまで読む（`departmentKeys.allForUser`）。機能をまたぐ参照のために`index.ts`を足した |
| `frontend/src/pages/ChannelFoldersPage.tsx`、`frontend/src/App.tsx` | ページは組み立てだけ。`/channel-folders`は、利用者の ID を`key`にして描く |
| `frontend/src/features/app-shell/navigation.ts` | 管理メニュー「部署」に「共通フォルダ」を足す（`requires: perm.channel.folder.manage`） |
| `frontend/src/features/auth/api/auth-api.ts`、`frontend/src/features/audit-logs/action-labels.ts` | セッションの権限の許可リストと、監査ログの表示名の追加 |

## DB（migration 0037）

| 表 | 内容 |
| --- | --- |
| `channel_folders` | `id`・`department_id`（NULL は会社直属）・`name`・`name_key`・`sort_order`・`version`・`created_by`・日時。**生成列`scope_key`**（`department_id`が NULL なら空文字、そうでなければ部署の ID。VIRTUAL）を持つ。CHECK で名前の長さを1〜50に限る |
| `channel_folder_items` | `channel_id`（主キー。1つのチャンネルは1つのフォルダまで）・`folder_id`・`created_at`。フォルダごとの並びの列は持たない（フォルダの中は名前順） |

- 一意索引は2つ：`channel_folders_scope_name_unique`（`scope_key`・`name_key`。同じ範囲で名前の重複を拒む）、`channel_folders_scope_order_unique`（`scope_key`・`sort_order`。同じ範囲で並びの値が重ならない。一覧の並びにも使う）。索引`channel_folder_items_folder_id_idx`
- **生成列にした理由**：当初の計画は、`ifnull(department_id, '')`の式を使う一意索引だった。drizzle-kit 0.31.11 は、式の中のカンマで索引の列を分割し、壊れた SQL を生成した。生成物は手で書き換えず、退避した。代わりに、同じ式を生成列として持ち、その列に普通の一意索引を張る形にした（SQLite・D1 は生成列への索引に対応している）。会社直属の行（NULL）が、通常の一意索引では重複を許してしまう問題も、この形で避けられる
- 外部キーは`ON DELETE`で連鎖させない（no action）。フォルダの削除は、中の行を先に消す（下の書き込み）
- 既存の表は変えない。既存のチャンネルはどのフォルダにも入らない（補完は要らない）。アーカイブしてもフォルダの行は消さず（復元で戻る。2-6 AC-6）、一覧ではアーカイブ済みを出さない
- **本番の DB への適用は、利用者だけが行う**。表の追加だけなので、前の版のアプリに戻しても動く

## 処理の流れ

#245（C-228）で、`FolderNameDialog.tsx` の編集を閉じるときに確認する。最新の名前を読み込んだ後は、その値を基準にする。 [離脱の確認の設計書](drafts.md)

### 判定の順

route の`requireFolderManagement`が、入力の検証より先に、対象の解決と認可を行う。権限のない人に入力の規則を返さないため。

1. 対象の解決：部署のパスは部署の存在、フォルダのパスはフォルダの存在（無ければ404。無効な部署は存在するものとして扱う）
2. 認可：`perm.channel.folder.manage`を範囲で確かめる（403）。会社直属は会社の範囲で、全体管理者だけ。無効な部署でも、全体管理者は管理できる（C-143(2)）。拒否は`authorize`が記録する
3. 入力：`validate`（不正は422。名前・`version`・`direction`・`limit`・`cursor`）
4. 状態・版：入れる操作では、チャンネルが範囲のもの・案件専用でない・アーカイブ済みでないことを確かめる（違えば、存在を区別せず404）。お知らせ専用なら409（範囲の管理者にだけ届くので、種類を明かしても漏れない）。出す操作では、そのフォルダに入っていなければ404。名前の変更・並べ替えでは`version`が違えば409。並べ替えで、その向きに隣が無ければ409
5. 書き込み（batch）。0行・前提の確認の失敗のときは「0行の後の読み直し」へ

通常の一覧（`view=normal`）は、認可なしで有効な社員なら呼べる。`view=manage`だけが、範囲の管理者に限られる。再認証は求めない（2-7 AC-8）。

### 管理用の一覧の資格と読み直し

- 管理用の一覧は、フォルダの SELECT と、チャンネルの SELECT の**両方の WHERE に`channelFolderManagerSql`を入れる**。操作者が、その文を実行する時点で有効で、その範囲の管理者かを、SQL の中で割り当てから読む。認可の後に資格を失っても、非公開チャンネルの名前は返らない
- 取得が0件（フォルダもチャンネルも無い）のときだけ、資格を読み直す。失っていれば403、あれば空の200。資格を失った人に、空の成功を返さない
- 2つの SELECT は、同じ`db.batch`の中で読む
- 通常の一覧は、チャンネルを`roomViewableBy`（その人が見られるもの）で絞る。参加していない非公開チャンネルの名前・ID は、応答のどこにも出ない。`canManage`（表示用）は、その人が範囲の管理者かを返す

### 一覧の読み方

- フォルダは`sort_order`の順（範囲の中で一意なので、ID での追加のソートは要らない）。1ページは既定20件・最大100件
- チャンネルの取得は、**返すフォルダ（今回のページ）に入っているものに限る**。最初のページだけ、「フォルダなし」のチャンネルも取る。2ページ目以降の`unfiledChannels`は空の配列
- チャンネルは案件専用でなく、アーカイブ済みでなく、フォルダの所属を LEFT JOIN で1回に読む。フォルダの中は名前の比較キー順
- `joined`は、その人が有効な参加者かを表す

### カーソルの形

共通のカーソル（`backend/src/lib/cursor.ts`）は変えない。`v`に「範囲のキーと並びの値」を1つの文字列で入れる（`<部署の ID か company>:<並びの値を10桁の0埋め>`）。形の知識は`channel-folder-cursor.ts`だけが持つ。範囲が要求と違う・並びの値が数字でない・壊れているときは、422（`fields`に`cursor`）。

### 書き込み（1つの`db.batch`）

どの書き込みも、**その時点の管理の資格**（フォルダがあり、操作者が有効で、その範囲の管理者）を、業務の文にも、監査の文にも、同じ条件として付ける。資格を失っていれば、業務も監査も0行になる。監査は業務の文より前に置く。

| 操作 | 文の組み立て |
| --- | --- |
| 作成 | 監査 → `INSERT … SELECT`（並びの値は、その範囲の最大値＋1を、同じ1文の中で読んで入れる。D1 は書き込みを直列に実行するので、同時の作成でも値が重ならない。万一重なれば一意索引で失敗し、409） |
| 名前の変更 | 前提の確認（版が同じ。`assertStatement`の型）→ 監査 → UPDATE（名前・比較キー・版+1） |
| 削除 | 監査（`releasedCount`）→ 中の所属の行の DELETE → フォルダの DELETE。チャンネル本体は消さず、「フォルダなし」に戻る（2-7 AC-7） |
| 入れる・移す | 監査（`fromFolderId`）→ `INSERT … ON CONFLICT(channel_id) DO UPDATE`（別のフォルダなら、元から外して移す。2-7 AC-4）。条件に、チャンネルが範囲のもの・案件専用でない・お知らせ専用でない・アーカイブ済みでないことを入れる |
| 出す | 監査 → DELETE。条件に、そのチャンネルがそのフォルダに入っていることを入れる（別のフォルダへ移った後の「出す」は、業務も監査も0行） |
| 並べ替え | 前提の確認（自分の版・並びの値、隣の ID・版・並びの値が読んだとおり、隣が向きの先の最も近い行）→ 監査 → 自分の並びの値を一時の負の値にする → 隣を自分の元の値にして版+1 → 自分を隣の元の値にして版+1 |

- 並べ替えは、一意索引に当たらないよう、自分を一時の負の値に置いてから入れ替える。負の値は、途中で失敗すれば全体が取り消されるので、batch の外には残らない。応答は、入れ替えた2行（`id`・`sortOrder`・`version`）だけを返す（batch の後にもう一度一覧を読むと、資格を失ったときに空の成功に見えるため）
- 監査の`detail`は、ID・件数・向きだけ（名前は入れない）。管理者の操作の監査は、業務と同じ batch に入れる（`auditLogInsert`）
- 削除の前に、中の所属の行を先に消す（外部キーが連鎖しないため）。隣の行は、同じ範囲で`sort_order`が自分のすぐ上（up）・すぐ下（down）の行

### 0行の後の読み直し

batch が0行・前提の確認の失敗だったとき、Service は次の順で原因を読み直す。どれにも当てはまらなければ、成功にせず、例外を投げ直す（未知の DB エラーも、置き換えずにそのまま投げる）。

1. 操作者が無効 → 401
2. フォルダ（部署）が無い → 404
3. 権限を失った → 403
4. 入れる：チャンネルが範囲の外・案件専用・アーカイブ済み・無い → 404、お知らせ専用 → 409
5. 出す：そのフォルダに入っていない → 404
6. 版・隣が変わった・端になった → 409
7. 一意索引の違反：名前の重複 → 409（`FOLDER_NAME_TAKEN_MESSAGE`）、並びの値の重なり → 409（「ほかの操作と重なりました。もう一度お試しください」）

### 同時の操作

| 競合 | 結果 |
| --- | --- |
| 同じ版からの2つの名前の変更 | 先が成功、後は409 |
| 同じ名前の同時の作成 | 後が409（名前の一意索引） |
| 同時の作成 | 並びの値は重ならない |
| 同じチャンネルを2つのフォルダへ | 後のフォルダに1行だけ。監査は2件 |
| 入れると、そのフォルダの削除 | 削除が先なら、入れるは0行・監査0件・404 |
| 出すと、別のフォルダへの移動 | 移動が先なら、出すは0行・監査0件・404 |
| 並べ替えと、隣の削除・並べ替え | 前提の確認で後が取り消され、409 |
| 管理用の一覧と、オーナーの交代・無効化 | SQL の条件で範囲外の行は出ない。0件なら読み直して403 |

## 主な入出力

| 操作 | 入力 | 成功 |
| --- | --- | --- |
| `GET /api/departments/{departmentId}/channel-folders`（EP-2-20）・`GET /api/company/channel-folders`（EP-2-20c） | `view`（`normal`・`manage`）・`limit`・`cursor` | 200：`items`（フォルダの`id`・`name`・`sortOrder`・`version`・`channels`）・`unfiledChannels`・`nextCursor`・`canManage` |
| `POST …/channel-folders`（EP-2-21・EP-2-21c） | `name` | 201：`id`・`name`・`sortOrder`・`version` |
| `PATCH /api/channel-folders/{folderId}`（EP-2-22） | `name`・`version` | 200：同上 |
| `DELETE /api/channel-folders/{folderId}`（EP-2-31） | — | 204 |
| `PUT /api/channel-folders/{folderId}/channels/{channelId}`（EP-2-34） | — | 204 |
| `DELETE /api/channel-folders/{folderId}/channels/{channelId}`（EP-2-24） | — | 204 |
| `POST /api/channel-folders/{folderId}/move`（API 仕様の`moveChannelFolder`。草案に番号は無い） | `direction`（`up`・`down`）・`version` | 200：`items`（入れ替えた2行の`id`・`sortOrder`・`version`） |

エラーは、401／403（`FORBIDDEN`・`FORBIDDEN_ORIGIN`）／404／409（重複・版・端・お知らせ専用・重なり。共通の`SESSION_USER_MISMATCH`を含む）／422。応答はすべて`Cache-Control: no-store`。

## 入口とセッションの権限

- セッションの`permissions`に、`perm.channel.folder.manage`を、全体管理者と、いずれかの部署のオーナーに返す。表示用で、管理メニューの「共通フォルダ」の入口（S-32）の出し分けと、画面のガードにだけ使う。認可は API が毎回行う。詳しくは[auth-session.md](auth-session.md)
- 既存の`perm.channel.edit`を流用しなかったのは、既存のメニューのテストの期待が変わり、意味も違うため

## 画面 S-32（`/channel-folders`）

- 入口の分岐：セッションに`perm.channel.folder.manage`が無ければ、`App.tsx`のルートの守りが`NotFoundPage`（「ページが見つかりません」。S-39 と同じ。2026-12-03 の決定）を出す。あれば、セッションの`perm.workspace.create`の有無で、全体管理者の画面（`AdminScopes`）とオーナーの画面（`OwnerScope`）に分ける。全体管理者は「会社直属」と全部署（無効な部署は「（無効）」）から範囲を選ぶ。オーナーは本人のプロフィールの部署だけで、**会社直属の一覧と全部署の一覧は取得しない**（呼ぶと403になるため）。選んだ範囲は URL のクエリ`scope`に持つ
- 一覧は`view=manage`だけを使う。フォルダごとに、チャンネル（名前・公開/非公開）と「フォルダから出す」、名前の変更、削除（確認を挟む）、上へ・下へ（端では押せない）。最後に「フォルダなし」。チャンネルをフォルダに入れる操作では、お知らせ専用・案件専用を候補に出さない。フォルダが21件以上のときは「さらに表示」
- 操作ごとにすぐ送る（C-220）。ボタンの名前に対象を含める。並べ替えの後は、押したボタンにフォーカスを残し、端になったらもう一方のボタンへ移す
- 名前のダイアログは、開いた時点の版を送る。重複の409は名前の欄に、422の`fields`は該当の欄に出す。版の409の後は入力を保ち、「最新の内容を読み込む」を出す
- 使っている途中の 403 は、画面を切り替えず、サーバーの文言をエラーとして出す（S-39 と同じ。`describe-error.ts`。ダイアログの入力は保つ）
- 空の案内：フォルダが1件も無いときは「フォルダはまだありません」と作成のボタンを出す。成功は「保存しました」（`role="status"`）。注意の文は2つ（非公開チャンネルは見えるようにならない・空のフォルダと削除後の扱い）
- **狭い幅（768px 未満）の切り替え**　`hooks/useFolderDesktop.ts` が `matchMedia` で広い・狭いを返す。狭いときは1列で、`FolderRows.tsx` がフォルダを見出しにして折りたたむ（`aria-expanded` と文字で開閉を示す）。各行の操作は `components/RowActionsMenu.tsx` の「…」メニューにまとめる。広いときはボタンを出す。#420 で幅の判定とメニューの部品を整理スペースと共有した。[整理スペース](personal-space.md)
- 部品の分担：`ChannelFolderManager.tsx`は状態・操作の送信・ダイアログ、`FolderRows.tsx`はフォルダとチャンネルの行の描画（広い・狭い両方）、`RowActionsMenu.tsx`は「…」メニュー
- **キャッシュ**：キーは`channelFolderKeys.list(利用者の ID, 範囲, 通常/管理)`。通常の一覧と管理用の一覧は別のキーで、管理用の一覧（非公開チャンネルの名前を含む）が社員の画面の通常の一覧に混ざらない。操作の成功・失敗とも`channelFolderKeys.all`を取り直す。ほかの機能の操作の後の取り直しは、下の「社員の画面（#419）」の表のとおり
- **利用者の切り替え**：ページは利用者の ID を`key`にして描き直し、`ChannelFolderManager`は、セッションの利用者の ID と同期して読む ID が食い違う間は「確認中です」だけを描く。前の利用者の範囲・ダイアログ・入力・管理用の一覧は一度も描かれない（[ADR-0030](../adr/0030-clear-cache-on-user-switch.md)・#284）。切り替えのテストに S-32 を足した

## 社員の画面（#419。親 #144 の144-A2）

社員に、共通フォルダ別の並びを見せる。API・DB は足さない（操作の総数は118のまま）。#418 の通常用の一覧（`view=normal`）を使う。

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/channel-folders/components/FolderedChannelList.tsx` | 表示の本体。引数は範囲（`scope`。部署の ID か `company`）と`variant`（`sidebar`か`browse`）。サイドバー用だけが`linkClassName`・`onNavigate`・`unreadCounts`を受ける（型の分岐。`SidebarLinkProps`）。並び：お知らせ専用（最初のページの`unfiledChannels`の中）を先頭 → フォルダを並びの値の順 → 「フォルダなし」。空のフォルダは「チャンネルがありません」。21件以上は「さらに表示」。2ページ目以降は`unfiledChannels`が空なので、先頭と末尾は最初のページから読む |
| `components/OwnDepartmentChannelsSection.tsx` | 左のメニューの自部署の欄。本人の部署は`useOwnDepartment`で確認する。読み込み中・取得失敗（欄の中の`role="alert"`）・所属なし（フォルダの要求はせず、セッション・プロフィールが失敗した間だけ警告を出す）を分ける。見出しは1つの要素の1つの文字列（「自部署のチャンネル（部署名）」。h1・h2にしない）。未読は`useUnreadCounts`を共用し、取得に失敗している間は件数を渡さない（参加中の欄と同じ）。`canManage`が真なら「フォルダを管理」（`/channel-folders?scope=<部署の ID>`）。表示の制御だけで、認可は API |
| `components/ChannelSidebarSections.tsx` | 左のメニューの欄の並び：自部署の欄 → 参加中の欄（`JoinedChannelsSection`）。本人の部署の通常用の一覧を読み、同じ取得結果を自部署の表示に渡す。取得済みページに含まれるチャンネルの ID を参加中の欄の `excludeChannelIds` に渡す（#430）。`SidebarNav.tsx`は、参加中の欄の1行を、この1行に置き換えた。【#483で追記】参加中の欄の後に「他部署」の欄（`OtherDepartmentSection`。[channels.md](channels.md)）を置き、そこに実際に表示した行のIDも`excludeChannelIds`に含める（C-246） |
| `frontend/src/features/channel-folders/folder-display-rows.ts` | 取得済みの各ページのフォルダと、最初のページのフォルダなしの行をまとめる。表示と除外する ID の算出で共用する |
| `frontend/src/features/channel-folders/hooks/useOwnDepartment.ts` | セッションとプロフィールの利用者の ID が、同期して読む利用者の ID と両方一致したときに、利用者の ID と所属を返す。各問い合わせのエラーと、本人の部署の通常用の一覧の取得結果も返す（#430） |
| `frontend/src/constants/channel-scope.ts` | 会社直属を表す `COMPANY_SCOPE` の定義元。`DepartmentFilter.tsx`・`channel-folder-api.ts`・`ChannelFolderManager.tsx` が参照する。`channels` と `channel-folders` の間の循環を避けるため、機能の外に置く（#430） |
| `components/FolderChannelBrowseRow.tsx` | S-09 の行。名前のリンク・「非公開」・「参加済み」・未参加の公開の「参加する」（`useJoinChannel`。送信中は押せない。失敗は行の近くの`role="alert"`。成功は再読み込みなしで「参加済み」）。参加者の数・説明は出さない |
| `features/channel-folders/keys.ts` | `channelFolderKeys`だけを再公開する。ほかの機能の操作のフックが読む入口（下の「循環の回避」） |
| `features/channels/components/JoinedChannelsSection.tsx`・`DepartmentFilter.tsx`・`index.ts` | 参加中の欄では `excludeChannelIds` に含まれるチャンネルを除外できる。任意の `excludeDepartmentId` を渡すと、その部署のチャンネルを除外する。絞り込みに「会社直属」（値 `company` は `frontend/src/constants/channel-scope.ts` の `COMPANY_SCOPE`）。`useJoinChannel`を公開 |
| `frontend/src/pages/ChannelsPage.tsx` | 絞り込みが「すべて」なら従来の平らな一覧（`ChannelList`）。会社直属か部署なら、`FolderedChannelList`（`browse`）だけを出す。会社直属を表す値`company`が`GET /api/channels`に渡る経路は無い |

### 処理の流れ

- **通常用と管理用の分け方**：`FolderedChannelList`は`useChannelFolders(利用者の ID, 範囲, "normal")`だけを使い、管理を選ぶ引数を持たない。管理用の応答（参加していない非公開の名前を含みうる）を社員の画面で使う経路を作らないため。キャッシュのキーは`channelFolderKeys.list(利用者の ID, 範囲, 通常/管理)`で、通常と管理は別。利用者の ID が確かになる前は取得しない。サーバーが通常の一覧から、参加していない非公開を除く（#418）。画面は応答をそのまま出す
- **左のメニューの欄の並び**：自部署の欄 → 参加中の欄。自部署の欄に表示しているチャンネルは、参加中の欄から除く（重ねない。C-221）。除いた後に1件も無く、かつ続きのページも無いときだけ、参加中の欄の空の案内を出す。続きがあれば「さらに表示」を出し続け、続きのページでも同じく除く。自部署の欄のフォルダは、いつも開いて出す（C-221）。案件専用チャンネルは、API が出さないので、どちらの欄にも出ない
- **ドロワーを閉じる通知の受け渡し**：`Drawer` → `SidebarNav`（`onNavigate`）→ `ChannelSidebarSections` → 自部署の欄 → `FolderedChannelList`のチャンネルのリンク（`onClick`）。「フォルダを管理」のリンクも同じ。パソコンのサイドバーでは`onNavigate`が無く、何もしない。入力中に離れる前の確認（`e2e/message-drafts.spec.ts`）は、この閉じ方に頼る
- **S-09**：会社直属か部署を選んだときは、フォルダ別の並びだけを出す（平らな一覧は描かない。C-221）。お知らせ専用は他部署・会社直属でも先頭。フォルダの見出しは、サイドバーでは小見出しの`p`、S-09 では h2。名前付きの`region`にしない（S-32 の`region`の名前と重ならないため）
- **読み込み中の文言**：左のメニューの欄は「自部署のチャンネルを読み込み中です」、S-09 の本文は「読み込み中です」。常に出ている左のメニューと本文で同じ文言が重なると、画面全体を描くテストの`findByText`が複数に当たって壊れるため、場所が分かる文言にした
- **取り直し**：次の表のとおり。成功のときだけ足す

| 操作（フック） | 足したキー |
| --- | --- |
| 参加・招待（`useJoinChannel`・`useInviteToChannel`）、名前・説明の変更・アーカイブ・復元（`useManageChannel`）、作成の承認（`useDecideChannelRequest`） | `channelFolderKeys.all` |
| 部署の作成・名前の変更・オーナーの交代（`useDepartmentMutations`） | `channelFolderKeys.all`・`profileKeys.all`（名前の変更は自部署の欄の見出しに出る） |
| 異動・無効化・再有効化（`useAccountLifecycle`） | `channelFolderKeys.all`（`profileKeys.all`は既存） |

- **取り直す契機と限界**：左のメニューの自部署の欄は、最初の描画、上の表の操作の成功、窓に戻ったとき、接続が戻ったとき、利用者が替わったとき（キャッシュを捨てる。ADR-0030）に取り直す。**左のメニューは常に出ている（本文の外でマウントされたまま）ので、本文の画面の切り替えでは取り直さない**。S-09 の並びは、開くたび・絞り込みを変えるたびにも取り直す（`refetchOnMount: "always"`）。**ほかの人によるフォルダの変更は、窓に戻る・開き直すまで、左のメニューにすぐには届かない**（管理者の操作で頻度が低い。要件に、ほかの人の変更をすぐ届ける決まりは無い。参加中の欄も同じ扱い）
- **循環の回避**：`channel-folders`は`channels`・`departments`・`profile`・`auth`・`unread`を参照する。逆に、`channels`・`departments`・`accounts`の操作のフックが`index.ts`から`channelFolderKeys`を読むと循環するため、キー専用の`keys.ts`から読む（`project-rules.md`方針5の例外。`npm run deps:check`で確かめる）

### 【#430 で追記】取り直しに失敗した場合と一覧が届くまでの表示

- 自部署の欄と S-09 のフォルダ別の並びは、窓に戻る・接続が戻る・操作の後・続きの取得で取り直しに失敗しても、読み込み済みの行を残し、欄の中に `role="alert"` を表示する。初回の取得に失敗した場合はエラーだけを表示する。失敗中は「チャンネルはありません」を出さない。自部署の欄では、セッションやプロフィールの取り直しに失敗しても、保たれた利用者の ID が両方とも現在の利用者と一致していれば、見出しと行を表示する。
- 参加中の欄から除くのは、本人の部署の通常用の一覧で、取得済みページから自部署の欄に表示したチャンネルの ID に限る。`ChannelSidebarSections` が同じ取得結果を描画と除外の判定に渡す。両方でフォルダの行と最初のページのフォルダなしの行を共用し、同じ描画でリンクを移す。初回表示とキャッシュからの再表示で、対象の一覧の取得はそれぞれ1回（T-13）。

| 場面 | 自部署の欄 | 参加中の欄 |
| --- | --- | --- |
| 初回・再試行中・異動先や利用者の切り替え後の一覧を待っている | 読み込み中。異動時は新しい部署の名前を表示 | 参加中の一覧に届いている自部署のリンクを表示 |
| 自部署の一覧を最初に取得できなかった | 欄内にエラーを表示 | 自部署のリンクを表示 |
| 自部署の一覧のページが届いた | 取得済みのページのリンクを表示 | 自部署の欄に出たリンクを除外し、後続ページにあるリンクは表示 |
| 取り直しや後続ページの取得に失敗 | 取得済みのリンクとエラーを表示 | 取得済みのリンクだけを除外し、後続ページにあるリンクは表示 |
| 所属なし | 一覧の取得は行わず、セッション・プロフィールの失敗中だけエラーを表示 | 参加中のリンクを表示 |

- 参加中の一覧に載っている自部署のチャンネルは、リンクが左のメニューに1件だけ出る。そのチャンネルを含むページが届いた確定で、リンクは参加中の欄から自部署の欄へ移る。窓に戻る場合と接続が戻る場合の失敗・回復は T-11、後続ページの取得・失敗・回復は T-19、所属なしでの警告は T-20、利用者切り替え後の描画は T-21 で確かめる。
- 「フォルダなし」に入るチャンネルが0件のときは、空のフォルダや S-32 と同じく、見出しの下に「チャンネルがありません」を表示する。フォルダとチャンネルがどちらも無いときは「チャンネルはありません」だけを表示する。
- 左のメニューの自部署の欄の続きは「自部署のチャンネルをさらに表示」。参加中の欄の「さらに表示」と読み上げで区別できる。S-09 の続きは「さらに表示」。

### 画面全体を描く既存のテストへの影響

常に出ている左のメニューに部品を足すと、画面全体を描く既存のテストで、通信の数え方・文言の検索がぶつかる。#419 は、期待を10か所変えた（利用者の承認済み。C-221）：前の4か所（S-09 の絞り込みの選択肢に「会社直属」、未読の E2E など）と、#418 のテストの数え方6か所。

【#430 で追記】2026-12-03 の利用者の承認に基づき、FE-04 は自部署の続きのボタンを新しい名前で探し、FE-02・FE-12 は空のフォルダの中で案内を探す。`channels-route.test.tsx` は名前と冒頭の説明を #419 の表示に合わせた。

## 管理中の資格喪失（#506 の 506-a）

共通の守りは [management-access.md](management-access.md)。S-32 は `ChannelFolderAccessGuard` が画面全体の喪失を扱い、`hooks/useManageRange.ts` の `useManageRange` が、管理の一覧・書き込みの `403 FORBIDDEN` の後に範囲を確かめる。全体管理者はすべての範囲を管理できるので切り替えない。オーナーは、取り直したプロフィールの自部署が開いている範囲と違えば、その範囲の管理の一覧（`channelFolderKeys.list(利用者, 範囲, "manage")`）と書き込み（`channelFolderKeys.writeIn(利用者, 範囲)`）を捨てて切り替える。通常の一覧は残す。`403` が無くても、通常のプロフィールの取り直しで自部署が替わったと分かれば、`OwnerScope` の見張りが `loseRanges` を呼んで同じ片付けをする。

## テストの場所

| 対象 | ファイル |
| --- | --- |
| 名前の規則 | `backend/src/lib/folder-name-rules.test.ts` |
| DB（Workers の D1） | `backend/src/db/channel-folders.schema.db.test.ts`・`channel-folder.repository.db.test.ts`・`channel-folder.manager-sql.db.test.ts`・`channel-folder.concurrency.db.test.ts`・`channel-folder.explain.db.test.ts`・`cleanup-sql.channel-folders.db.test.ts` |
| Service | `backend/src/services/channel-folder.service.test.ts` |
| API | `backend/src/routes/channel-folders.test.ts`・`channel-folders.authz.test.ts`・`channel-folders.read-safety.test.ts`・`auth.folder-permission.test.ts` |
| テストの部品 | `backend/test/channel-folder-fixtures.ts`・`channel-folder-api-fixtures.ts` |
| 画面 | `frontend/src/features/channel-folders/ChannelFolderManager.test.tsx`（権限の無い人・403・空の案内・「保存しました」・狭い幅の折りたたみと「…」メニューを含む）・`frontend/src/channel-folders-route.test.tsx`・`frontend/src/features/app-shell/navigation.channel-folders.test.tsx`・`frontend/src/user-switch.session-switch.test.tsx`（S-32 の分）・`frontend/src/test/channel-folder-handlers.ts` |
| 画面（#419） | `frontend/src/features/channel-folders/FolderedChannelList.test.tsx`・`frontend/src/features/channel-folders/OwnDepartmentChannelsSection.test.tsx`・`frontend/src/channel-folders-sidebar.test.tsx`（左のメニュー・ドロワー）・`frontend/src/channel-folders-refetch.test.tsx`（取り直し）・`frontend/src/pages/ChannelsPage.folders.test.tsx`（S-09）・`frontend/src/user-switch.session-switch.test.tsx`（社員の画面の分）・テストの部品`frontend/src/test/channel-folder-display-harness.tsx` |
| 画面（#430） | `frontend/src/features/channel-folders/FolderedChannelList.test.tsx`（T-01〜T-04・T-14〜T-16・T-18）・`frontend/src/features/channel-folders/OwnDepartmentChannelsSection.test.tsx`（T-05・T-06・T-20）・`frontend/src/channel-folders-sidebar.test.tsx`（T-07〜T-13・T-17・T-19）・`frontend/src/user-switch.session-switch.test.tsx`（T-21）・`frontend/src/test/channel-folder-display-harness.tsx`（描画の確定ごとのリンク数の確認、応答の保留） |
| E2E | `e2e/channel-folders.spec.ts`（狭い幅の操作を含む）・`e2e/seeds/channel-folders.sql`・`channel-folders-cleanup.sql` |
| E2E（#419） | `e2e/channel-folders-display.spec.ts`・`e2e/seeds/channel-folders-display.sql`・`channel-folders-display-cleanup.sql`。既存の`e2e/channel-folders.spec.ts`・`e2e/unread.spec.ts`の期待も調整した |

- 実行計画（`EXPLAIN QUERY PLAN`）のテストは、一覧が並びの一意索引を使うこと、取得の回数が行数によらないことを確かめる
- 既存のテストの変更（利用者の承認済み。C-220）：`openapi.test.ts`の操作の総数（109→118。テスト内のルートの一覧にも3つのルート群を登録）、`audit-actions.test.ts`の対象の種類の一覧、`auth.test.ts`のセッションの権限の組（全体管理者 8→9、部署のオーナー 5→6）、`frontend/src/test/server.ts`の既定の応答にフォルダの一覧の空の応答を足した

## 既知の限界・保留

- **チャンネルの物理削除（143-c）を作るときは、`channel_folder_items`の所属の行を先に消す**。外部キーが`ON DELETE`で連鎖しない（no action）ため、行が残るとチャンネルを消せない。いまは物理削除の処理が無いので、起きない
- 1つの範囲のチャンネルの数に上限を設けず、1回で読む（返すフォルダの分と、最初のページの「フォルダなし」だけ）
- 左のメニューは、本文の画面の切り替えでは取り直さない。ほかの人のフォルダの変更は、窓に戻る・開き直すまで届かない（上の「取り直す契機と限界」）
- 管理の画面（S-32）で、幅が変わるとキーボードの位置が失われる問題は、#424 で直す（C-221）
- 会社・他部署のフォルダを左のメニューに出すこと（要件の最後の形）と、拠点ラベル・整理スペース（#420）は、まだ作っていない
- ほかの人の変更は、開いている S-32 には自動では届かない（操作・開き直しで取り直す）
- フォルダの削除や並べ替えで、並びの値に欠番ができても、順は変わらない
- レート上限は入れていない（[ADR-0041](../adr/0041-hold-rate-limit-for-channel-folder-api.md)）。上限の値（要件 X-8）が決まった回に入れる
- テストは Workers の D1（ローカルの再現）で行った。本番の D1 での確かめは未了（リリース前の検証 #160）

## 関係する Issue・ADR・決定記録

- Issue：#144（親。2-7・2-8）、#418（管理）、#419（フォルダの表示）、#424（S-32 の幅の境のキーボードの位置）、#420（自分専用の整理スペース）
- ADR：[0041](../adr/0041-hold-rate-limit-for-channel-folder-api.md)（レート上限を入れないこと）、[0030](../adr/0030-clear-cache-on-user-switch.md)（利用者の切り替え）、[0006](../adr/0006-id-cursor-unread.md)（ID・カーソル）
- 決定記録：[C-221](../requirements/decision-register.md)（#419）、[C-220](../requirements/decision-register.md)（#418。C-97・C-110・C-111・C-143(2)に関係）
- 要件：[2-7](../requirements/02-workspace-channel.md)・[S-32](../requirements/screens.md)・[R-74](../requirements/permissions.md)
- 似た設計：チャンネル管理の一覧（S-39）の見える範囲・0件のときの読み直しは、[channels.md](channels.md)の143-b
