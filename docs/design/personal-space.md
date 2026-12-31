# 自分専用の整理スペース（S-33）

Issue #420（144-B1）は、本人の登録とフォルダを管理する画面、左のメニュー、チャンネル・DM・案件詳細の登録入口を用意する。API はチャンネル、DM、案件、メッセージ、ファイルの 5 種類を扱う。#436（144-B2）で増やした入口、抜粋の画面表示と投稿・返信・添付への移動は C-227（Issue #450）で廃止した。[要件 2-8](../requirements/02-workspace-channel.md#2-8-自分専用の整理スペース)

## データと業務処理

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts`・`0038_add_personal_space.sql` | `personal_folders` と `personal_items` を追加する。本人と名前の比較キー、本人と種類・対象の組を一意にする。フォルダ内の一覧は `(user_id, folder_id, id)` の索引で引く |
| `personal-space.ts`・`personal-space.service.ts` | 8 操作の入力と応答、セッションの本人と会社範囲の R-75、DM・案件の部屋の閲覧権限、404・409 を扱う |
| `personal-space.repository.ts` | 読み書きを本人の `user_id` で絞る。登録、フォルダの削除、本人のフォルダ内の一覧では関連する文を D1 の `batch` で実行する |
| `personal-item.sql.ts`・`room-visibility.sql.ts` | `personalTargetStatusSql` で、登録時と閲覧時に同じ状態を判定する。`roomViewableBy` と `roomArchivedForViewer` が有効な利用者とチャンネルの閲覧条件を共有する |
| `personal-item-cursor.ts` | `folder` と登録 ID の組をカーソルに持ち、異なるフォルダのカーソルを拒否する |

`personal_items.access_room_id` はサーバーが登録時に元から求める。`target_id` と `access_room_id` には外部キーを張らず、元の削除を止めずに登録を保持する。フォルダの外部キーは `(folder_id, user_id)` の組で、他人のフォルダに登録が入るのを防ぐ。NULL はフォルダなしを表す。フォルダの削除では本人の登録を先にフォルダなしへ移す。同じ対象を同時に登録しても先の登録を返し、登録先を保つ。

### 一覧の状態

最初に部屋の資格を確認する。非公開チャンネルと案件は参加者、DM は当事者に限る。案件の概要を読める全社員のうち、登録できるのは参加者に限る。資格を確かめられない場合は `inaccessible`。閲覧資格があり、チャンネルのアーカイブだけが理由で開けない場合は `archived`。部屋を見られる場合にだけ、元の行が残っているか確かめる。

| 対象 | 元として確かめる行 |
| --- | --- |
| チャンネル・DM | チャンネル・会話。読み取り専用のチャンネルも登録できる |
| 案件 | 案件と案件の部屋。参加者だけに案件番号と件名を返す |
| メッセージ・返信 | メッセージ。削除の印がある場合は `deleted` |
| ファイル | 投稿済みの添付と投稿。どちらかが消えているか削除済みの場合は `deleted`。添付の後始末で行が消えても、保持した部屋で先に資格を確かめる |

一覧は索引で本人の 1 ページを切り出す。同じ文で資格を判定し、`available` の行だけ表示と移動先を組み立てる。ほかの行の `display` と `destination` はともに `null`。アーカイブ・閲覧不可・削除済みの登録も解除できる。登録やフォルダの操作は本人の関心を明かさないよう、通常のログや監査ログへ対象やフォルダ名を書かない。共通の `authorize` は認可の拒否を記録する。

投稿・返信の本文と添付の有無は、同じ SQL の中で `available` のときだけ Repository へ渡す。本文の保存用の目印は `fromStoredBody` で変換し、`messageExcerpt` は `toSearchText` で書式を除く。改行や連続する空白を半角空白1つにまとめ、両端を除いて、先頭80コードポイントを `display.excerpt` に入れる。81以上なら末尾に「…」を付ける。API は引き続き抜粋を返す。C-227 以降の画面はメッセージ・ファイルの `display` と `destination` を使用しない。

### API の決定

EP-2-25 のクエリは必須の `folder`。ULID または `none` を取り、`Id` で終わる項目が ULID を表す既存の決まりと両立する。登録の応答の `folderId` は ULID または `null`。フォルダは `name_key`・`id` の昇順、登録は `id` の降順。フォルダ数と登録件数に上限を設けず、続きはカーソルで読む。再認証は求めない。保護された API の応答には `Cache-Control: no-store` を付ける。送信元を拒否する共通処理は、その前に個人のデータを含まない 403 を返す。[OpenAPI](../api/openapi.json)・[ADR-0042](../adr/0042-hold-rate-limit-for-personal-space-api.md)

## 画面

#245（C-228）で、`PersonalFolderNameDialog.tsx` の作成・改名の入力に変更があれば、閉じる前に確認する。 [離脱の確認の設計書](drafts.md)

`App.tsx` の `/personal-space` はセッションの利用者 ID を `key` にしてページを作る。`navigation.ts` が案件の次に全員向けの入口を置く。狭い幅ではドロワーに入口があり、登録カードの操作は共通の `components/RowActionsMenu.tsx` にまとめる。画面幅の判定は `hooks/useFolderDesktop.ts` を共通フォルダと共有する。

`PersonalSpaceView` はフォルダを応答順に並べ、最後にフォルダなしを置く。各区画は開いた時に登録を取得し、0 件の区画では取得を省く。`usePersonalItems` は区画を離れたら取得を中止してキャッシュを除き、ページを足すときは `utils/fetch-pages.ts` の `fetchPages` で先頭から取り直す。取得に失敗した場合は前の内容を描かない。同じ画面の取り直し中は直前の成功結果を表示する。フォルダの一覧は利用者ごとのキャッシュを使う。操作の後は `invalidateQueries` で取り直す。整理スペースの操作では、手動のキャッシュ書き込みは使わない。例外は案件のアーカイブの確定（#151 レビュー5回目 重大3・K12）：`features/cases/hooks/useCaseWrites.ts` の `forgetArchivedCase` が、進行中の登録の取得を取り消し、その案件とその部屋のメッセージ・ファイルの項目を、サーバーと同じ「アーカイブされた」形（`display`・`destination` なし）に `setQueryDataUnlessBlocked` で書き換えてから取り直す。取り直しの応答を待つ間も、件名・番号・リンクを描かないため。取得が失敗した状態の一覧は書き換えず、初期の状態に戻す。

`RegisterToPersonalSpaceButton` はチャンネル・DM・案件詳細の見出しで使い、ボタンを押した時点で登録する。`item-link.ts` はチャンネル・DM・案件の画面へ移動する。案件のカードに出す案件番号と件名は整理スペースの SQL 内で取得する。

DM の登録ボタンの名前は「この会話を整理スペースに登録」とする。相手の表示名は見出しで分かる。既存の画面テストが相手の表示名に部分一致するボタンをプロフィール操作として探しているため、登録ボタンの名前には相手の表示名を入れない。

`PersonalItemCard` は旧種類のメッセージ・ファイルについて、元の状態によらず種類と「この種類は登録できなくなりました」を表示する。リンクや元の内容は使わない。広い画面ではボタン、狭い画面では `RowActionsMenu` から登録を解除する。解除後は `useManagePersonalSpace` の取り直しで一覧と件数に反映する。

## 確かめ方と引き継ぎ

`backend/src/db/*personal*.db.test.ts` は制約と状態、添付の後始末、競合、読み取りの索引を、`backend/src/routes/personal-space*.test.ts` は HTTP の認可と応答を確かめる。画面と利用者の切り替えは Testing Library、3 入口からの登録と本人だけの整理は `e2e/personal-space.spec.ts` で確かめる。

`personal-space-excerpt.db.test.ts` は API の抜粋の境界値と閲覧資格を確かめる。`personal-space-legacy-items.test.tsx` と `personal-space-entries.spec.ts` は旧種類の表示と解除を確かめる。E2E ではスレッドのボタンで以前の返信が表示されることも確認する。

チャンネルの物理削除（#498）では、部屋の行が消えた後も削除の記録と確定時の参加者の写しが残る。`personalTargetStatusSql` は `channelDeletedForViewerSql` が真の登録（チャンネル・メッセージ・ファイル）に `deleted` を返し、削除を伝えない相手には `inaccessible` を返す。

画面で「削除済み」と出るのはチャンネルの登録だけ。メッセージ・ファイルの旧い登録は、C-227 を優先して「この種類は登録できなくなりました」と解除のボタンを保つ。#498 の実装計画の 4.8・4.10 は3種類とも「削除済み」と見せる書き方だが、画面は変えていない。

今後の案件の物理削除では、同じように資格を確かめられる記録を残すか、表示を決め直す。#151（151-b）の案件のアーカイブは、その状態を判定に加えた（アーカイブ中の案件の登録の状態は`archived`で、登録の挿入は使用中の部屋だけ。`personal-item.sql.ts`）。`account.repository.ts`の`soleActiveCaseParticipantSql`（唯一の有効な参加者の進行中の案件を数える）は、アーカイブ中の部屋の進行中の案件も数えたままで、151-b では変えない（D-9 と同じ扱い）。利用者の無効化では登録を保持する。開いている画面は別の人の変更を窓への復帰か開き直しで取り直す。フォルダの改名は同じ利用者の後の操作を採用する。

マイグレーション 0038 は既存表の変更やデータの移行を伴わない。本番への 0037・0038 の適用は利用者が行う。
