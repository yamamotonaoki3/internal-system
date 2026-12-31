# チャンネルのメッセージの投稿・一覧と2秒ポーリング（Issue #201）

## 目的

チャンネルの参加者が、メッセージを投稿し、同じチャンネル（S-05）を開いている人の画面に、再読み込みなしで（2秒間隔のポーリングで）新着が出るようにする。あわせて、DM・スレッド・案件が後で使う「最後のID以降を取るAPI」の土台を作る（ADR-0004）。コードは書き写さず、ファイル名・関数名で指す。

## 範囲

| 区分 | 内容 |
| --- | --- |
| このIssueで作ったもの | EP-1-01（一覧）・EP-1-02（投稿）のうち、本文だけのチャンネルの部分／`messages`テーブル（migration 0012）／EP-2-06への`canPost`の追加／S-05の一覧・入力欄・2秒ポーリング／共通部品`TextAreaField` |
| 親#133に残すもの（未実施） | 未読（3-1。#124が要る）【Issue #237で、チャンネル・DMの未読の件数と既読を実装した。[unread.md](unread.md)。元の記述は残す】、下書き（1-1 AC-4）、退職者の併記（1-1 AC-3の後半）【Issue #238で、チャンネルの退職者の併記を実装した。下の「退職者の併記（Issue #238）」。元の記述は残す】、編集・削除（#134）、Markdown、添付、メンション、リアクション、スレッド（返信）、DM【Issue #136で、DMの部屋の一覧・投稿は実装した。下の「DMの部屋（Issue #136）」。元の記述は残す】、過去へのスクロール（画面の「さらに古いメッセージ」）、自動スクロール、投稿の印（`pendingMarks`）、WebSocket（#117） |【Issue #239で、チャンネル・DMの入力欄の下書きと離脱の確認を実装した。[drafts.md](drafts.md)。元の記述は残す】【Issue #134で、編集・削除とマークダウンの表示を実装した。[message-edit-markdown.md](message-edit-markdown.md)。元の記述は残す】
| 後続 Issue | 無効な部署のチャンネルの編集・削除は #134、通常の投稿と投稿用の添付は #154（154-a、C-243）で拒否するようにした。投稿のレート制限は X-8、キャッシュの件数の上限は親 #133、同時50人・2秒の実測は #160 で扱う。 |

## ファイルと役割

### バックエンド

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts`、`backend/db/migrations/0012_add_messages.sql` | `messages`テーブルと索引`messages_room_id_id_idx`（`room_id`, `id`）。`db:generate`で生成したmigration（手で書き換えていない）。本文の下限（1文字以上）だけをCHECKにし、上限はアプリで検証する（SQLiteの`length`はコードポイント数でUTF-16と数え方が違うため）。返信・編集・削除用の列は入れていない（後から`ADD COLUMN`で足せる） |
| `shared/message-rules.ts` | 本文の上限`MESSAGE_BODY_MAX_LENGTH`・`messageBodySchema`・純粋関数`canPostToChannel`の**定義元**。サーバーと画面が参照する。サーバー側の検証は省略しない【Issue #270の2つ目（C-205）：`isBlankMessageBody`（空白・改行だけは空）・`MESSAGE_BODY_REQUIRED_MESSAGE`・空を通す`messageBodyMaybeBlankSchema`・`messageContentMaybeBlankSchema`を足した。`messageBodySchema`・`messageContentSchema`の意味は変えていない（下書きなどほかの利用者のため）】 |
| `backend/src/db/message-body.ts`（#270の2つ目。C-205） | 本文なし（添付だけの投稿）の**目印**を知っている唯一のファイル。`toStoredBody`（API → 保存。空白だけなら目印）・`fromStoredBody`（保存 → API。目印だけ空文字）・`isStoredEmptyBody`・`storedBodyIsEmpty`（SQLの比較の断片。値はパラメータ）・`assertBodyOrAttachments`（投稿・返信の守り）。詳細は下の「添付だけの投稿と本文の目印」 |
| `backend/src/lib/ulid.ts` | `ulidAfter(previous, now)`を足した。指定したIDより必ず大きいULIDを返す（既存の`createUlidFactory`・`newUlid`は変えていない） |
| `backend/src/lib/cursor.ts` | 「最後のID以降」の共通部品`afterIdQuerySchema`（`after`は必須・ULID形式、`limit`は1〜100で既定100）と`toAfterIdPage`（`limit+1`件から`items`と`hasMore`を作る）を足した。DM・スレッドなどが同じ部品を使う |
| `backend/src/db/message.repository.ts` | `createMessageRepository`が`listLatest`（新しい順）・`listAfter`（ID昇順）・`maxId`・`findDisplayName`・`insertIfOrdered`（条件付きの投稿）を扱う。見えるかの読み取りは`channel.repository.ts`の`findForViewer`を再利用する。`withMessages`が構成する【Issue #136で、`findDirectForParticipant`（自分が当事者のDMか・相手が有効か）と、`insertIfOrdered`のDMの条件を足した】【Issue #238で、内部の関数`selectWithAuthor`が`users`を主キーでINNER JOINし、投稿者の今の有効・無効（`users.is_active`）を一覧の各行に付けるようにした。`listLatest`・`listAfter`が共用する。SQLは1ページ1文のまま。元の記述は残す】【Issue #134で、一覧の項目に`editedAt`・`deleted`を足し、削除済みの`body`を`null`にした。`findForModification`・`isDepartmentActive`・DAO（`message-modify.sql.ts`）の呼び出しを足した。`insertIfOrdered`のINSERT…SELECTは、末尾に新しい3列分のNULLを足した（元の記述は残す）】 |
| `backend/src/services/message.service.ts` | `createMessageService`が`list`・`post`を扱う。判定の順、お知らせ専用の権限（`authorize`）、表示名の取得、IDの作り直し（再試行）と503への変換。`withMessageService`が構成する【Issue #136で、DMの部屋の枝（当事者か → 権限 → 相手が有効か）を足した。下の「DMの部屋の判定の順」】【Issue #134で、`edit`・`remove`を足した。判定の順は[message-edit-markdown.md](message-edit-markdown.md)】 |
| `backend/src/routes/messages.ts` | `messageRoutes`（`GET /:roomId/messages`・`POST /:roomId/messages`）。入力は`validate`で確かめ（不正は422）、受付と返却だけを行う。`backend/src/index.ts`が`/api/rooms`へ登録する【Issue #134で、`messageItemRoutes`（`PATCH`・`DELETE /api/messages/:messageId`）を足した】 |
| `backend/src/db/channel.repository.ts` | `findForViewer`の取得項目に`purpose`を足した（足しただけ） |
| `backend/src/services/channel.service.ts` | EP-2-06の応答に`canPost`を足した。判定は`can`（拒否を監査に記録しない）で行い、規則は`canPostToChannel`の1か所にする |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 2操作のAPI仕様と、実routeとの契約確認（`openapi.test.ts`の組み立てに`/api/rooms`を足した） |
| `backend/db/seeds/cleanup.sql` | `messages`の削除を足した（外部キーの順：メッセージ → 参加者 → チャンネル → ルーム） |
| `stryker.config.json` | ミューテーションの対象に、メッセージ関連の重要処理（`shared/message-rules.ts`・`message.repository.ts`・`message.service.ts`・`routes/messages.ts`・`ulid.ts`・`cursor.ts`、フロントの`api`・`hooks`・`merge-messages.ts`・`components`）を足した（認可・取りこぼし防止の重要処理。ADR-0020の範囲） |

### フロントエンド

依存の向きは、pages → features → 共通。`features/messages/`は`index.ts`だけを公開し、`features/channels/components/ChannelDetailView.tsx`がそこから`RoomMessages`を使う。DM・スレッドが後で同じ部品を使えるよう、`channels`の中には置いていない。

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/messages/api/message-api.ts`、`query-keys.ts` | `fetchLatestMessages`・`fetchMessagesAfter`・`postMessage`。共通の`apiClient`だけを使い、応答はzodで検証する。`messageKeys.room(roomId)`が部屋ごとのキー【Issue #238で、zodのスキーマの`author.isActive`を必須にした。欠けた応答は、取得の失敗として扱う】 |
| `frontend/src/features/messages/polling.ts` | `MESSAGE_POLL_INTERVAL_MS`（2000）と`MESSAGE_POLL_MAX_CONSECUTIVE_FETCHES`（5）。画面だけで使う値のため`shared/`には置かない |
| `frontend/src/features/messages/merge-messages.ts` | `mergeMessages`。既存の一覧と新着を、IDで重複を除いてID昇順に並べる純粋関数 |
| `frontend/src/features/messages/hooks/useRoomMessages.ts` | 2秒ごとの取得。`refetchInterval`で繰り返す【Issue #134で、クエリに`gcTime: 0`を足した。部屋の画面を外れたらキャッシュを捨て、開き直すと最新の一覧から取り直す】 |
| `frontend/src/features/messages/hooks/usePostMessage.ts` | 投稿。成功したらその部屋の一覧を`invalidateQueries`で取り直し、取り直しが終わるまで送信中のままにする |
| `frontend/src/features/messages/schemas/message-form.ts` | 入力チェック。本文の規則は`shared/message-rules.ts`を参照する【Issue #270の2つ目：`messageFormSchemaFor({ hasAttachments })`に置き換えた（添付があれば空を通す）】 |
| `frontend/src/features/messages/components/` | `RoomMessages`（一覧と入力欄を並べる。`roomId`・`canPost`・`joined`を受け取る）・`MessageList`（読み込み中・エラー・0件・ありの4つの状態。`role="log"`・`aria-live="polite"`）・`MessageComposer`（入力欄。React Hook Form＋Zod）【Issue #136で、`RoomMessages`に任意のprops（`notFoundText`・`emptyText`・`cannotPostText`・`retiredAuthorIds`・`onPosted`・`onPostError`）を足した。既定値はチャンネルの文言と動きのままで、DMは`features/dms`から渡す。`MessageList`は`emptyText`・`retiredAuthorIds`、`MessageComposer`は`onPosted`・`onPostError`を受ける】【Issue #238で、`MessageList`が`author.isActive`が偽の投稿者の表示名に「（退職者）」を、文字だけで併記するようにした（`isRetired`＝`!isActive`または`retiredAuthorIds`に含まれる）。退職者の名前にはボタン・リンクを付けない。下の「退職者の併記（Issue #238）」】【Issue #237で、`RoomMessages`に任意のprop`onLatestMessageIdChange`を足した。表示している最新のメッセージIDが変わったときに呼ぶ（0件・取得失敗では呼ばない）。渡さなければ既存の動きのまま。既読の送信は`features/unread`が行い、`messages`は`unread`を参照しない。[unread.md](unread.md)】 |【Issue #239：`RoomMessages`が`useSignedInUserId`で利用者IDを取り、`MessageComposer`の`key`を`<利用者ID>:<部屋ID>`にして渡す。`MessageComposer`は`useDraft`・`useLeaveGuard`で下書きの復元・保存と離脱の確認を行う。元の記述は残す】【Issue #134で、1件の表示を`MessageItem`に分け、本文を`MessageBody`（マークダウン）に替えた。`MessageList`・`RoomMessages`は`currentUserId`・`canModifyOwn`を受ける】
| `frontend/src/features/messages/components/RoomMessages.tsx`（#243） | 任意の`renderAuthorProfileActions`を受け、`MessageList`へ渡す。渡す画面は`ChannelDetailView`だけ |
| `frontend/src/features/messages/components/MessageList.tsx`（#243） | `renderAuthorProfileActions`を各`MessageItem`へ渡す。退職者かの判定は`retired-author.ts`の`isRetiredAuthor`で行う |
| `frontend/src/features/messages/components/MessageList.tsx`・`MessageItem.tsx`（#561） | 任意の`renderAction`を受け、行の末尾に呼び出し側の操作を描く（スレッドの返信の「案件全体に共有」。削除済みの行でも呼ぶ）。`messages`の公開部分に`usePostMessage`と、型`RenderReplyAction`・`ThreadReplyActionContext`を足した（`features/cases`が使う）。詳細は[cases.md](cases.md) |
| `frontend/src/features/messages/components/MessageItem.tsx`（#243） | 内部の`MessageAuthor`が、入口を渡され、退職者でない場合だけ`ProfileCardTrigger`を出す。入口を渡された画面では、行の頭を`div`で包む。詳細は下の「投稿者の名前からのプロフィールカード（Issue #243）」 |
| `frontend/src/features/messages/describe-error.ts` | 通信の失敗を利用者向けの文にする。`features/channels/describe-error.ts`と**内容が重複している**（下の「未実施・未決定」） |
| `frontend/src/components/TextAreaField.tsx` | 複数行の入力欄の共通部品（`TextField`と同じ作り）。素の`textarea`にクラスを書かない規則（ADR-0015）のために足した |
| `frontend/src/features/channels/api/channel-api.ts` | 詳細のスキーマに`canPost`を足した |
| `frontend/src/features/channels/components/ChannelDetailView.tsx` | 見出しの下に`RoomMessages`を置いた。未参加の公開チャンネルでは、入力欄の代わりに既存の「参加する」の案内を出す。【#243：`renderAuthorProfileActions`を渡し、自分以外の有効な投稿者のカードに`StartDmButton`を差し込む。自分の判定には既存の`selfId`を使い、セッションの利用者が未確定の間も出さない（C-216）】 |

## 不変条件：部屋の中では、コミットの順にIDが増える

「最後のID以降」で新着を取る方式（`after=最後に見たID`）は、**後からコミットされたメッセージのIDが、すでに見たIDより小さい**と、そのメッセージを永久に取りこぼす。ULIDの単調性は同じWorkerのインスタンス内でしか保証されない（`ulid.ts`の説明、[調査メモ](../research/design-foundation.md)の12章）。別のインスタンスが少し遅れた時計で作ったIDや、同じミリ秒で乱数部が小さいIDは、先にコミットされた大きいIDより小さくなり得る。

そこで、アプリの時計に頼らず、DBで次の不変条件を保証する。

- **部屋の中では、コミットの順にIDが必ず増える**。投稿が成功したメッセージのIDは、その時点の部屋の最大のIDより必ず大きい
- したがって、`after=最後に見たID`で読む利用者は、後から確定したメッセージを必ず次の取得で得る（取りこぼさない）

### 条件付きのINSERT…SELECT

`message.repository.ts`の`insertIfOrdered`は、確認と挿入を**1文**で行う。挿入は、次のすべてを満たすときだけ行われ、挿入した行数（1か0）を返す。

1. **IDの順序**：同じ部屋に、挿入するID以上のIDがない（`NOT EXISTS (… room_id = ? AND id >= ?)`）
2. チャンネルがアーカイブされていない
3. 投稿者が今も参加者である
4. お知らせ専用（`purpose = announcement`）なら、投稿者がそのチャンネルの部署のオーナー、または全体管理者である

**【Issue #136で、DMの部屋を足した（C-168）。元の記述は残す】** 1に加えて、2〜4（チャンネルの条件）**または**次の条件のどちらかを満たすときに挿入する（SQLでは`(チャンネルの条件) OR (DMの条件)`）。5. DMの条件：投稿者がその部屋の当事者であり（`conversation_members`に行がある）、かつ当事者に無効な社員（`users.is_active = 0`）がいない。チャンネルの部屋は`conversation_members`に行がなく、DMの部屋は`channels`に行がないので、2つの条件が同時に成り立つことはない

DMの権限（`perm.dm.message.send`）は、**SQLに入れない**。固定ロール（メンバー・オーナー・全体管理者）がすべて持つため、チャンネルの通常の投稿（権限の判定がSQLにない）と同じ扱いにし、Serviceの`authorize`だけで確かめる。権限を持たせない（カスタムロール等）仕組みが入るときは、お知らせ専用のように、SQLの条件との一致をテストで固定する。

2〜4は、Serviceが投稿の前に確かめた後で状態が変わっても（アーカイブ・退出・オーナー交代）、条件を破る行を残さないための二重の守り。1文なので、確認から書き込みまでの間に別の投稿が入ることがない。

### 前提：D1は書き込みを直列に実行する

この1文が原子的であることは、D1が1つのデータベースへのクエリを1つずつ（直列に）処理することに依存する。根拠とする公式文書：

- <https://developers.cloudflare.com/d1/platform/limits/>
- <https://developers.cloudflare.com/d1/worker-api/d1-database/>

**状態：確認済み（2026-11-10。実装担当が上の公式文書を確認した。記載の要旨）。** limitsのページに「Each individual D1 database is inherently single-threaded, and processes queries one at a time」とある。各データベースは単一のDurable Objectで支えられ、read replicationを使うと、各レプリカは別のDurable Objectになる。d1-databaseのページには、`batch`は「sequentially, non-concurrently」に実行されるとある。この設計書の作成者自身は本文を取得していないため、要旨は実装担当の報告による。Cloudflareの文書は変わり得るので、仕様が変わったと分かったときは、この節を見直す。**前提：読み書きとも primary を使い、Sessions API・読み取りレプリカを使わない。** 直列実行が成り立たなくなったときは、案B（取得時に最後のIDの数秒前から読み、画面でIDにより重複を除く）の併用を検討する（弱い保証のため単独では採らない）。

**読み取りレプリカ（Sessions API）を使わない前提。** 今は使っていない。使うと、ポーリングが古いレプリカを読むことがあるが、増える方向（古い側が見えるだけ）なので、次の`after`で拾え、取りこぼしにはならない。ただし前提が変わるため、使う前にこの節を見直す。

### 追加の読み取りが要らない通常の場合

時計がそろっていれば、最初のIDで1回で挿入できる。条件のために索引`(room_id, id)`の末尾を1回読むだけで、追加の問い合わせは発生しない。

## 処理の流れ

### 判定の順（Service。この順を変えない）

`createMessageService`の`list`・`post`は、次の順で判定する。

1. **見えるか**（`channel-rules.ts`の`canViewChannel`）：アーカイブされておらず、公開か、参加中の非公開。見えなければ**404**。存在しない・非公開で未参加・アーカイブ済み・チャンネルでない部屋（DMなど。`channels`に行がない）を区別しない（存在を開示しない）【#147（147-C-1）：「参加中」は有効な参加者（`activeChannelMember`）。投稿・編集・削除・リアクション・既読位置の書き込みの条件も同じ。本文・返信を読む SQL には`roomViewableBy`を入れ、確認と取得の間に無効化が確定しても返さない。本文の後に別の文で読む付随の情報（メンション・リアクション・添付）にも、`messageViewableBy`で同じ資格の条件を入れた（#297。閲覧者は必須の引数）。無効な利用者は参加の行が残っていても書き込めない。[cases.md](cases.md)の「147-C-1 が広げた経路」】
2. **参加者か**：未参加なら**403**（公開チャンネルは未参加でも**読める**ので、一覧は200、投稿だけが403）
3. **お知らせ専用なら権限**（`purpose = announcement`のとき）：`perm.announcement.post`を部署の範囲（`channel.departmentId`）で`authorize`する。持たなければ**403**。拒否は`authorize`が`logger.audit`に記録する。全体管理者・オーナーでも、**未参加なら②で403**（参加者だけが投稿できる、を先に判定する）
4. 本文の形（1〜4,000文字、空白だけは不可、余分な項目は不可）は**Controllerの`validate`が先に422**にする。見えないチャンネルに不正な本文を送ると422になり得るが、本文の形だけの判定で、存在の開示にはならない（既存の`channels`のルートと同じ順序）【Issue #270の2つ目（C-205）：本文が**空（空白だけ）**でよいのは、添付が1件以上あるときだけ。投稿・返信は、Controller の`postSchema`が、本文が空で`attachmentIds`も空のときに限り422（`fields: body`）にする（順は従来どおり Controller が先）。**編集**は、空の本文を Controller では断らず、Service の`edit`が①〜⑤の後に、見える添付が0件なら422にする（他人の投稿は403、存在しない投稿は404が先。C-171(2) の一部の置き換え）。詳しくは[message-edit-markdown.md](message-edit-markdown.md)の「本文を空にする編集」。元の記述は残す】

【#499-a・C-242】メッセージ一覧と返信一覧は `canReadChannel` でアーカイブ中の閲覧資格を確認する。本文と返信を読む SQL は `roomReadableBy`、投稿済みの添付・リアクション・メンションを読む SQL は `messageReadableBy` を使う。削除中は取得から除く。メッセージ一覧と部屋の依頼の印は `requireRoomReadable`、お知らせの変更依頼の作成・詳細と緊急削除の申請は `requireRoomVisible` を使う。投稿と返信の書き込みはアーカイブ中も 404 とする。

【Issue #500・C-244】EP-1-01 の応答は、アーカイブ中のチャンネルに限り `archived: true` を付ける（使用中と DM では省く。同じ batch で読んでいる部屋の状態を使い、問い合わせは増えない）。`useRoomMessages` は、取得に成功した応答がこの印を持つときに `onRoomArchived` を呼ぶ。開いている画面の切り替えは [channels.md](channels.md) の「開いている画面を読むだけに切り替える（#500）」。

最新と差分のページは、部屋の閲覧資格・アーカイブ状態を同じ batch で読む。資格がなくなった部屋は 404 とし、資格がある部屋に投稿や新着がなければ空の 200 を返す。メッセージ一覧では削除を伝えてよい相手に `CHANNEL_DELETED` を返し、画面が以前の本文とキャッシュを捨てる。返信ページは取得時点でアーカイブ中なら `archived: true` を返し、開いていた S-35 を含むすべてのスレッドの入口で既読の要求を止める。

【#501 PR-B2・C-249】EP-1-01 の応答（`after` の有無の両方）は、ほかの管理者がアーカイブの前に待っている（EP-2-49）間、書き込める参加者に限り `closeCall: true` を付ける（ない時は項目を省き、`false` は出さない）。`archived` と同じ `roomReadState` の1列（`closeCallVisibleSql`）で読むので、問い合わせは増えない。時刻は Service が時計（`now().getTime()`）を読み、一覧4関数の末尾の `nowMs` で明示して渡す（省略時の `Date.now()` は既存の呼び出しの互換のためだけ）。表示の制御だけで、認可には使わない。条件は [channels.md](channels.md) の「アーカイブ前の呼びかけ（#501 PR-B2）」。画面での使い方は PR-C で決める。

#### 無効な部署への投稿と添付（Issue #154、154-a）

- `message.service.ts` の `requirePostable` は、チャンネルの閲覧資格、参加、案件の書き込み権限と状態、お知らせ専用の投稿権限を順に確かめる。その後に部署が無効なら `409 CONFLICT` を返す。通常の投稿には「部署が無効になっているため、投稿できません」、投稿用の添付には「部署が無効になっているため、添付できません」を返す。
- `department-writable.sql.ts` の `departmentWritable` は、部署なし、または有効な部署を条件にする。`message.repository.ts` の `insertIfOrdered` と `attachment.repository.ts` の `roomInsertable` が書き込みの時点でこの条件を確かめる。`roomInsertable` は通常の投稿用と返信用の両方に適用する。
- 投稿の確認後に部署が無効になると、書き込みは0行になり、`post` が `requirePostable` を呼び直して 409 にする。投稿の ID の作り直しには進まない。添付も登録が0行なら `attachment.service.ts` が実体を片付け、書き込み資格を読み直して同じ 409 を返す。
- 閲覧には `canReadChannel` と `roomReadableBy` を使う。有効な社員は未参加でも公開チャンネルの本文を読め、参加者は既読を更新できる。S-05 の詳細と操作の表示は [channels.md](channels.md) を参照する。

#### DMの部屋の判定の順（Issue #136。C-168。元の記述は残す）

上の1の「チャンネルでない部屋（DMなど）を区別しない」は、**当事者でないDM**を指すように変わった。部屋の種類は、まずチャンネルとして探し（`findRoomForViewer`）、見つからなければDMとして探す（`findDirectForParticipant`。自分が当事者のDMなら、相手が有効かを返す）。チャンネルの経路の問い合わせは増やしていない。DMの部屋は、次の順で判定する。

1. **当事者か**：当事者でない・存在しない部屋は**404**（文言はチャンネルと同じ。全体管理者・オーナーも当事者でなければ404）
2. **権限**：一覧は`perm.dm.message.view`、投稿は`perm.dm.message.send`を`authorize`する。持たなければ**403**（拒否は`authorize`が監査に残す）
3. **（投稿だけ）相手が有効か**：無効なら**409**（`CONFLICT`）。一覧は相手が無効でも**200**で読める

投稿の0行のときの再判定でも、同じ順で確かめる（当事者でなくなれば404、相手が無効になっていれば409）。DMの詳細（`GET /api/dms/:roomId`）は`dm.service.ts`が扱い、詳しい順番は[dms.md](dms.md)に書く。

### 投稿（`POST /api/rooms/:roomId/messages`）

1. `post`が判定の順を確かめ、`findDisplayName`で投稿者の現在の表示名を取る（`users`がなければ401）
2. `newUlid`でIDを作り、`createdAt`を取り、`insertIfOrdered`を呼ぶ。`sender_id`・表示名はセッションの利用者から決め、本文の`body`以外は受け付けない（`strict`）
3. 1行入ったら、`id`・`roomId`・`createdAt`を返す（201）
4. **0行のとき**（`changes = 0`）は、もみ消さずに原因を読み分ける：
   1. 判定の順（見えるか・参加者か・権限）をもう一度確かめる。崩れていれば、**404／403**にする（再試行を使い切った最後の挿入の後にも確かめ、503に隠さない）
   2. 崩れていなければ、**IDが部屋の最大以下だった**。`maxId`で最大のIDを読み、`ulidAfter`で**それより必ず大きいID**を作って、再試行する
5. **再試行は3回まで**（最初の1回に加えて）。上限を超えたら、WARNでログに残し（`roomId`だけ。本文は出さない）、**503** `SERVICE_UNAVAILABLE`を返す。使い切った後の状態の再確認で404／403になる場合は、そちらを優先する
6. **`createdAt`は再試行のたびに取り直す**。作り直したIDの投稿が、直前の投稿より過去の時刻にならないようにするため
7. 未知のDBエラーはそのまま再送出する（`app.onError`に任せる）

### `ulidAfter`

指定したIDより必ず大きいULIDを返す。時刻部は`max(now, 前のIDの時刻)`で、前のIDと同じ時刻になるときは、乱数部に1を足して昇順を保つ。乱数部が桁あふれするときは`Error`を投げる。形式が不正なID・範囲外の時刻も`Error`。

### 一覧（`GET /api/rooms/:roomId/messages`）

- クエリは`after`・`cursor`・`limit`。**`after`と`cursor`の同時指定は422**（排他）。余分なクエリは422
- **`after`なし**：新しい順に`limit`件（既定`PAGE_LIMIT.message`＝50）と`nextCursor`（より古い側の続き。`cursor.ts`の`afterCursor`・`toPage`）。画面の初回の取得に使う
- **`after`あり**：ID昇順で、`after`**より後**（`after`自身は含まない。`afterId`は`gt`）を`limit`件（既定100、最大100）。**取得上限**を超える分があるとき`hasMore`が真になる（`limit+1`件を読み、`limit`件に切る）。壊れた`after`は422
- 項目は`id`・`roomId`・`author`（`id`・`displayName`）・`body`・`createdAt`。EP-1-01のそのほかの項目（`editedAt`・`deleted`・`attachments`・`reactions`・`replyCount`・`pendingMarks`）は範囲外のため返さない【Issue #238で、`author`に`isActive`（投稿者のアカウントが今有効か。`users.is_active`の今の値）を足した。`after`あり・なしの両方。本名などは返さない。元の記述は残す】【Issue #140で、`attachments`（`{ id, name, kind, contentType, size }`の配列。ID昇順。削除済みは`[]`）を足した。元の記述は残す】
- GETはDBを変えない。一覧は`messages`だけを読む（表示名はスナップショット列のため`users`を結合しない）【Issue #238で、`isActive`のために`users`を主キーでINNER JOINするようにした。表示名はスナップショットのままで、結合は有効・無効だけのため。SQLは1ページ1文のまま。実行計画は`messages_room_id_id_idx`と`users`の主キー。テストでSQLの数と実行計画を固定している。元の記述は残す】

### 表示名のスナップショット

`messages.sender_display_name`に、**投稿時点**の`users.display_name`を保存する。応答の`author.displayName`はこの値を返すので、投稿者が後で表示名を変えても、過去の投稿は変わらない（AC-6）。退職者の併記は親#133に残す。【Issue #238で、併記を実装した。下の「退職者の併記（Issue #238）」。元の記述は残す】

### 退職者の併記（Issue #238）

チャンネルの一覧でも、投稿者のアカウントが今は無効なら、表示名に「（退職者）」を併記する（1-1 AC-3の後半）。表示名は投稿時点のスナップショットのまま変えず、併記は「今は無効」であることだけを示す。

- バックエンド：EP-1-01の`items[].author.isActive`を、`message.repository.ts`の`selectWithAuthor`が`users`との主キーのJOINで返す。応答に出すのは真偽だけで、本名・ステータスなどは返さない
- フロントエンド：`message-api.ts`のzodで`isActive`を必須にする。`MessageList.tsx`の`isRetired`が、`isActive`が偽、またはDMの`retiredAuthorIds`に含まれるときに、文字だけで併記する。退職者の名前には、ボタン・リンクを付けない（プロフィール・DMへ進ませない。C-74）
- DMの`retiredAuthorIds`は残す。同じ表示を2つの経路で出す重複の整理は#242で行う（[dms.md](dms.md)）
- 有効な投稿者の名前にプロフィールカードを付けることは、このIssueの範囲外。画面一覧S-05の記述との食い違いとして、#243で扱う【Issue #243で実装した（チャンネルのメッセージ一覧だけ。C-216）。下の節を参照。元の記述は残す】

### 投稿者の名前からのプロフィールカード（Issue #243）

S-05のチャンネルのメッセージ一覧で、有効な投稿者の名前からS-27を開けるようにした（2026-12-01。C-216）。既存の`features/profile/ProfileCard.tsx`の`ProfileCardTrigger`を使い、API・バックエンド・DB・社員区分・権限は変えていない。

- **入口を渡した画面だけ**：任意の`renderAuthorProfileActions`を、`ChannelDetailView`から`RoomMessages` → `MessageList` → `MessageItem`へ渡す。渡すのは`ChannelDetailView`だけ。DM（S-06）・案件の部屋（S-17）・スレッド（S-05内のスレッドと`ThreadsPage`を含む）の投稿者の名前は、文字のまま
- **主な入出力**：`renderAuthorProfileActions`は、行の`author`（`id`・`displayName`・`isActive`）を受け、カード内に足す操作の要素を返す。`MessageItem.tsx`の`MessageAuthor`が、その戻り値を`ProfileCardTrigger`の`actions`に渡す。`messages`から`dms`を参照すると既存の逆向きの依存と循環するため、`StartDmButton`は`channels`側から差し込む
- **退職者は対象外**：`isRetiredAuthor`による既存の判定を保つ。退職者の名前は、投稿時点の表示名と「（退職者）」の文字だけで、名前のボタン・リンク・カードは付けず、カードからDMへ進む操作も出さない
- **行の名前と本人の特定**：行の名前とボタンの名前は`author.displayName`（投稿時点のスナップショット）のまま。カードには現在の表示名を出すが、取得の後も閉じた後も行の名前を書き換えない。カードの`userId`とDMの`partnerUserId`には、ともに行の`author.id`を渡す。自分かの判定もIDで行い、同じ表示名の別人を取り違えない
- **DMの操作**：ほかの有効な投稿者のカードには「DMを送る」を出し、その人とのS-06へ進む。自分のカードは開けるが「DMを送る」は出さない。セッションの利用者が未確定の間も出さない（C-216）。カードの中身は開いたときだけ取得する。開閉・キーボード操作・閉じた後のフォーカスの戻りは既存の`ProfileCardTrigger`が担う
- **行の頭の要素**：`renderAuthorProfileActions`を渡された画面でだけ、名前・時刻などを包む要素を`p`から`div`にする（退職者の行も同じ）。`ProfileCardTrigger`が返す`popover`の`div`を`p`の中に入れないためである。中身の順と見た目の余白は変えず、渡さない画面は`p`のまま。読み上げに関する既知の制限（U3）は下の表に記録する

### 認可：お知らせ専用の権限（ServiceとSQLの両方）

お知らせ専用への投稿の権限は、**同じ規則を2か所で判定する**。

| 場所 | 判定 | 役割 |
| --- | --- | --- |
| Service（`requirePostable`の`authorize`） | `perm.announcement.post`を部署の範囲で。権限を持つのは、自部署のオーナーと全体管理者（`permission-resolver.ts`） | 拒否を`logger.audit`に残す。403を返す |
| SQL（`insertIfOrdered`の条件4） | 役割`ROLE_IDS.owner`（同じ`department_id`）か`ROLE_IDS.globalAdmin`の`EXISTS` | 確認から書き込みまでの間にオーナーが交代しても、交代前のオーナーの投稿を通さない |

この2つが食い違うと、権限の定義とSQLが別の人を許してしまう。**4者（自部署のオーナー／全体管理者／一般の参加者／他部署のオーナー）で、Serviceの判定とSQLの結果が一致する**ことを`backend/src/services/message.postable-permission.test.ts`で固定している。権限の定義（`backend/src/lib/permissions.ts`）を変えるときは、このテストが落ちるはずなので、SQLも同時に直す。

- **全社連絡（`company_general`）は、参加者なら誰でも投稿できる**。権限で制限するのはお知らせ専用だけ。`department_id`が`NULL`のため、部署の範囲を`authorize`・`can`に渡さない。この規則は`canPostToChannel`・EP-2-06の`canPost`・投稿APIのいずれも同じ
- **仮定U-14**：要件（use-cases・2-1 AC-16・2-3）に全社連絡の投稿制限の記載がないため、「制限はない」と仮定した。**デモで利用者に確認する**
- 詳細（EP-2-06）の`canPost`は`can`で判定し、監査に記録しない。拒否を記録するのは投稿APIの`authorize`だけ（お知らせ専用の詳細を一般の参加者が開いても、拒否の監査は増えない）

### 監査ログ

**投稿の監査ログは残さない**。EP-1-02に監査（X-12）の指定がなく、Skill「バックエンド」の対象（ログイン・権限変更・認可の拒否・管理者の操作）にも当たらない。認可の拒否は`authorize`が記録する。投稿は`INSERT`1文で原子的に書く。

### フロントエンドのポーリング

`useRoomMessages`が、一覧を**Queryのキャッシュだけ**に持つ（`useState`にコピーしない）。

- 初回（キャッシュが空）：`fetchLatestMessages`で最新50件（新しい順）を取り、昇順に直す
- 以降：キャッシュの**末尾のID**から導いた`after`で`fetchMessagesAfter`を呼ぶ。`hasMore`が真の間は待たずに続けて取り、**1回のポーリングで最大5回**（`MESSAGE_POLL_MAX_CONSECUTIVE_FETCHES`）。残りは次の間隔で取る。`mergeMessages`でIDの重複を除いて昇順にする
- 繰り返し：`refetchInterval`が**2秒**（`MESSAGE_POLL_INTERVAL_MS`。`polling.ts`）。`useEffect`・`setInterval`は使わない
- **非表示のタブでは止まる**（`refetchIntervalInBackground`は既定の偽）。`useRoomMessages`の`visibilitychange`の購読が、非表示から表示に戻ったとき、次の間隔を待たずに取り直す（取得中なら重ねない）。取りこぼしは`after`で起きない
- **停止する失敗**：401・403・404は、待っても直らないので`refetchInterval`が偽を返し、要求を重ねない。401は共通の処理（`features/auth/unauthenticated-handler.ts`）が1回だけ`/login`へ移す。404で止まったら、`RoomMessages`が「このチャンネルは表示できません」を出し、一覧も入力欄も出さない（403で`/login`には移らない）
- それ以外の失敗（500など）：`retry: false`で、取得済みの一覧をキャッシュに残したまま、`MessageList`が上にエラーを出し、次の間隔でもう一度取る。取得に失敗したのに0件とは出さない
  - 【Issue #505（505-a）、C-240 の項目 2】チャンネルと DM では、一時的な失敗で取得済みの一覧を捨てる。`RoomMessages` は案内と「もう一度読み込む」を出し、入力欄を保つ。手動の取り直しと定期取得は同じ Query を使い、取得中は要求を重ねない。回復の取得は `after` を使わず最新から始め、成功まで案内を保つ。`CaseConversation` は #510 で案件の閲覧資格を確かめる方法と合わせて見直すまで、取得済みの一覧を保つ。
  - `RoomMessages`・`ThreadReplies`・`ThreadList` は、データを捨てた失敗を `useDisplayReadError` で同期に受ける。React 向けの通常の Query 通知が次のタスクにまとめられている間に、別の部品の描画だけが確定しても、旧本文・添付・親の抜粋を残さないため。定期取得の成功など、通常の表示の更新は引き続き Query の購読結果を使う。
  - お知らせの一覧で依頼や緊急削除の詳細を開いていた場合、`MessageList`・`MessageItem` は `PendingMarks` の購読を維持し、投稿の本文と添付を隠す。開いた詳細は `ChangeRequestDetailStore` が管理し、詳細の鮮度を判定する。拒否が届いた詳細は Store の既存の処理で閉じ、対象の Query を破棄する。
  - `MessageList` は、復旧後の最新ページにその投稿が含まれない間も、開いた詳細の購読と書きかけの編集欄を保つ。保持する行の情報は投稿 ID と編集中の識別子。本文・添付を表示できるのは、投稿を取得してから。取得するまで保存を無効にし、投稿の削除や編集資格の喪失を確認したら編集欄を閉じる。保存の応答が後から届いた場合は、その操作を行った編集欄の記録だけを片付ける。
- 自分の投稿の後の取り直しと定期の取り直しが重なっても、同じキーの取得は1つにまとまり、`mergeMessages`が重複を除く。別のチャンネルへ移ると、キーが変わるので混ざらない
- `notifyOnChangeProps`で、取得のたびの`isFetching`の切り替えでは描き直さない

## 手での書き込みの確かめ（Issue #431）

画面が問い合わせのエラーを見て中身を隠している間は、操作の結果でエラーを解除しない。TanStack Query の手での書き込みは問い合わせを成功にするため、`frontend/src/lib/query-write-guard.ts` の `setQueryDataUnlessBlocked` を通し、`findQueryWriteBlock` が状態を確かめてから同じ同期処理の中で書く。進行中の取得を取り消す箇所では、取り消しの完了後に確かめる。閲覧と操作の認可はサーバーが行う。

1. 問い合わせが無ければ、キャッシュを作らずに止める。
2. 問い合わせがエラーなら、401・403・404、一時的な失敗、案件の閲覧資格を確かめている間を含めて止める。取り直し中も、エラーが残っている間は元のエラーを保つ。
3. `blockWhileFetching` が真なら、取得中と通信再開の待機中も止める。どの条件にも当てはまらなければ更新関数に委ねる。取得済みのデータが無い場合など、更新関数が `undefined` を返せば書き込まない。

| 呼び出し元 | 対象と設定 |
| --- | --- |
| `replace-room-message.ts` の `replaceRoomMessage`・`replaceThreadParent`・`replaceThreadReply` | 部屋の投稿、スレッドの親、返信の計3か所。いずれも `false`。進行中の取得を取り消してから、取得が正常なら編集・削除・添付の削除を反映する |
| `replace-message-reactions.ts` の `replaceMessageReactions` | 部屋の親、スレッドの親、スレッドの返信の計3か所。いずれも `false`。部屋とスレッドは個別に確かめ、正常な側にだけ反映できる |
| `usePostMessage.ts` の `onSuccess` | 返信を投稿した後に部屋の親の返信件数を増やす1か所。 `false`。スレッドはサーバーから取り直す |
| `useCaseWrites.ts` の `stripUnreadCount` | 未読の1か所。 `false`。正常な未読の取り直し中も、その部屋の件数をすぐに取り除く |
| #420 の `useLoadOlderReplies`（計画） | `true`。以前の返信を足す間に取得が動いていれば、古い配列を基にした結果での上書きを避ける |

操作がサーバーで成功したときは、キャッシュへの反映を見送っても成功として扱う。編集や確認の入力を閉じ、送信済みの下書きを消す（【C-250により追記（#556 の先のPR）：投稿・返信の入力欄では、応答を待つ間に本文か宛先を変えていたら、入力欄を閉じず（空にせず）下書きも消さない。消す時も、その欄が最後に書いた値が今も端末にある時だけ。詳細は[drafts.md](drafts.md)】）。必要な取り直しは実行する。抑止は画面を守る処理なので例外やログを出さず、操作自体が失敗した場合は呼び出し元にエラーを渡す。

一時的な失敗（5xx・通信障害）が続く間は取得エラーの案内を保ち、定期取得を続ける。部屋では取得済みの行を `after` の取得で読み直さないため、抑止された編集・削除・リアクション・添付の削除・返信件数の変更は、開き直して最新を取得するまで表示に反映されないことがある。スレッドでは取得のたびに親を更新する。返信が0件のときは返信一覧を取り直し、すでに取得済みの返信の変更は開き直すまで反映されないことがある。取得が成功してエラーが解消した後は、次の操作を通常どおり反映する。

【Issue #505（505-a）】取得済みのデータを捨てる部屋・スレッドでは、次の正常な取得で最新の一覧を受け取る。`useRoomMessages`・`useThreadReplies` は取得の中止を API へ伝える。途中のページで失敗した取り足しは反映されず、回復した後にも失敗をまたいだ以前の返信は加えない。

【Issue #505（505-b）、C-240 の項目 5・7】閲覧中の部屋の拒否は、`useRoomReadDenial` が詳細とメッセージ一覧の Query から同期に受ける。該当する一覧の行をその通知で除き、画面は本文・添付・入力欄を含む内側の部品を外す。`forgetRoomMessages` は部屋の一覧、メンション候補、依頼と緊急削除の詳細、部屋の投稿に対応するスレッドと開いているスレッドの取得を中止して破棄する。入力欄の本人の下書きは端末の保存規則に従う。

今後のキャッシュへの手書きにも、この部品を使う。既存の例外の理由は次のとおり。

| 例外 | 理由 |
| --- | --- |
| `query-write-guard.ts` の `discardDataOfFailedQuery`（#505） | 部屋・スレッド・スレッド一覧の本体が一時的に失敗したときに、対象の Query が開始時と同じで、取得が中止されていないことを確かめる。取得中に `discardOnReadFailure` から確定できるのは `retry: false` の Query に限る。再試行を設定した Query では失敗を TanStack Query へ返す。`Query#cancel` の `revert: false` と `silent: true` で復元を伴わず取得を止め、`Query#setState` の一度の通知でデータ・更新日時の破棄と元の取得エラーを確定する。編集完了による取り消しが通知に重なっても旧本文は戻らず、直後の取り直しは最新から始まる。`useDisplayReadError` は公開の `QueryCache#subscribe` と `useSyncExternalStore` を使い、同じ Query の失敗を同期に受ける。別の部品が先に描画される間にも、捨てた内容を残さないため。データ消去の世代と回復待ちの案内は Query ごとに持つ。 |
| `useCaseWrites.ts` の `stripThreadRows` | 資格喪失が確定した部屋の行を、保持中のページから即座に除く。続きの取得だけが失敗したときは読み込み済みのページが表示されるため、そのページも対象にする。行の差し替えでエラー状態が解除されることがある。その後の取得の認可はサーバーが行う |
| `forget-room-content.ts` の `forgetListRows`（#505） | 取得を中止してから、拒否された相手・部屋・親の行だけを保持中のページから除く。`Query#setState` は `data` だけを差し替え、一覧自身のエラーと取得時刻を保つ。`useCachedListData` は変更を同期に受ける。次の一覧取得ではサーバーが閲覧資格を確かめる。 |
| `ReauthProvider.tsx`・`usePasswordChange.ts` | 再認証やパスワード変更で新しく成功したセッションを反映する。セッションを失って画面が外れた後の応答は既存の確認が拒否する |
| `useCaseWrites.ts` の案件概要と一覧 | 非参加の概要に置き換え、関連する中身や一覧の対象行を除く。資格喪失の経路では全画面の覆いに引き渡す |
| `user-switch-guard.ts`・`SetupFlow.tsx` | 新しく成功したログインのセッションや初期設定の完了状態を反映する |

### 入力欄

- **Enterは改行**。**Ctrl+Enter（MacはCmd+Enter）か「送信」ボタンで送る**。送信中は「送信」を押せず、Ctrl+Enterでも送らない（多重送信の防止）
- 部屋やスレッドの取得に一時的に失敗しても、`MessageEditForm` は本人が変更した入力と離脱の確認を保つ。本文と添付は隠し、同じ投稿を再取得して編集できることが分かるまで保存を止める。編集欄を開いただけの場合は閉じ、回復した本文を表示する。取得の拒否、利用者や部屋の切り替えでも編集欄を閉じる。
- `MessageList` は、初回のセッション確定で投稿の行を作り直さないため、開いたプロフィールカードを保てる。編集中の投稿 ID と入力先には利用者 ID を持ち、利用者が替わると編集状態を破棄する。投稿のキャッシュの破棄は利用者の切り替えの見張りが行う。
- 画面でも入力を確かめる（空白だけ・4,000文字超）が、サーバーの検証が正（422の`fields`に`body`があれば入力欄の下に出す）【Issue #270の2つ目（C-205）：添付を1件以上選んでいれば、本文が空（空白だけ）でも送れる。入力チェックは`schemas/message-form.ts`の`messageFormSchemaFor({ hasAttachments })`が、添付があれば空を通し（長さの上限だけ）、なければ従来どおり空を断る（文は「メッセージを入力してください」）。`MessageComposer`は選んだ添付の件数、`MessageEditForm`は`MessageItem`から渡される`hasAttachments`（見えている添付があるか）で選ぶ。本文も添付もない送信は、送らずに入力欄の下に出す。元の記述は残す】
- 成功したら入力欄を空にする【C-250により追記（#556 の先のPR）：送った時の本文と宛先のままの時だけ空にする。応答を待つ間に変えていたら、本文と宛先を残し、添付だけを片付け、`onPosted`を1回呼ぶ。離れる前の確認は、成功の後は空と比べる。元の記述は残す】。本文はテキストとして出し、`dangerouslySetInnerHTML`を使わない（改行は表示のスタイルで保つ）
- 【Issue #239：書きかけの本文は、入力のたびに端末の`localStorage`へ下書きとして保存し（キーは利用者と部屋ごと、最終編集から7日で期限切れ）、入力欄を作り直すと復元する。成功したら下書きを消して入力欄を空にする（復元値には戻さない）。失敗（422・500）では残す【C-250により追記（#556 の先のPR）：消すのは、その欄が最後に書いた値が今も端末にある時だけ（別のタブが後から保存した書きかけは残す）。応答を待つ間に変えていた時は消さない】。保存できない環境では、入力欄の下に「この環境では下書きを一時保存できません。」（`role="status"`）を出し、送信はそのまま使える。復元した値から変わっているあいだは、画面の移動・再読み込みの前に確認を出す。詳細は[drafts.md](drafts.md)。元の記述は残す】

## API契約

詳細な形はOpenAPI（`docs/api/openapi.json`）と[api-draft.md](../requirements/api-draft.md)のEP-1-01・EP-1-02・EP-2-06に従う。

| 操作 | 契約 |
| --- | --- |
| 一覧（EP-1-01の一部） | `GET /api/rooms/{roomId}/messages`。`after?`・`cursor?`・`limit`。`after`なしは200で`items`（新しい順）と`nextCursor`、`after`ありは`items`（ID昇順）と`hasMore`。401／404／422【Issue #134で、`items[]`に`editedAt`（文字列かnull）・`deleted`（真偽）を足し、`body`をnullableにした。削除済みは`body: null`・`editedAt: null`】 |
| 投稿（EP-1-02の一部） | `POST /api/rooms/{roomId}/messages`。本文は`body`だけ。201で`id`・`roomId`・`createdAt`。401／403（未参加の公開・お知らせ専用で権限なし）／403（Origin）／404／422／503（IDの作り直しが上限を超えた） |
| 詳細（EP-2-06） | 応答に`canPost`（参加者で、お知らせ専用なら部署のオーナーか全体管理者）を足した。既存の項目は変えていない【Issue #134で、`readOnly`（部署が無効で読み取り専用）も足した。元の記述は残す】 |
| 編集・削除（EP-1-03・EP-1-04。Issue #134） | `PATCH /api/messages/{messageId}`（本文は`body`だけ。200で`id`・`body`・`editedAt`）、`DELETE /api/messages/{messageId}`（204）。401／403（`FORBIDDEN`・`FORBIDDEN_ORIGIN`・`REAUTH_REQUIRED`）／404／409／422。詳細は[message-edit-markdown.md](message-edit-markdown.md)【Issue #270の1つ目：削除は、そのメッセージの添付にも同じbatchで印を付ける。204は変わらない】 |

## 主な入出力

| 処理 | 入力 | 出力 |
| --- | --- | --- |
| `createMessageService().list` | 操作者、ルームID、`{ after, limit }`または`{ cursor?, limit }` | `after`あり：`{ items, hasMore }`、なし：`{ items, nextCursor }`。見えなければ404 |
| `createMessageService().post` | 操作者、ルームID、本文 | `{ id, roomId, createdAt }`。見えない404／未参加・権限なし403／再試行超過503【Issue #140：入力に`attachmentIds`（任意）を足した。結び付けが合わなければ、404（他人の・別の部屋の・別の文脈の・存在しない添付）・409（使用済み）・422（合計の超過）】 |
| `createMessageRepository().insertIfOrdered` | ID・ルームID・投稿者ID・表示名・本文・`createdAt?` | 挿入した行数（1か0）。0は条件を満たさなかった |
| `ulidAfter(previous, now?)` | 前のID、時刻 | `previous`より大きいULID。桁あふれは`Error` |
| `canPostToChannel({ purpose, isMember, canPostAnnouncement })` | 目的・参加者か・お知らせの権限 | 真偽 |
| `mergeMessages(current, incoming)` | 既存の一覧、新着 | IDの重複を除いたID昇順の一覧 |

## D1の直列実行と性能（前提とリスク）

- 不変条件は、D1が1つのDBの書き込みを直列に実行することに依存する（上の「前提」。公式文書で確認済み・2026-11-10）
- 条件のために、挿入のたびに索引`(room_id, id)`の末尾を1回読む。性能は#160で実測する
- 2秒ポーリングは1人あたり毎分30回の読み取りになる。新着がなければ索引の探索1回で0行。**空の部屋でも2秒ごとに最新の取得（`after`なしの50件）を繰り返す**（キャッシュが空のままのため）。負荷は#160で実測し、問題なら対応する
- 索引は`EXPLAIN QUERY PLAN`で`(room_id, id)`が使われることを確かめ、結果をIssueに残す

## テストの場所

- 純粋関数：`shared/`の規則は`backend/src/lib/message-rules.test.ts`、`backend/src/lib/ulid.after.test.ts`・`ulid.boundary.test.ts`、`backend/src/lib/cursor.after-id.test.ts`・`cursor.boundary.test.ts`
- DB結合：`backend/src/db/message.repository.db.test.ts`（条件付きINSERT・IDの順序・同時投稿・別の部屋）、`backend/src/db/messages.schema.db.test.ts`（表の制約と索引）、`backend/src/db/company-general-backfill.db.test.ts`（「0011が最後」の決め打ちを「0010の直後」に変えた）
- Service・route：`backend/src/routes/messages.test.ts`・`messages.boundary.test.ts`・`messages.validation-shape.test.ts`・`channels.can-post.test.ts`、`backend/src/services/message.service.retry.test.ts`・`message.service.exhausted.test.ts`・`message.service.created-at.test.ts`・`message.postable-permission.test.ts`（ServiceとSQLの権限の一致）、`backend/src/openapi.test.ts`
- テスト部品：`backend/test/api-request.ts`・`message-fixtures.ts`、`frontend/src/test/message-handlers.ts`
- フロントエンド：`frontend/src/features/messages/merge-messages.test.ts`、`hooks/useRoomMessages.test.tsx`（fake timers）、`messages.components.test.tsx`、`messages.mutation.test.tsx`、`frontend/src/features/channels/channel-detail.messages.test.tsx`、`channels.components.test.tsx`、`frontend/src/channels-route.test.tsx`
- E2E：`e2e/messages.spec.ts`（[e2e.md](../testing/e2e.md)）。シードは`e2e/seeds/messages.sql`・`messages-cleanup.sql`
- 添付だけの投稿（Issue #270の2つ目。C-205）：純粋関数は`backend/src/db/message-body.test.ts`・`backend/src/lib/message-rules.test.ts`。DBは`backend/src/db/message.repository.attachment-only.db.test.ts`（出口・先頭の確かめ）・`message-modify.blank.db.test.ts`（編集の条件）・`attachment.repository.db.test.ts`（結び付けの原子性）・`attachment-delete.db.test.ts`（削除の条件⑤）・`search-index.attachments.db.test.ts`。結合は`backend/src/routes/messages.attachment-only.test.ts`・`messages.edit-blank.test.ts`・`attachments.delete.test.ts`・`messages.delete-attachments.test.ts`・`search.attachments.test.ts`。競合・割り込みは`backend/src/services/attachment-only.race.test.ts`・`attachment-only.interleave.test.ts`・`message.edit-blank.interleave.test.ts`（部品は`backend/test/attachment-only-fixtures.ts`・`attachment-delete-fixtures.ts`の`interleavingDb`）。契約は`backend/src/openapi.message-body.test.ts`。画面は`frontend/src/features/messages/messages.attachment-only.test.tsx`・`messages.attachment-delete.test.tsx`・`frontend/src/pages/ThreadsPage.test.tsx`・`SearchPage.attachments.test.tsx`。E2Eは`e2e/attachment-only-post.spec.ts`（シードは`e2e/seeds/attachment-only-post.sql`・`attachment-only-post-cleanup.sql`）
- 退職者の併記（Issue #238）：`backend/src/db/message.repository.author-active.db.test.ts`（`isActive`の値・SQLの数・実行計画）、`backend/src/routes/messages.retired-author.test.ts`、`frontend/src/features/messages/messages.retired-author.test.tsx`、`frontend/src/features/channels/channel-detail.retired-author.test.tsx`。既存の`backend/src/routes/messages.test.ts`・`messages.dm.test.ts`、`frontend/src/features/messages/messages.dm-props.test.tsx`、`frontend/src/test/message-handlers.ts`は、期待・応答に`isActive`を足した。E2Eは`e2e/messages-retired.spec.ts`（シードは`e2e/seeds/messages-retired.sql`・`messages-retired-cleanup.sql`）

- 投稿者のプロフィールカード（Issue #243。C-216）：`frontend/src/features/channels/channel-detail.profile-card.test.tsx`（カードの内容・取得失敗・自分とセッション未確定時のDMの非表示・退職者・改名後も行の名前を維持・同名の別人をIDで特定・HTMLの入れ子）、`frontend/src/features/messages/messages.profile-card-opt-in.test.tsx`（入口を渡さない場合の描画・`retiredAuthorIds`・操作の差し込み）。E2Eは`e2e/messages-profile-card.spec.ts`（クリック・Enter・Esc・フォーカスの戻り・投稿時点の名前の維持・自分へのDMの非表示・IDで本人のカードとDMへ進む流れ）。シードは`e2e/seeds/messages-profile-card.sql`・`messages-profile-card-cleanup.sql`

- キャッシュへの手での書き込み（Issue #431。C-222）のうち、共通部品は `frontend/src/lib/query-write-guard.test.ts` で確認する。部屋とスレッドの操作・ポーリング・案件の資格確認は `frontend/src/features/messages/messages.denied-late-write.test.tsx`、影響する行とセッションの確認は `frontend/src/features/messages/hooks/replace-room-message.test.ts`・`frontend/src/features/messages/hooks/replace-message-reactions.guard.test.ts`。未読の後片付けと表示は `frontend/src/features/cases/hooks/useCaseWrites.unread-denied.test.tsx`、初回の非参加の後片付けは `frontend/src/pages/CaseAccessLoss.initial-summary.test.tsx` で確認する。

## 未実施・未決定として記録するもの

| 項目 | 状態 |
| --- | --- |
| **既知の制限（#243。U3・C-216）**：カードを開いたときの読み上げ | カードの`popover`は、DOM上で新着を読み上げる一覧（`role="log"`・`aria-live="polite"`）の中に置かれる。そのため、開いてカードの中身が入ると、読み上げの道具では新着として読み上げられるおそれがある。**実際の読み上げは未検証**。利用者が2026-12-01に「今回は受け入れて、文書に書く」と決定した。直すには共通部品の変更が必要で、必要なら別のIssueで扱う |
| 投稿者の名前からのカード（S-06・S-17・スレッド） | #243の対象外。チャンネルのメッセージ一覧だけで実装した。DM・案件の部屋・スレッドの投稿者の名前は文字のまま（S-05内のスレッドを含む）。これらへ入口を追加する時期は未決定 |
| 親#133の残りの受け入れ条件（未読、下書き、退職者の併記） | 親に残す。このIssueでは作っていない。**未読は後からIssue #237で実装した**（[unread.md](unread.md)）。**DMの「退職者」の併記だけはIssue #136で実装した**（チャンネルは#133に残す。[dms.md](dms.md)）。**チャンネルの「退職者」の併記は、後からIssue #238で実装した**（上の「退職者の併記（Issue #238）」） |【Issue #239で下書きを実装した（[drafts.md](drafts.md)）。スレッド・案件の下書きは各Issueに残す】
| **既知の制限（#238）**：開いている間に投稿者が無効になったときの併記 | ポーリング（`after`）は表示済みの行を取り直さない。このため、メッセージ一覧を開いている間に投稿者が無効になると、表示済みの行には「（退職者）」が付かず、キャッシュが残る間は、ほかの画面へ移って戻っても同じ。再読み込み（開き直してキャッシュが作り直される）で反映される。追従は#117（リアルタイム化）で扱う |
| 無効にした部署のチャンネルの読み取り専用 | #154（154-a）で通常の投稿と添付の書き込みに部署の有効性を適用した。上の「無効な部署への投稿と添付」を参照する。 |
| 投稿のレート制限 | 入れていない。上限がX-8で決まっていないため、別Issueで扱う（[project-rules.md](../project-rules.md)。Skill「セキュリティ」の「公開するAPIすべてにレート制限」に従えない点） |
| U-14：全社連絡の投稿規則 | **仮定**（参加者なら誰でも投稿できる）。デモで利用者に確認する |
| `features/messages/describe-error.ts`と`features/channels/describe-error.ts`の重複 | 今回は共通化していない。別のIssueで共通化する |
| 空の部屋での2秒ごとの最新取得 | 上記のとおり。#160で実測する |
| `merge-messages.ts`のミューテーションのスコア | 他より低めである。理由：`mergeMessages`の比較関数は、IDが重複しない前提では`a.id < b.id`と`a.id <= b.id`などが同じ結果になる**同値変異**が生き残るため。振る舞い（重複の除去・昇順）は単体テストで確かめている。計測値はIssueとPRに記録する |
| 過去へのスクロール、自動スクロール、Markdown、添付、メンション、リアクション、スレッド、編集・削除 | 未実装（親#133以降）【Issue #138で、リアクション・スタンプを実装した（[reactions.md](reactions.md)）。一覧の項目に`reactions`を足し、他の人のリアクションは開き直すと反映する（即時の反映は#117）。元の記述は残す】【Issue #134で、Markdownと編集・削除を実装した（[message-edit-markdown.md](message-edit-markdown.md)）。**既知の制限**：ポーリングは`after`だけを取るため、開いたままの画面には他の人の編集・削除が届かない。部屋を開き直すと反映される。即時の反映は#117。元の記述は残す】【Issue #140で、添付を実装した（[attachments.md](attachments.md)）。一覧の項目に`attachments`を足し、投稿・返信の入力に`attachmentIds`を足した。元の記述は残す】 |
| D1の直列実行の公式文書の照合 | 確認済み（2026-11-10。上の「前提」）。ただし、Sessions API・読み取りレプリカを使わないことが前提 |
| **本番のD1へのmigration 0012の適用** | **未実施**。利用者の承認が別途必要。ローカルの使い捨てD1でのリハーサルは実施済み：①0011まで適用済みでデータのあるDBに0012を適用、②新規のDBに全migrationを適用 |

## スレッドの返信を足したときの変更（Issue #137）

元の記述は残し、#137で変わった点だけをここに書く。詳細は[threads.md](threads.md)。

- **EP-1-01に返信を含めない**：`message.repository.ts`の`listLatest`・`listAfter`に`parent_message_id IS NULL`を足した。項目に`parentMessageId`（部屋の一覧では常に`null`）と`replyCount`（その投稿への返信の件数。削除済みも数える）を足した。`replyCount`は相関サブクエリを1列として一覧のSELECTに入れるので、項目の数でクエリは増えない（`messages_parent_message_id_id_idx`のカバリング索引で数える）
- **`insertIfOrdered`**：`messages`の最後の列に`parent_message_id`が増えたため、`INSERT … SELECT`の末尾のNULLを3つから4つにした（`edited_at`・`deleted_at`・`deleted_by`・`parent_message_id`）。列を足したら、ここも合わせる
- **ID の不変条件**：返信も同じ部屋の並びに入る（返信の挿入は`reply-insert.sql.ts`が同じ条件で行う）。`maxId`は、返信も含めた部屋全体の最大のまま変えない（返信を除くと、IDの作り直しが終わらなくなる）
- 「スレッド」は、このIssueで実装した（上の「未実装」の表の記述は元のまま残す）

## 案件専用チャンネル（案件の部屋）を通したときの変更（Issue #148の148-A）

元の記述は残し、#148で変わった点だけをここに書く。案件のやり取りは、新しいAPIを作らず、案件専用チャンネル（`purpose = 'case'`。非公開）の部屋のIDで、この設計のAPIをそのまま呼ぶ（5-2 AC-4）。全体は[cases.md](cases.md)の「148-A の設計」、決定はC-184。

- **判定の順への差し込み**：上の「判定の順」の①②の後に、案件の部屋なら案件の権限を`authorize`する（`authorizeCase`）。読み（一覧・1件・返信の一覧・メンションの候補）は`perm.case.view`、書き込み（投稿・返信・編集・削除・リアクション・添付のアップロード）は`perm.case.post`（拒否は403）。非参加者は部屋が見えず404のまま（案件の存在を明かさない）
- **終了した案件は書き込めない**（5-1 AC-11）：権限の判定の後、部署の判定などの既存の続きの前に、案件が終了中なら409（`requireCaseOpen`。文言は操作ごとに投稿・返信／編集・削除／リアクション／添付の4種。拒否は`logger.audit`にreason `case_closed`で残し、本文は入れない）。一覧・1件・返信の一覧・既読・添付のダウンロードは、終了中も200
- **SQLの最後の砦**：`insertIfOrdered`の`postable`、`reply-insert.sql.ts`、`message-modify.sql.ts`の`modifiable`、`message-reactions.sql.ts`の`reactable`に、`db/case-room.sql.ts`の`caseRoomOpen`（案件の部屋なら進行中、案件でない部屋は常に真）を足した。確認の後に案件が終了すると0行になり、0行のときの再判定（最初と同じ順）が409にする
- `requirePostable`・`requireReplyable`は、操作の種類（投稿／アップロード）の引数を受け取る（409の文言を選ぶため）。部屋の情報は`findForViewer`の`caseId`・`caseStatus`から得る（問い合わせは増やしていない）
- テスト：`backend/src/db/case-room.db.test.ts`・`backend/src/services/message.case-room.test.ts`・`message.case-room.interleave.test.ts`・`backend/src/routes/messages.case-room.test.ts`

## 決定共有の1回の操作を1件にする（Issue #564）

部屋への投稿（`POST /api/rooms/:roomId/messages`）の入力だけに、任意の `decisionShareKey`（決定共有の1回の操作の番号。UUID）を足した。番号の無い投稿・返信・編集の流れと応答は変えていない。番号付きの要求は案件の部屋だけで受け付け、`insertIfOrdered` の同じ batch に受付の挿入とそのガードを足す（ガードは直前の文の `changes()` を見るため、投稿のガードの直後と受付の挿入の直後に置き、索引の文は末尾のまま）。挿入が0件のときの再試行と上限（`MAX_ID_RETRIES`）は従来どおりで、番号付きは再試行の前に先行の保存を確かめる。判定の順・照合・失敗のときのふるまいは [cases.md の「#564 の設計」](cases.md) に書く。

## お知らせ専用チャンネルの直接削除と依頼（Issue #480・#481）

全体管理者による他人の投稿・返信の削除を EP-1-04 に追加した。本人の削除と添付・検索索引を更新する処理を共有し、直接削除では理由の記録・通知・監査も同じ D1 バッチに含める。[直接削除の設計](announcement-moderation.md)

#481 では本人の編集・削除、直接削除のバッチで未処理の依頼を対応済みにする。部屋と返信のメッセージ応答およびキャッシュには依頼の情報を加えない。印は EP-1-24、詳細は EP-1-17 から別に取得する。

## 検索の索引を足したときの変更（Issue #155の155-A）

元の記述は残し、#155で変わった点だけをここに書く。全体は[search.md](search.md)、手で書いた migration は[ADR-0031](../adr/0031-search-fts-handwritten-migration.md)、決定は C-200。

- **本文を書く文には、同じ`db.batch`の末尾に、検索の索引の文の組を足す**（`backend/src/db/search-index.sql.ts`の`syncMessageIndexStatements`。削除は`removeStaleMessageIndexStatements`）。対象は、`insertIfOrdered`（投稿）・`reply-insert.sql.ts`の`insertReplyIfOrdered`（返信）・`message-modify.sql.ts`の`updateBodyIfModifiable`（編集。互換の経路も batch に変えた）・`deleteIfModifiable`（削除）
- **ガードとの間に挟まない**：投稿・返信のガード（`guardInsertedMessage`・`guardChanges`）は直前の文の`changes()`を見るため、索引の組はガードの後ろ、batch の最後に置く
- **戻り値の契約は変えない**：Repository が返す件数は、主の文（INSERT・UPDATE）の`meta.changes`のまま。索引の文の`meta.changes`は、FTS5 の内部の書き込みも数えるため、件数の判定に使わない
- 組は「いまの行の状態」と「渡した本文」だけで結果が決まるため、条件つきの UPDATE が0件（拒否）でも、いまの本文の写しは消えない
- **メッセージの本文を書く処理を新しく足すときは、必ず同じ batch の末尾に組を足す**（漏れると検索に出ない・古い本文で引ける）。`backend/src/db/search-index.db.test.ts`の書き込みの一覧のテストにも足す
- `backend/db/seeds/cleanup.sql`は、メッセージを消した後に、元のメッセージがなくなった索引の行を消す
- 【155-B（2026-11-21）】投稿・返信の batch の末尾（メッセージの組の後ろ）に、添付のファイル名の組`syncAttachmentIndexStatements`を、`deleteIfModifiable`の末尾に`removeStaleAttachmentIndexStatements`を足した。本文の編集には足していない（添付は変わらず、メッセージの組は添付の写しに触れない）。経路の一覧は[search.md](search.md)の「添付の書き込みの経路」

## 添付だけの投稿と本文の目印（Issue #270の2つ目。C-205）

元の記述は残し、#270の2つ目で足した点だけをここに書く。1-1 AC-5（C-137(3)）の「添付があれば、本文が空でも投稿できる」を満たす。

### 保存の方式と、目印を扱う場所

- 本文のない投稿は、`messages.body`に**見えない目印（半角の空白1文字）**を保存する。migration は足さない（利用者の決定。`messages`の CHECK（1文字以上）は変えない）。空白・改行だけの入力は、画面とサーバーで「空」と同じに扱う（#201 U-2）ので、利用者の本文と意味が重ならない。区別せず、送った空白は保存しない
- 目印を知っているのは`backend/src/db/message-body.ts`**だけ**。ほかの場所に目印の値を書かない。API・画面は、本文なしを**空文字**で受け渡し、目印を返さない。目印は保存の表し方なので`shared/`には置かない。「空か」の判定規則（`isBlankMessageBody`）だけが画面とサーバーで同じ意味なので`shared/message-rules.ts`にある
- 変換の呼び出し元：保存の前は`message.service.ts`の`post`・`postReply`・`edit`が`toStoredBody`を通す。APIへ出す前は`message.repository.ts`の`toItem`・`message.service.ts`の`edit`の応答・`search.repository.ts`の抜粋が`fromStoredBody`を通す。SQLで本文が空かを比べるときは`storedBodyIsEmpty`だけを使う（`attachment-delete.sql.ts`の`leavesMessageNonEmpty`、`search-index.sql.ts`の`hasBody`）。`message-modify.sql.ts`の`updateBodyIfModifiable`は、渡された本文が目印かを`isStoredEmptyBody`で見る
- 投稿と返信の守り：`insertIfOrdered`・`insertReplyIfOrdered`の先頭で`assertBodyOrAttachments`が、本文が目印で`attachmentIds`が空なら Error を投げる（呼び出し側の誤りを、DBへ送る前に止める。成功に見せない）

### 投稿・返信

- 本文が空（空白だけ）でよいのは、`attachmentIds`が1件以上のときだけ。Controller（`routes/messages.ts`の`postSchema`）が、本文が空で添付もなければ422（`fields: body`。文は、共通の`validate`が返す「入力内容を確かめてください」）にする。画面の入力欄の案内「メッセージを入力してください」（`MESSAGE_BODY_REQUIRED_MESSAGE`）と、編集の Service の422（見える添付が0件のとき）の文は、別のもの。空の本文に指名（`mentions`）があれば、範囲の検査で422（`fields: mentions`）
- 新しい不変条件の文は、投稿・返信の batch に足していない（既定の方針7）。守りは、結び付けの件数の確かめ（[attachments.md](attachments.md)。指定した添付が1件でも結び付かなければ batch 全体が取り消され、メッセージも残らない。削除済みの添付は結び付き済みなので、必ず合わない）と、上の先頭の確かめ。batch が成功したときは、必ず1件以上の添付が結び付いている
- 判定の順（見えるか → 参加者か → 権限 → 部屋の状態）は変えない

### 目印の出口（本文を外へ出す場所と、それぞれの扱い）

| # | 場所 | 扱い | 処理 |
| --- | --- | --- | --- |
| 1 | APIの項目（一覧・1件・スレッドの親と返信・スレッド一覧） | 空文字 | `message.repository.ts`の`toItem`が`fromStoredBody`（スレッド一覧・返信も`toItem`を通る） |
| 2 | 編集の応答（`id`・`body`・`editedAt`） | 空文字（空白だけで送っても空文字） | `message.service.ts`の`edit`が`fromStoredBody(toStoredBody(body))`を返す |
| 3 | 投稿・返信の応答 | 本文を返さないので変更なし | — |
| 4 | 検索の索引（message の写し） | 作らない。目印の古い写しは消す | `search-index.sql.ts`の`syncMessageIndexStatements`のINSERTと`staleDocuments`に`hasBody`（本文が目印でない）。`indexedMessage`には足さない（添付の名前の写しの条件でも使い、本文のない投稿の添付が名前で検索に出なくなるため） |
| 5 | 索引の作り直し（`reindexMessages`） | 4の組が写しを作らない | 変更なし（組の中で決まる） |
| 6 | 検索の結果の抜粋 | 空文字 | `search.repository.ts`が`fromStoredBody`を通してから`buildExcerpt` |
| 7 | 検索の結果の画面 | 抜粋が空文字なら、リンクの名前を「（添付ファイルのみ）」にする（名前のないリンクを作らない） | `MessageSearchResults.tsx`（定数は`features/messages/attachment-only-label.ts`の`ATTACHMENT_ONLY_LABEL`。`index.ts`で公開） |
| 8 | スレッド一覧の画面 | 親の本文が空文字なら「（添付ファイルのみ）」（削除済みの`null`は従来の文） | `ThreadList.tsx`。[threads.md](threads.md) |
| 9 | メッセージの行 | 本文の段を出さない（添付の一覧は出す） | `MessageItem.tsx`の`MessageContent`（本文が空文字なら何も出さない） |
| 10 | 編集欄の初期値 | 空文字で開く | 1で決まる |
| 11 | メンションの取り出し・通知 | 本文を解析しない（範囲は利用者が送る値）。本文が空なら指名の範囲は必ず不正で、指名なしでしか保存できない。通知の文面に本文は入らない | 変更なし（テストで確かめる） |
| 12 | 監査（`message.delete`・`attachment.delete`） | `detail`は`roomId`などだけで、本文は出ない | 変更なし |
| 13 | 未読の件数・スレッドの未読・DMの一覧・案件の最終更新 | 本文を読まない | 変更なし |
| 14 | エクスポート・引用・コピー | 機能がない | — |
| 15 | ログ | 本文を出さない | 変更なし |

本文を読む処理を新しく足すときは、`fromStoredBody`を通す。SQLで本文が空かを比べるときは`storedBodyIsEmpty`を使う（[project-rules.md](../project-rules.md)）。漏れたときの害は「空白に見える」・「中身のない検索用の行ができる」程度。

### 添付の削除・編集との関係

- 本文のない投稿の**最後の見える添付**は、削除できない（409）。判定⑤の流れと SQL は[attachments.md](attachments.md)の「添付の削除」
- 添付のある投稿は、編集で本文を空にできる。判定の流れは[message-edit-markdown.md](message-edit-markdown.md)の「本文を空にする編集」。本文のない投稿に本文を足す編集もできる
- この2つの条件は、どちらも「本文も見える添付もない投稿を作らない」ためで、同時の操作でも、SQL の条件で後に書くほうが0行になり、読み直しで409／422になる
- メッセージの削除は、本文の有無を見ない。本文のない投稿も、投稿ごと削除でき、添付にも印が付く（C-204のまま）
- 画面の本文のない行は、本文の段がない。添付の一覧が残り、本文のない投稿で見える添付が1件のとき、その添付の「削除」は、確認・再認証へ進まず、案内と「閉じる」だけを出す（`MessageItem.tsx`が`lastOfBodyless`を渡す。画面の判定は補助で、正はサーバーの409）

### 既知の限界

- **下書きに添付は入らない**（C-176）。本文が空で添付だけを選んだ書きかけは、画面を離れると、確認なしで失われる（離脱の確認は本文が空白だけなら出ない。いまの決まりのまま）
- DBを直接書き換えた・Time Travelで一部だけ戻したなどで、「本文も見える添付もない投稿」ができた場合の専用の表示は作らない（作る経路がない）。画面は本文の段も添付もない行（投稿者・日時・リアクション・操作は出る）で、本人は投稿ごと削除でき、本文を足す編集もできる（空のままの保存は422）
- 画面の「最後の添付」の案内は、ほかのタブで添付が消えた後は古い。サーバーの409が正で、その文をダイアログに出す
- 競合の守りは、D1が書き込みを直列に実行することに依存する（上の「前提」）

## 整理スペースへの登録（Issue #436・#450）

C-227 で `MessageItem` と `MessageAttachments` から投稿・返信・添付の登録入口を廃止した。`MessageList` はスレッドの位置指定を扱わない。引き続きスレッドの「以前の返信を表示」が使える。[整理スペースの設計書](personal-space.md)・[スレッドの設計書](threads.md)

## 削除されたチャンネルの一覧の応答（Issue #498-b）

一覧（`GET /api/rooms/:roomId/messages`）だけは、部屋が見えないときに `channelDeletedForViewerSql` を読み、削除を伝えてよい相手には 404 `CHANNEL_DELETED` を返す。S-05 が定期的に取るこの応答が、画面を切り替える合図になる。返信・リアクション・指名の候補などの 404 は変えない。画面側の判定は `describe-error.ts` の `isChannelDeletedError`。[削除済みの見せ方](channels.md)

## 関係するIssue・ADR

- Issue #155の155-A：メッセージの検索。本文を書く batch の末尾に索引の組を足した。詳細は[search.md](search.md)。ADR-0031、決定記録C-200
- Issue #201：本Issue。親Issue #133。#200（チャンネル。`channel.repository`・EP-2-06・S-05が重なる）が先行。DM・スレッド・案件（#133の後続）が「最後のID以降」の部品を使う
- Issue #136：DMの部屋の一覧・投稿を、この設計の上に足した（`insertIfOrdered`のDMの条件、判定の順のDMの枝、`RoomMessages`の任意のprops）。詳細は[dms.md](dms.md)。決定記録C-168
- Issue #238：チャンネルの退職者の併記（`author.isActive`）。関連：#242（DMの`retiredAuthorIds`の整理）、#243（有効な投稿者の名前へのプロフィールカード。チャンネルのメッセージ一覧だけで実装済み）、#117（開いている間の追従）
- Issue #243：チャンネルのメッセージ一覧の有効な投稿者名からS-27を開き、自分以外にはDMの操作を出す。表示名のスナップショットと退職者の制限は保つ。決定記録C-216
- [channels.md](channels.md)（#200）、[department-management.md](department-management.md)（#196。`rooms`・`channels`・`channel_members`の約束）
- ADR-0004：ポーリングから始める／ADR-0006：ID・カーソル／ADR-0012：サーバー側で毎回認可する／ADR-0015：共通部品を使う／ADR-0020：ミューテーション・E2Eの実行範囲
- 要件：1-1 AC-1〜6、1-9 AC-1、2-3 AC-4、S-05。EP-1-01・EP-1-02・EP-2-06。【Issue #134：1-3・1-5。[message-edit-markdown.md](message-edit-markdown.md)、ADR-0026、C-171】
- Issue #137：スレッドの返信を足した（`parent_message_id`、EP-1-01から返信を除く、`replyCount`）。詳細は[threads.md](threads.md)。決定記録C-172。要件：1-4 AC-1〜AC-4、EP-1-07・EP-1-08
- Issue #138：リアクション・スタンプを足した（表`message_reactions`、EP-1-12・EP-1-13、EP-1-01・返信・スレッドの親・スレッド一覧の項目に`reactions`を追加。削除済みは`[]`）。`MessageRepository.listLatest`・`listAfter`の`viewerId`は必須。詳細は[reactions.md](reactions.md)。決定記録C-174。要件：1-7 AC-1〜AC-5、1-4 AC-6
- Issue #140：メッセージの添付を足した（表`message_attachments`、EP-1-09・EP-1-10、EP-1-01・返信・スレッドの親・スレッド一覧の項目に`attachments`を追加。削除済みは`[]`。投稿・返信の入力に`attachmentIds`。`insertIfOrdered`と`insertReplyIfOrdered`の`db.batch`に結び付けの文を追加。`requirePostable`・`requireReplyable`をアップロードの入口にも公開）。`message.service.ts`の`requireVisible`と`attachment-visibility.sql.ts`は同じ規則で、変えるときは両方を直す。詳細は[attachments.md](attachments.md)。決定記録C-176。要件：1-6 AC-1〜AC-3・AC-5〜AC-7・AC-9、1-4 AC-5
- Issue #270の1つ目：添付の削除。メッセージの削除（`deleteIfModifiable`）が、同じ`db.batch`で、そのメッセージの添付にも削除の印を付け（監査は`message.delete`の1件に含める）、成功の後に`remove`が依存`purgeAttachmentsOf`で実体（R2）の削除を1回試す。一覧の`attachments`は、削除済みの添付を含めない（`loadMessageAttachments`）。自分の添付を1件ずつ消す`DELETE /api/attachments/:attachmentId`（EP-1-11）と画面の操作は、[attachments.md](attachments.md)の「添付の削除」。決定記録C-204。要件：1-6 AC-4
- Issue #270の2つ目：添付だけの投稿（本文のない投稿の保存・表示・編集・検索・最後の添付の削除の断り）。目印を`backend/src/db/message-body.ts`の1か所に閉じ込めた。決定記録C-205。要件：1-1 AC-5、1-3 AC-1・AC-4、1-6 AC-4、C-137(3)
- Issue #148の148-A：案件専用チャンネルの部屋を、この設計のAPIにそのまま通した（案件の権限・終了中の409・SQLの`caseRoomOpen`）。詳細は[cases.md](cases.md)の「148-A の設計」。決定記録C-184。要件：5-2 AC-1・AC-4、5-1 AC-11
