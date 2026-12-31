# 全社連絡と、公開チャンネルの一覧・閲覧・参加（Issue #200）

## 目的

社員が、チャンネルを探して（S-09）、公開チャンネルに自分で参加できるようにする。あわせて、申請なしの初期データとして「全社連絡」を用意し、全員を参加させる。サイドバーには、参加中のチャンネルを出す。コードは書き写さず、ファイル名・関数名で指す。

## 範囲

| 区分 | 内容 |
| --- | --- |
| このIssueで作ったもの | EP-2-04（一覧）・EP-2-05（参加）・EP-2-06（詳細）／全社連絡の用意（部分一意インデックスのmigration 0010と、初期データのmigration 0011）／アカウント発行・初回セットアップでの全社連絡と部署の専用チャンネルへの参加／S-09（チャンネルを探す）・詳細画面の入口・サイドバーの「参加中のチャンネル」／監査操作`channel.join`・`channel.company_general_backfill` |
| 親#132に残すもの（未実施。**チャンネルの名前・説明の変更とアーカイブ・復元は、後から#143の143-aで実装した**。下の「チャンネルの管理」） | 検索（2-3 AC-3）、申請で作るチャンネル（**#131で実装した**。[channel-requests.md](channel-requests.md)）、非公開チャンネルの招待（2-4 AC-1〜4。**#135で実装した**。下の「チャンネルへの招待」）、拠点ラベル（C-119）、未読（#124）、チャンネルのアーカイブ、退出。なお、お知らせ専用チャンネルの投稿制限（2-3 AC-4）とメッセージは**#201で実装した**（[messages.md](messages.md)） |
| 作らないもの | 退出のAPI（全社連絡にも作らない。Q-2）、新しい権限ID（認証済みの有効な社員であれば足りる。Q-7）、レート制限（上限がX-8で未決定のため入れない。別Issueで扱う。Q-8） |

## ファイルと役割

### バックエンド

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts`、`backend/db/migrations/0010_add_company_general_unique.sql` | `channels`に、全社連絡を会社で1つに限る部分一意インデックス`channels_company_general_unique`（`purpose`が`company_general`の行だけ）を足す。生成したmigration（DDLだけ） |
| `backend/db/migrations/0011_seed_company_general_channel.sql` | 全社連絡の初期データを補う手作成のmigration。[ADR-0022](../adr/0022-company-general-channel-seed-migration-exception.md)の例外 |
| `backend/db/migrations/meta/` | 0010・0011のsnapshotと`_journal.json`。0011のsnapshotは0010のものを複製して作った（手作成のため。0006・0009と同じ扱い） |
| `backend/src/lib/channel-rules.ts` | 全社連絡の固定値（`COMPANY_GENERAL_CHANNEL_NAME`・`COMPANY_GENERAL_ROOM_ID`。0011の値と一致させ、テストで突き合わせる）、詳細が返す参加者の先頭の件数`MEMBERS_PREVIEW_LIMIT`、純粋関数`canViewChannel`・`canJoinChannel` |
| `backend/src/db/channel.repository.ts` | `createChannelRepository`が一覧（`list`）・詳細の行（`findForViewer`）・参加者の数と先頭（`countMembers`・`listMembers`）・部署の存在確認（`departmentExists`）・参加（`join`）を扱う。`withChannels`が構成する |
| `backend/src/services/channel.service.ts` | `createChannelService`が見てよいか・参加してよいかの判定と`AppError`（404）への変換を行う。`withChannelService`が構成する |
| `backend/src/routes/channels.ts` | `channelRoutes`（`GET /`・`GET /:channelId`・`POST /:channelId/join`）。入力は`validate`で確かめ（不正は422）、受付と返却だけを行う。`backend/src/index.ts`が`/api/channels`へ登録する |
| `backend/src/lib/audit-actions.ts` | `channel.join`・`channel.company_general_backfill`を足した |
| `backend/src/db/account.repository.ts`、`backend/src/services/account.service.ts` | アカウント発行の`db.batch`に、全社連絡の存在確認と、全社連絡・所属部署の専用チャンネル2つへの参加を足した（[accounts.md](accounts.md)） |
| `backend/src/db/setup.repository.ts` | 初回セットアップの`db.batch`に、全社連絡の存在確認と、最初の管理者の参加を足した（[roles-and-setup.md](roles-and-setup.md)） |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 3操作のAPI仕様と実routeとの契約確認 |
| `stryker.config.json` | ミューテーションの対象に、`channel-rules.ts`・`channel.repository.ts`・`channel.service.ts`・`routes/channels.ts`などを足した（認可の重要処理。ADR-0020の範囲） |

### フロントエンド

依存の向きは、pages → features → 共通。`features/channels/`は`index.ts`だけを公開する。

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/channels/api/channel-api.ts` | `fetchChannels`・`fetchChannel`・`joinChannel`。共通の`apiClient`だけを使い、応答はzodで検証する。詳細は、参加済み（`joined: true`）なのに参加者の情報（`memberCount`・`members`）がない応答を、サーバーの不具合として検証エラーにする |
| `frontend/src/features/channels/api/query-keys.ts` | `channelKeys`（`all`・`list`・`detail`）。参加したときは`all`を取り直す |
| `frontend/src/features/channels/hooks/` | `useChannels`（絞り込みごとに別のキャッシュ。カーソルで続きを取る無限スクロール型）・`useJoinedChannels`（`useChannels`に`joined: true`を渡すだけ）・`useChannelDetail`・`useJoinChannel`（成功したら`channelKeys.all`を無効にし、一覧・サイドバー・詳細を取り直す。取り直しが終わるまで送信中のまま） |
| `frontend/src/features/channels/components/` | `ChannelList`（読み込み中・エラー・なし・ありの4つの状態）・`ChannelSummary`（1行。参加ボタンは参加済みなら出さず、送信中は押せない）・`DepartmentFilter`・`JoinedChannelsSection`（サイドバー用）・`ChannelDetailView`（詳細。#201でS-05になり、`features/messages`の`RoomMessages`を使う。下の「S-05への統合」） |
| `frontend/src/features/channels/describe-error.ts` | 通信の失敗を利用者向けの文にする。`ApiError`のメッセージはそのまま使い、それ以外は一般的な文にする |
| `frontend/src/pages/ChannelsPage.tsx`（S-09）・`ChannelDetailPage.tsx` | 画面の構成だけ。API通信は書かない。**Issue #131で、S-09に「チャンネルを申請」リンク（`/channel-requests`。S-10への入口）を足した** |
| `frontend/src/App.tsx` | レイアウトルートの子に`/channels`・`/channels/:channelId`を足した |
| `frontend/src/features/app-shell/navigation.ts`、`SidebarNav.tsx` | `primaryNavItems`に「チャンネルを探す」を足し、`SidebarNav`の「ここに差し込む」の位置に`JoinedChannelsSection`を1行で差し込んだ（[app-shell.md](app-shell.md)） |

## 全社連絡の用意

- **0010**：`channels_company_general_unique`を足す。既存のDBに全社連絡が2件あると失敗するが、作る経路がなかったため0件のはず（ローカルのリハーサルで確認済み）
- **0011**：次の順に文だけで流れ、何度流しても同じ結果になる（べき等）。全社連絡は固定のIDではなく`purpose`で取る
  1. 全社連絡がなく、名前「全社連絡」の比較キーが既存のチャンネル（アーカイブ済みを含む）と衝突するとき：作らず、`audit_logs`に`channel.company_general_backfill`・`failure`（`detail`は`channel_name_conflict`）を1件だけ記録する。記録済みなら追加しない。migration自体は失敗させない
  2. 全社連絡がなく、衝突もないとき：`rooms`・`channels`に1行ずつ入れる（公開・会社直属・説明は空）
  3. 有効な社員（`is_active = 1`）のうち未参加の人を、全員参加させる（列の組み立ては0009と同じ。参加日時は既定値）
- 新規のDBでは、セットアップより前に0011が流れるため、参加者0名の全社連絡ができる。最初の管理者は、セットアップのときに参加する
- チャンネル→参加者の順に流すため、`PRAGMA defer_foreign_keys`は使わない
- **衝突で作れなかったときの復旧**：衝突したチャンネルを改名して衝突を解消し、0011と同じ補完をもう一度行う。それまでは全社連絡がないため、アカウント発行とセットアップは失敗する（アカウント発行は503）
- 固定のルームIDは、実装のときにリポジトリ全体を検索し、ほかで使われていないことを確かめた（使っているのは`0011`と`channel-rules.ts`だけ）
- 通常のDBテストは空のDBにmigrationを流すため、補完は別に検証する（`backend/src/db/company-general-backfill.db.test.ts`）

## 処理の流れ

### 判定の順（Service。この順を変えない）

`createChannelService`の`join`は、次の順で判定する。

1. **見えるか**（`canViewChannel`）：アーカイブされておらず、公開か、参加中の非公開。見えなければ404（非公開・アーカイブ済み・存在しないものを区別しない。存在を開示しない）【#147（147-C-1）：「参加中」は有効な参加者（`activeChannelMember`。参加の行があり、本人が有効）。見える・見えない規則は`roomViewableBy`（`room-visibility.sql.ts`）にまとめ、メンバーの数・一覧もこれで判定する。参加の行は記録で、資格の判定は[cases.md](cases.md)の「147-C-1 が広げた経路」に従う。無効な利用者は、参加の行が残っていても非公開チャンネルは見えない（404）】
2. 部署が無効なら `409 CONFLICT` を返す（`assertJoinDepartmentActive`、C-243）。
3. 参加済みなら既存の参加日時で 200 を返す。成功の監査は初回の参加で記録する。
4. `canJoinChannel` で未アーカイブの公開チャンネルかを確かめ、参加できなければ 404 を返す。
5. Repository の `join` で参加を確定する。

`get`は①の後、**参加者にだけ**参加者の数（`memberCount`）と先頭`MEMBERS_PREVIEW_LIMIT`件（`members`）を付ける。未参加の公開チャンネルの詳細には、この2項目を含めない。参加者の数と一覧には、無効にした社員を含めない。メッセージは返さない（一覧は`GET /api/rooms/:roomId/messages`。[messages.md](messages.md)）。`isCaseChannel`は今はつねに`false`。**#201で`canPost`（真偽）を足した**：未参加は偽、参加者で、お知らせ専用なら自部署のオーナーか全体管理者のときだけ真、それ以外の参加者は真。判定は`shared/message-rules.ts`の`canPostToChannel`で、権限の確認は`can`（拒否を監査に記録しない）。全社連絡は部署の範囲を渡さず、参加者なら真。

`get` は、閲覧可能なチャンネルで、部署が無効なら `readOnly: true` と `canPost: false` を返す（C-243）。アーカイブ中も `canPost: false` になる（C-242）。

### 一覧（`GET /api/channels`）

- 見せる範囲：アーカイブされていない、会社直属と全部署の公開チャンネル、および自分が参加している非公開チャンネル。参加していない非公開は出さない。**案件専用チャンネル（`purpose = 'case'`）は、参加者にも一覧に出さない**（Issue #146の146-B。5-1 AC-6。案件の画面から開く。条件は`channel.repository.ts`の`list`の`WHERE`に入れてある。[case-requests.md](case-requests.md)）
- 各項目に、`departmentId`（会社直属は`null`）、`departmentName`（会社直属は`null`）、`joined`を含める。参加の有無は`channel_members`のLEFT JOINで求めるため、件数が増えてもSQLの数は増えない【#147（147-C-1）：`joined`の結合は`activeMembershipJoin`で、参加の行があり本人が有効なときだけ真。`findForViewer`の`joinedAt`と`findForManage`の`isMember`も同じ条件】
- 絞り込み：`departmentId`（存在しない部署は404）、`joined`（`true`／`false`）。並びは名前の比較キー・ルームIDの昇順で、`cursor.ts`のカーソル方式（`PAGE_LIMIT`。既定20、最大100）。壊れたカーソルは422

### 参加（`POST /api/channels/:channelId/join`）

`join`は、参加の行の挿入と監査ログ（`channel.join`）を**同じ`db.batch`**で確定する。

- 監査ログの文を参加の挿入より前に置く。`channel.repository.ts` の `joinable` で、公開・未アーカイブ、有効な本人、部署なしまたは有効な部署（`departmentWritable`）を確認する。参加の行がまだないときだけ書くため、成功の監査は初回の1件になる。
- 同じ `db.batch` の末尾で、`joinable` を満たす参加行から参加日時を取る。同時に別の処理で参加が確定していた場合も、同じ時点で資格を満たせばその参加日時を返す。
- `join` が `null` なら、Service は本人が無効なら 401、非公開化・アーカイブなどで見えないなら 404、見える公開チャンネルの部署が無効なら 409 を返す。部署の状態は本人と閲覧資格を再確認してから伝える。
- 送信元の確認（`originCheck`）と認証は、`/api/*`に一括でかかる。許可されていないOriginのPOSTは403、未認証は401。無効にされた社員は、セッションの層で401になる
- 全体管理者が他部署の専用チャンネルに手動で参加することも、このAPIで満たす（C-163 S-8）。全体管理者は、自分が**オーナーになった部署**の専用チャンネル2つには、部署の作成・オーナー交代のときに自動で参加する（C-164。Issue #206。[department-management.md](department-management.md)）。それ以外の部署の専用チャンネルへは自動参加しない

### アカウント発行・セットアップでの参加

- **アカウント発行**（`createAccount`）：利用者の挿入の直後に、全社連絡の存在確認の文（`purpose = company_general`かつ`deleted_at IS NULL`でなければ、NOT NULL違反でbatch全体を失敗させる。書き方は[project-rules.md](../project-rules.md)の`assertStatement`と同じ）を置く。続けて、全社連絡と、所属部署の専用チャンネル2つ（`department`・`announcement`。アーカイブされていないもの）への参加を、`INSERT ... SELECT`で1文で入れる。存在確認と参加の文は、同じ条件で全社連絡を取る
- 部署に専用チャンネルがない場合（0009で名前が衝突して補われなかった部署など）は、全社連絡だけに参加して発行を成功させる
- **全社連絡がないときの応答**：Repositoryが`CompanyGeneralChannelMissingError`を投げ、Serviceが`503 SERVICE_UNAVAILABLE`（メッセージは「初期チャンネルが準備されていないため、アカウントを発行できません。システム管理者へ連絡してください。」）にする。Serviceは`logger.error`に記録する（個人情報は出さない）。利用者・参加・監査の行は残らない。全社連絡がアーカイブ済みのときも同じ
- ID・メールの重複（409）でも、参加の行は残らない（batch全体の取消し）
- **初回セットアップ**（`createInitialAdmin`）：同じ存在確認の文を置き、最初の管理者を全社連絡に参加させる。全社連絡を作る処理は書かない。全社連絡がなければセットアップは失敗し、何も残らない（アカウント発行と違い、専用の503には変えておらず、想定外のエラー（500）になる。利用者に向けた案内を出す改善は未実施）

### S-05への統合（Issue #201）

- `ChannelDetailView`は、見出し・説明の下に`RoomMessages`（`roomId`・`canPost`・`joined`を渡す）を置き、参加者の一覧を下に出す。メッセージの一覧・投稿・ポーリングの設計は[messages.md](messages.md)
- **Issue #243で足したこと（C-216）**：`ChannelDetailView`だけが、`RoomMessages`に`renderAuthorProfileActions`を渡す。チャンネルのメッセージ一覧で有効な投稿者の名前からS-27を開き、カードに`features/dms`の`StartDmButton`を差し込む。既存の`selfId`で自分かを判定し、自分のカードには「DMを送る」を出さず、セッションの利用者が未確定の間も出さない。退職者は名前の文字表示と操作の制限を保ち、スレッドの投稿者名は変えない。行の表示名とIDの扱い、HTMLの構造、読み上げの既知の制限は[messages.md](messages.md)の「投稿者の名前からのプロフィールカード（Issue #243）」を参照
- **Issue #136で足したこと**：参加者の一覧の各行（自分以外）に、`features/dms`の`StartDmButton`（「DMを送る」）を置いた。`channels`から`dms`を、`dms/index.ts`の公開部分だけを通して直接参照する（`dms`は`channels`を参照しないので循環しない）。自分の行かは`useSession`の利用者IDで判定し、セッションが届くまでは出さない（表示の制御。認可はサーバー）。押すと、新規・既存とも同じDM（S-06）に移る。詳細は [dms.md](dms.md)
- 参加中で`canPost`が真：入力欄を出す／参加中でお知らせ専用の権限なし：入力欄の代わりに案内を出す／未参加の公開：入力欄を出さず、既存の「参加する」の案内を出す（本文は読める）
- C-243 により、`ChannelDetailView` は `readOnly` のときに「部署が無効のため、このチャンネルは読み取り専用です」を表示する。参加者には投稿欄の位置、未参加者には「参加する」の位置に表示する。アーカイブ中の案内を優先する。
- 開いたまま投稿・投稿用の添付・自分での参加で `409 CONFLICT` を受けたら、S-05 はチャンネル詳細を取得し直す。最新の詳細が `readOnly` なら、本文を読める状態で案内に切り替える。添付ではエラーの `cause` にある API 応答を確かめる。
- `channel-api.ts`の詳細のスキーマに`canPost`（必須の真偽）を足した。テストのMSWの応答（`channels.components.test.tsx`・`channels-route.test.tsx`・`frontend/src/test/server.ts`）にも`canPost`を足した
- `findForViewer`（`channel.repository.ts`）の取得項目に`purpose`を足した（足しただけ）

### フロントエンドの取得とサイドバー

- `JoinedChannelsSection`は`GET /api/channels?joined=true`を取り、参加中のチャンネルを名前順に並べる。1ページ（既定20件）を超えるときは「さらに表示」で続きを取る。上限の定数は設けず、ページ送りで対応した
- 読み込み中・エラー・なしの表示は、このセクションの中に出し、枠全体は壊さない。エラーは`describeError`の文にする
- **未読の件数（Issue #237。元の記述は残す）**：`JoinedChannelsSection`が`useUnreadCounts`で部屋ごとの件数を引き、各リンクに件数を出す（`RoomLinkLabel`。未読があれば名前を太字に）。取得に失敗している間は件数を出さず、`UnreadCountsError`を出す。`ChannelDetailView`は、詳細の取得が成功して参加中のときだけ、`useMarkRoomRead`の`markRead`を`RoomMessages`に渡す（公開チャンネルを未参加で読んでいるだけでは既読にしない）。既読の失敗は部屋の近くに出す。`ChannelDetailPage`は変えていない。[unread.md](unread.md)
- **401のとき**：サイドバーの取得も共通の`apiClient`を通る。401（`UNAUTHENTICATED`）は、`main.tsx`が登録した共通の処理（`features/auth/unauthenticated-handler.ts`）が、セッションのキャッシュを捨てて`/login`へ移す。サイドバー固有の処理は書かない
- リンクの見た目は枠（app-shell）が決める。機能から枠を参照しないよう、`JoinedChannelsSection`はリンクのクラス関数を引数で受け取る
- S-09の部署の絞り込み（`DepartmentFilter`）は、絞り込まない一覧に出てくる部署から選択肢を作る。読み込み済みの分だけが選択肢になるため、ページ送りの先にしかない部署は、先を読み込むまで選べない（今の件数では問題にならないが、制限として記録する）
- 詳細画面（`ChannelDetailView`）は、404を「チャンネルが見つかりません」と表示する。参加ボタンの成功後は、一覧とサイドバーを取り直す
- テストでは、サイドバーが一覧を取るため、MSWの既定の応答（`frontend/src/test/server.ts`）に`GET /api/channels`の空の一覧を足した

### 「他部署」の欄（Issue #483。C-246）

| ファイル | 役割 |
| --- | --- |
| `backend/src/routes/channels.ts`・`backend/src/db/channel.repository.ts` | `GET /api/channels`の任意の`section=otherDepartmentAnnouncements`。公開・未アーカイブのお知らせ専用のうち、有効な本人の所属部署と違う部署のものだけを返す（本人の条件はSQLの`EXISTS`で確かめ、所属のない人・無効な人には0件）。指定したときだけ`departmentIsActive`を返す。`departmentId`・`joined`との併用は422。指定しない一覧は変えない |
| `frontend/src/features/channels/hooks/useOtherDepartmentAnnouncements.ts` | 欄の取得。クエリキーに本人と所属部署のIDを含め、異動・利用者の切り替えで前の部署の行を出さない。401では行を使わない。取得後に本人の所属部署になった行は落とす。先頭のページを読んだ後の改名で同じIDが後のページにも来たら、後に読んだ行だけをその位置に出す |
| `frontend/src/features/channels/components/OtherDepartmentSection.tsx` | 見出し「他部署」、読み込み中・エラー（「もう一度読み込む」）・なし・続き。無効な部署は「（無効）」。未読の件数は参加中のものだけ。取り直しの途中は「さらに表示」を押せなくし、ボタンが止まる描画より先に届いたクリックでも、続き・続きの再試行は`cancelRefetch: false`で取り直しを取り消さない（既定では取り直しが取り消され、参加・無効化の反映が次の取り直しまで遅れるため） |
| `frontend/src/features/channels/hooks/useJoinedChannels.ts` | 参加中の一覧。確認済みの本人の所属を受け取り、開いたまま異動で所属が替わったら取り直す（サーバーが前の部署の専用・お知らせから外すため、前の部署の行を「参加中」に残さない）。利用者の切り替えは`installUserSwitchGuard`が扱う。最初の取得の途中の異動でも前の所属の応答を使わないよう、進行中の取得を取り消してから取り直す。参加中の欄（`JoinedChannelsSection.tsx`）の「さらに表示」は、取り直しの途中なら続きを取らない（`cancelRefetch: false`） |
| `frontend/src/features/channels/hooks/cancel-first-other-announcements.ts` | 参加（`useJoinChannel`）・部署の作成・改名・オーナー交代（`useDepartmentMutations`の`onSuccessWithChannels`）・部署の無効化（同`deactivate`）の成功の後、チャンネルのキーを取り直す前に、本人のこの欄の**最初の取得**（まだデータが無いもの）だけを取り消す。`invalidateQueries`は最初の取得に相乗りし、操作の前の応答が最新として残るため（新しい部署のお知らせ・新しい名前・全体管理者が自分をオーナーにしたときの自動参加による未読・「（無効）」が出ない）。取得中のほかのクエリは取り消さない。キーは`channelKeys.otherAnnouncementsOf(userId)` |

欄の並びと、参加中の欄からの除外は、`ChannelSidebarSections.tsx`が受け持つ（[channel-folders.md](channel-folders.md)）。

## チャンネルへの招待（Issue #135・#132の残り。EP-2-12・S-12）

参加者が有効な社員をチャンネルに追加する。招待の表は作らず、`channel_members`の行と監査ログ`channel.invite`で記録する（C-175）。確定と同時に参加者になり、`201`で`channelId`・`userId`・`joinedAt`を返す。migrationはない。

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `backend/src/lib/channel-rules.ts` | `canInviteToChannel`：閲覧可否（`not_found`）→ 招待者の参加（`not_member`）→ チャンネルの状態（`case_channel`・`department_inactive`）の順に、先に当たった理由を返す純粋関数。権限と再認証はこの関数に含めず、Serviceが`not_member`と`case_channel`の間で確かめる（権限、再認証の順） |
| `backend/src/db/channel-invite.sql.ts` | 書き込みの3文（監査・通知・参加）と、3文に共通の条件`invitable`。`channelInviteStatements`が返す |
| `backend/src/db/channel.repository.ts` | `findInvitee`（相手の有効性と参加済みを1回で読む。存在しなければ`null`）・`isUserActive`（招待者が有効か）・`invite`（3文を1つの`db.batch`で確定し、参加日時か`null`を返す） |
| `backend/src/services/channel.service.ts` | `createChannelService`の`invite`。判定の順と、0行の後の読み直しを持つ。判定の共通部分は内部の`assertCanInvite`・`assertInvitee` |
| `backend/src/routes/channels.ts` | `POST /:channelId/invitations`。パス・本文（`userId`のみ。`strict`・ULID）を`validate`で確かめ、再認証の時刻を`actorOf`で渡す |
| `backend/src/lib/audit-actions.ts`、`shared/notification-kinds.ts` | `channel.invite`、通知の種類`channel.invited`（`containsRoomContent: true`）を足した |
| `frontend/src/features/channels/api/channel-api.ts`、`hooks/useInviteToChannel.ts` | `inviteToChannel`（応答はzodで検証）。フックは、再認証だけを済ませる`confirmReauth`と、招待を送る`invite`に分ける。成功したら`channelKeys.all`を無効にする |
| `frontend/src/features/channels/components/ChannelInviteDialog.tsx`、`ChannelDetailView.tsx` | S-12。`ChannelDetailView`は、参加中で`readOnly`が偽のときだけ「招待」を出す（表示の制御。認可はサーバー）。社員の検索は`features/members`の部品を使う |
| `frontend/src/features/notifications/notification-views.ts` | `channel.invited`の固定の文言「チャンネルに追加されました」と移動先（チャンネルの詳細） |

### 判定の順（Service。この順を変えない）

`createChannelService`の`invite`は、次の順で判定する。入力の確認（422）は、これより前に`validate`で済んでいる。

1. **閲覧可否**：参加していない非公開・アーカイブ済み・存在しないチャンネルは、区別せず同じ404
2. **招待者の参加**：公開チャンネルで招待者が参加していなければ403 FORBIDDEN。拒否は`audit`に記録する
3. **権限**：`perm.channel.invite`を、参加の確認の後に`authorize`（対象は`{ type: "company" }`）で確かめる。拒否は403で、`authorize`が監査に残す。見えないチャンネル・未参加では確かめない。権限はSQLの条件には入れない。`createChannelService`の`deps.authorizer`で差し替えられる（省略時は`roles`から組む）
4. **再認証**：`assertRecentReauth`。なければ403 REAUTH_REQUIRED（参加していない非公開では、再認証の前に404になる）
5. **チャンネルの状態**：案件専用は409。チャンネルの部署が無効（読み取り専用）も409「部署が無効になっているため、招待できません」。会社直属は招待できる
6. **相手の有効性**：相手が存在しない・無効は、区別せず同じ404
7. **参加済み**：相手が参加済み（自分自身を含む）は409
8. 書き込み（Repositoryの`invite`）

### 書き込み（`db.batch`）

- 監査（`channel.invite`。`detail`は`invitedUserId`だけ）→ 通知（`channel.invited`）→ 参加の挿入の順の3文を、同じ`db.batch`で確定する。監査と通知を挿入より前に置くのは、挿入の後だと「相手が未参加」の条件が偽になるため（`join`と同じ）
- 3文とも同じ条件（`invitable`）を付ける。条件は、(a) 未アーカイブ (b) 案件でない (c) 部署がない、または部署が有効 (d) **招待者の参加の行がある（公開・非公開とも）** (e) 招待者が有効 (f) 相手が有効 (g) 相手が未参加。最初の判定で確かめることは、すべてこの条件にも入っている（再認証は、時刻がセッションの値でDBの行の状態ではないため入れない）
- 通知の行にはチャンネル名・氏名を保存しない。受け取った人がのちにチャンネルを見られなくなれば、既存の仕組み（`containsRoomContent`）で通知一覧・未読数から除かれる
- 条件が成り立たなければ3文とも0行になり、成功の監査・通知・参加のどれも残らない

### 0行の後の読み直し

確認から書き込みまでの間に状態が変わると、`invite`は`null`を返す。Serviceは次の順で読み直し、最初に当たった理由を返す（再認証はやり直さない）。どれにも当たらなければ、成功にせず例外を再送出する（500）。

1. **招待者が有効か**：無効なら401 UNAUTHENTICATED（「ログインしてください」。セッションの層と同じ`AppError`。チャンネルの状態は何も伝えない）
2. 閲覧可否（404）→ 招待者の参加（403）→ 権限`perm.channel.invite`（403。確かめ直す）→ チャンネルの状態（409）→ 相手の有効性（404）→ 参加済み（409）

参加済みの判定を最後にするのは、招待者が見えなくなった場合に、相手の参加状態を漏らさないため。

### 画面の流れ（S-12）

社員を検索して選ぶ → **再認証**（`confirmReauth`。成功しても招待のAPIは呼ばず、確定画面を開くだけ）→ **確定画面**（相手の表示名・チャンネル名）→ 利用者が「確定」を押したときだけ`invite`を呼ぶ。確定前に閉じればAPIを呼ばない。失敗は`ApiError`の`code`で分け、404は「見つかりません」、409はサーバーの文言（「参加済み」・部署が無効）をそのまま出し、`REAUTH_REQUIRED`は再認証のやり直しを案内する。

### 作らないもの

メッセージ検索（#155）、案件専用チャンネルの招待（参加者の追加で入る）、CSV一括登録での全社連絡への参加（再有効化での全社連絡・部署の専用チャンネルへの参加は、#128で[accounts.md](accounts.md)に実装した）、リンク・コードでの招待、招待の表、レート制限（X-8が未決定）。

## チャンネルの管理（Issue #143の最初の子・143-a。EP-2-36〜38・S-05の「⋯」。C-181）

担当部署のオーナーと全体管理者が、チャンネルの名前・説明を変え、アーカイブ・復元できるようにする。アーカイブ・復元は参加者に通知する。コードは書き写さず、ファイル名・関数名で指す。親 #143 は3つの子に分ける：**143-a（このPR）**＝名前・説明の変更、アーカイブ・復元のAPIと通知、S-05の「⋯」メニューと3つのダイアログ／143-b＝S-39（チャンネル管理）・S-38（アーカイブしたチャンネル）・セッションの`permissions`への入口の権限／143-c＝物理削除（EP-2-39）。

### 範囲

| 区分 | 内容 |
| --- | --- |
| 143-aで作ったもの | 名前・説明の変更（EP-2-36）、アーカイブ（EP-2-37）、復元（EP-2-38）／新しい表`channel_archive_events`（migration 0028）／通知の2種類（`channel.archived`・`channel.restored`）と、通知の一覧への`reason`・`roomArchived`（[notifications.md](notifications.md)）／チャンネルの詳細への`version`・`manage`／監査の3操作／S-05の「⋯」メニュー・編集・アーカイブ・復元の3つのダイアログ（復元は部品と画面のテストだけ。入口は143-b） |
| 後の子に回したもの | S-39・S-38・サイドバーの「アーカイブ」・セッションの`permissions`（**143-bで実装した**。下の「チャンネルの管理（143-b）」）、物理削除（143-c）。検索からアーカイブ済みを除くこと（#155）、案件専用チャンネルの連動（#151）、整理スペース・共通フォルダ（2-7・2-8）は範囲外 |

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts`、`backend/db/migrations/0028_add_channel_archive_events.sql` | 新しい表`channel_archive_events`（下の「新しい表」）。既存の表の列は足していない。`drizzle-kit generate`の生成物 |
| `backend/db/seeds/cleanup.sql` | `channel_archive_events`の削除と残数の確認を足した（外部キーのため、チャンネル・利用者より先に消す） |
| `shared/channel-name-rules.ts` | `ARCHIVE_REASON_MAX_LENGTH`（500）、`archiveReasonSchema`（任意・前後の空白を除く・空なら理由なし・最大500文字。V-48）、`CHANNEL_NAME_TAKEN_MESSAGE`（名前の重複の409の文。画面がこの文で名前の欄に出す）を足した。名前・説明の規則は既存の`channelRequestNameSchema`・`channelRequestDescriptionSchema`をそのまま使う（定義を増やさない） |
| `shared/notification-kinds.ts` | `channel.archived`・`channel.restored`（どちらも`containsRoomContent: false`） |
| `backend/src/lib/channel-rules.ts` | `channelManageActions`（種類と状態から「種類として」できる操作を返す純粋関数。権限は含めない）、`channelScopeOf`（部署があれば部署の範囲、なければ会社の範囲） |
| `backend/src/lib/audit-actions.ts` | `channel.update`・`channel.archive`・`channel.restore`を足した |
| `backend/src/db/channel-manage.sql.ts`（新規） | 書き込みの文。`channelManagerSql`（操作者が有効で管理できる人の条件。権限の規則のSQL版）、前提の確認`assertStatement`、`channelUpdateStatements`・`channelArchiveStatements`・`channelRestoreStatements`。宛先の一致の確認`recipientsUnchanged`は、Issue #150（150-A）で`channel-member.sql.ts`へ**移した**（案件の終了・再開と共用。条件は変えていない。ここからはimportして使う） |
| `backend/src/db/channel.repository.ts` | `findForManage`（管理の判定に使う行）・`listNotifyRecipients`（通知の宛先）・`update`・`archive`・`restore`（batchの実行とエラーの変換）。専用エラー`ChannelManageConflictError`・`ChannelNameTakenError` |
| `backend/src/db/notification.repository.ts` | 通知の一覧用に`archiveStatesFor`を足した（[notifications.md](notifications.md)） |
| `backend/src/services/channel-manage.service.ts`（新規） | `createChannelManageService`・`withChannelManageService`。`update`・`archive`・`restore`と、判定の順・0行の後の読み直し・宛先のやり直し |
| `backend/src/services/channel.service.ts` | 詳細（`get`）の応答に`version`・`manage`を足した（`manageOf`。表示用） |
| `backend/src/services/notification.service.ts`、`backend/src/routes/notifications.ts` | 一覧に`listWithArchiveStates`を足し、routeがそれを呼ぶ |
| `backend/src/routes/channels.ts` | `PATCH /:channelId`・`POST /:channelId/delete`・`POST /:channelId/restore`。本文は`strict`で、`version`は必須の整数。`validate`で形を確かめる |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 3操作と、詳細・通知の一覧の項目の追加。`ChannelUpdate`（変更の本文）は、名前・説明の少なくとも一方を必須にした。1件既読の応答を204から200（通知の項目）に変えた |
| `frontend/src/features/channels/` | `api/channel-api.ts`（`updateChannel`・`archiveChannel`・`restoreChannel`。詳細のスキーマに`version`・`manage`を必須で足した）、`hooks/useManageChannel.ts`（3つの操作のフックと、再認証が完了しなかったときの`ReauthNotCompletedError`、409の後に詳細を取り直す`useRefetchChannelDetail`）、`components/ChannelManageMenu.tsx`（「⋯」）・`ChannelEditDialog.tsx`・`ChannelArchiveDialog.tsx`・`ChannelRestoreDialog.tsx`、`describe-error.ts`の`describeManageError`、`index.ts`（143-bが使う3つの部品と`CHANNEL_ARCHIVED_STATE`を公開） |
| `frontend/src/features/notifications/` | `notification-views.ts`（`channel.archived`・`channel.restored`の文言・`suffix`・移動先）、`NotificationList.tsx`（アーカイブ中の通知の表示）、`api/notification-api.ts`（`reason`・`roomArchived`） |
| `frontend/src/features/audit-logs/action-labels.ts` | 監査の3操作の日本語の名前を足した |
| `frontend/src/pages/ChannelsPage.tsx` | アーカイブから移ってきたとき、完了の表示（「アーカイブしました」）を出す |

### 新しい表`channel_archive_events`（migration 0028）

アーカイブ1回ごとに1行。列は`id`・`channel_id`（`channels.room_id`を参照）・`archived_by`（`users.id`を参照）・`archived_at`・`reason`（NULL可）・`restored_by`（`users.id`を参照）・`restored_at`。

- **今アーカイブ中かは`channels.deleted_at`を正とする**（`channels.status`は増やさない。2-6 AC-8）。この表は「その回の理由・した人・日時」を持つためのもの。今の理由・した人は、`restored_at`がNULLの行（開いている記録）から読む
- **既存の表に列を足さず、表を足した理由**：`notifications`に列を足すと、全列を並べて挿入している既存の`INSERT ... SELECT`（招待・指名の通知など）が列数の不一致で失敗する。`channels`に列を足すと、通知の後に再アーカイブ・復元されたとき、古い通知に新しい理由が出てしまう。アーカイブ1回ごとの行にし、通知の`target_id`をその行のIDにすれば、その時の理由を正確に引ける
- 制約：`reason`は`NULL`か1〜500文字（CHECK）。**開いている記録はチャンネルごとに1つ**（`restored_at`がNULLの行の部分一意索引`channel_archive_events_open_unique`）。**復元した人と日時は両方そろうか、両方NULL**（CHECK）。索引は`(channel_id, archived_at)`。後の2つは計画になく足した制約（C-181 (5)）
- 復元では行を消さず、`restored_by`・`restored_at`を入れて閉じる（古い通知がその回の理由を引き続けるため）

### 誰が何をできるか

権限IDは既存の`perm.channel.edit`（R-80。名前・説明）と`perm.channel.delete`（R-81。アーカイブ・復元）で、新しい権限は作らない。範囲は`channelScopeOf`で決まり、オーナーは自部署、全体管理者は全部署と会社直属。オーナーの任命のない部署でも、全体管理者は持つ。作成者・一般メンバーには管理の権限がない（2-6 AC-4）。種類による可否は`channelManageActions`が返す。

| チャンネルの種類 | 名前の変更 | 説明の変更 | アーカイブ | 復元 |
| --- | --- | --- | --- | --- |
| 通常（部署あり） | 自部署のオーナー・全体管理者 | 同左 | 同左 | 同左（誰がアーカイブしたものでも。C-132） |
| 通常（会社直属） | 全体管理者だけ | 全体管理者だけ | 全体管理者だけ | 全体管理者だけ |
| 部署の専用・お知らせ専用 | 不可（409） | 自部署のオーナー・全体管理者 | 不可（409） | 対象なし |
| 全社連絡 | 不可（409） | 全体管理者だけ | 不可（409） | 対象なし |
| 案件専用 | このAPIでは不可（409。案件の側のIssueで扱う） | 不可（409） | 不可（409） | 不可（409） |

- 部署が無効（読み取り専用）のチャンネルでも、名前・説明の変更・アーカイブ・復元を許す（D-3）。部署の有効性は判定にも書き込みの条件にも入れない
- 参加していない非公開チャンネルも、範囲内の管理者は、メッセージの中身を見ずに管理できる（2-6 AC-5⑥）。管理のAPIの応答は、名前・説明・版・日時だけで、メッセージの中身を含まない
- アーカイブ中は、通常のチャンネルのメッセージを全体管理者も見られない（C-135は案件だけ）

### 判定の順（Service。この順を変えない）

`createChannelManageService`の`update`・`archive`・`restore`は、共通の内部関数`assertCanManage`で次の順に判定する。形の確認（422）は、これより前にrouteの`validate`で済んでいる。

1. **行がない**、または名前・説明の変更でアーカイブ済み → 404（管理者にも404）
2. **見えない（`canViewChannel`が偽）かつ、管理の権限がない（`can`が偽）** → 404。範囲外の人に、参加していない非公開・アーカイブ済みの存在を漏らさない。拒否の監査も残さない
3. **`authorize`** → 403（拒否は`authorize`が`logger.audit`（運用ログ）に記録する。D1の`audit_logs`には入らない（[audit-logs.md](audit-logs.md)）。見える公開チャンネル・参加中の非公開で、管理できない人が当たる）
4. **再認証**（アーカイブ・復元だけ。`assertRecentReauth`）→ 403 REAUTH_REQUIRED。権限のない人に再認証を求めないため、権限の後に置く
5. **種類・状態の409**（`assertState`）：案件専用はどれも409／名前の変更で通常のチャンネルでない → 409／アーカイブ・復元で通常のチャンネルでない → 409／すでにアーカイブ済み・アーカイブされていない → 409「この項目はすでに処理されています」。範囲外の人に種類・状態を漏らさないため、権限と再認証の後に置く
6. **版の不一致** → 409「ほかの人が先に変更しました。読み込み直してください」
7. 書き込み

### 書き込み（`db.batch`）

1つの`db.batch`に、次の順で入れる。順を変えない。

| 操作 | 文の順 |
| --- | --- |
| 名前・説明の変更 | 前提の確認 → 監査（`channel.update`） → チャンネルのUPDATE（変えた行を返す） |
| アーカイブ | 前提の確認 → 監査（`channel.archive`） → 通知（宛先の人数分） → アーカイブの記録のINSERT → 入力中の行を終了にするUPDATE（`channel_composers`。#501 PR-B1 で追加） → 呼びかけを停止にするUPDATE（`channel_close_calls`。#501 PR-B2 で追加） → チャンネルのUPDATE（`deleted_at`・`deleted_by`・版+1） |
| 復元 | 前提の確認 → 監査（`channel.restore`） → 通知 → 開いている記録を閉じるUPDATE → チャンネルのUPDATE（`deleted_at`・`deleted_by`をNULLに、版+1） |

- **前提の確認**は、`channels.version`を「条件が成り立てばそのまま、崩れていればNULL」にするUPDATE（`project-rules.md`の`assertStatement`と同じ方式）。NOT NULL違反でbatch全体が取り消される。条件は、判定のうちDBの行で決まるもの：チャンネルがある・版が送られた版と同じ・状態と種類（名前の変更は通常、説明だけなら案件以外。アーカイブ・復元は通常で、未アーカイブ／アーカイブ済み）・**操作者が有効で管理できる人（`channelManagerSql`）**。アーカイブ・復元は、さらに**通知の宛先の集合が読んだものと同じこと**（人数と、読んだ宛先に含まれる人数の両方。宛先のIDはJSONの値1つで渡し、`json_each`で展開する。C-181 (11)）、復元は**読んだ記録が開いていること**。再認証は時刻がセッションの値でDBの行でないため入れない
- 監査・通知・記録の文にも、同じ条件を付ける（監査は`auditLogInsert`の`onlyWhen`、通知は`archiveNotificationInsert`の条件）。通知は、宛先の人数によらず1文で作る：ID（`newUlid`）と宛先の組をJSONの値1つで渡し、`json_each`で展開する`INSERT ... SELECT`（C-181 (11)）。チャンネルが物理削除と同時に消えた場合、先頭のUPDATEは0行で失敗しないため、それらだけが残るのを防ぐ
- 監査と通知を、チャンネルのUPDATEより**前**に置く。後ろだと、UPDATE済みで状態の条件が常に偽になり、1件も残らない（`join`と同じ理由）
- 監査の`detail`：変更は変えた項目の名前（`fields`。値は入れない）、アーカイブは理由の有無（`hasReason`。理由の文は入れない）、復元は`detail`なし
- `channelManagerSql`は、`resolvePermissions`の規則（全体管理者＝会社の範囲、オーナー＝チャンネルの部署の範囲、会社直属は全体管理者だけ）をSQLで書いた**二重定義**。全組（全体管理者・自部署のオーナー・他部署のオーナー・一般・無効・会社直属）で、権限表のとおりの結果になることを`channel-manage.db.test.ts`で固定している（`resolvePermissions`を直接呼んで突き合わせるテストではなく、期待値を表で持つ）
- Repositoryは、`channels.version`のNOT NULL違反を`ChannelManageConflictError`、`channels.name_normalized`の一意索引の違反を`ChannelNameTakenError`に変える（原因の連鎖をたどって判別）。未知のDBエラーは変えずに投げる

### 0行・前提の確認の失敗の後

- 復元で、アーカイブ中なのに開いているアーカイブの記録がない場合（データの不整合でしか起きない）は、成功にせず、エラーとしてグローバルの例外処理に任せる（500）。テストでは固定していない（C-181 (14)）

- **名前・説明の変更**：書き込みが0行、または`ChannelManageConflictError`のとき、操作者が有効か（無効なら401）→ 判定の順を読み直し、最初に当たった理由の応答を返す。どれにも当たらなければ、成功にせず例外（500）。`ChannelNameTakenError`は409「同じ名前のチャンネルがあります」にする（アーカイブ済みの名前との衝突も含む）。再認証はやり直さない
- **アーカイブ・復元**：書き込みの前に、通知の宛先（有効な参加者で、操作した本人以外。ID昇順）を読む（`listNotifyRecipients`）。前提の確認が失敗したら、同じ読み直しをして、理由に当たればその応答（版が変わっていれば409で、やり直さない）。**どれにも当たらない（版は同じで、宛先だけが変わった）ときだけ、宛先を読み直して同じ版で1回だけやり直す**。2回目も失敗したら409「ほかの操作と重なりました。もう一度お試しください」（成功にしない）。0行の後にどれにも当たらなければ例外

### 同時の操作

| 競合 | 結果 |
| --- | --- |
| 同じチャンネルのアーカイブが2つ | 後のほうは前提の確認で取り消され、読み直しで409。監査・通知は二重に出ない |
| アーカイブと復元 | 先に確定したほうだけ成功し、後は409 |
| 同じ版からの2人の編集 | 後のほうは409で、先の変更が残る。アーカイブ→復元で状態が戻っても、古い版の要求は409。画面は、開いた時点の版を送り続け、409の後は入力を保ったまま最新の内容を読み込ませる（背景の再取得で進んだ版で上書きしない） |
| 宛先が多いとき | 宛先のIDの集合と、通知の（ID・宛先）の組を、JSONの値1つで渡し`json_each`で展開するので、宛先の数によらずbatchの文の数と束縛する値の数が一定（D1の1文100パラメータの上限のため） |
| アーカイブと参加・招待（通知の宛先） | 宛先の集合を前提の確認で比べるので、確定済みの参加者は必ず宛先に入る。変わっていれば取り消してやり直す |
| アーカイブと投稿・返信・リアクションなど | 各書き込みの文の`deleted_at IS NULL`で、アーカイブの確定後のものは0行（下の表） |
| 名前の変更とチャンネル作成の承認（同じ名前） | 一意索引で後のほうが失敗する（変更は409。承認は#131の既存の扱い） |
| 操作者のオーナー交代・無効化と同時 | 条件に管理できる人・有効が入っているので、権限を失った後の書き込みは0行になり、読み直しで401／404／403 |

### アーカイブの効果（既存の経路の確認）

アーカイブは`channels.deleted_at`で表す。既存の各経路は、すでに次の条件を持っており、143-aでは足していない。

【#499-a で読む経路を変更】次の表は 143-a 時点の記録。詳細・本文・返信・投稿済み添付と検索は、下の「アーカイブ中のチャンネルを読む」を参照。

| 経路 | 止まる条件 |
| --- | --- |
| 詳細・一覧・メッセージの一覧 | `canViewChannel`が偽（アーカイブ済み）→ 404／一覧の`deleted_at IS NULL`。存在しない・見えない・アーカイブ済みを区別しない |
| 投稿・返信・編集・本人の削除・リアクション | Serviceの閲覧の判定（404）と、書き込みの文の`c.deleted_at IS NULL` |
| 参加・招待 | `canJoinChannel`・`canInviteToChannel`と、書き込みの文の`deleted_at IS NULL` |
| 指名・メンションの通知 | 宛先の条件（`eligibleMentionRecipient`）の`deleted_at IS NULL` |
| 添付の配信・既読（部屋・スレッド）・未読数・未読の印・スレッド一覧 | それぞれの文の`deleted_at IS NULL`。アーカイブで未読の印から消える |
| 通知の一覧・未読数 | 部屋の内容を含む種類（指名・招待）は`viewableRoom`で除かれ、復元で再び出る（D-R1）。アーカイブ・復元・承認の通知は残る |
| 添付のアップロード | 止めない。結び付けは投稿の条件で拒否され、未結び付けの行は24時間でCronが消す |
| 全社連絡・部署の専用への自動参加 | アーカイブできない種類なので影響なし |

メッセージ・添付・参加者・監査はアーカイブしても残り、復元で元のまま見える。

### 通知と監査

- アーカイブ・復元の通知は、そのチャンネルの**有効な参加者のうち、操作した本人を除く**全員（D-5）。種類は`channel.archived`・`channel.restored`、`room_id`はチャンネル、`target_id`はその回のアーカイブの記録のID。業務のUPDATEと同じbatchで確定する。名前・説明の変更は通知しない（2-6 AC-5③）。通知の一覧の`reason`・`roomArchived`の作り方、過去の通知を開いたときの動きは[notifications.md](notifications.md)
- 通知の宛先が読んだときのままであることの確認`recipientsUnchanged`は、`channel-member.sql.ts`にある（#150の150-Aで`channel-manage.sql.ts`から移した。案件の終了・再開の通知と同じ規則を1か所に保つため。[cases.md](cases.md)）
- 通知の作成は`channel-manage.sql.ts`の`archiveNotificationInsert`が行う（`notificationInserts`の`onlyWhen`は使わなくなったので外した）。既存の呼び出し（申請・招待・指名など）は変わらない（回帰をテストで固定）
- 監査の3操作は`audit-actions.ts`の一覧に足した。管理の拒否（403）は`authorize`が運用ログに記録する（見えないチャンネルの404は記録しない）。D1の`audit_logs`に残るのは、成功した3操作だけ

### 画面（S-05の「⋯」メニュー）

- `ChannelDetailView`のヘッダーに`ChannelManageMenu`を置く。詳細の`manage`のどれかが真のときだけ出し、「（チャンネル名）の操作」という名前のボタンで開く。キーボードで開閉でき、矢印キーで項目を移り、Escで閉じてフォーカスをボタンに戻す。S-39と共有する部品として`features/channels/index.ts`から公開する。表示の制御で、認可はサーバー
- メニューの項目は共通の`Button`（`role="menuitem"`）で作る
- メニューの項目：「名前・説明を編集」（`canRename`か`canEditDescription`）、「アーカイブ」（`canArchive`）。アーカイブ済みのチャンネルはS-05で開けない（404）ので、復元はS-05に出さない（復元の入口は**143-bで、S-39・S-38に作った**）
- **編集のダイアログ**：名前（`canRename`が真のときだけ）・説明。画面の検査は`shared/`の規則（サーバーの検査は省略しない）。422の`fields`は該当の欄、名前の重複の409は`CHANNEL_NAME_TAKEN_MESSAGE`の文で見分けて名前の欄に出す。入力を変えて閉じるときは、離れる前の確認（`features/leave-guard`）。再認証なし。成功で閉じ、ヘッダーに「チャンネルの名前・説明を変更しました」を出し、`channelKeys.all`を取り直す。**送る版は、ダイアログを開いた時点のもの**を保持する（背景の再取得で`channel.version`が進んでも変えない。進んだ版で古い入力を送ると、ほかの人の変更を上書きするため）。**名前の重複以外の409**（版の不一致）の後は、入力を保ったまま保存を止め、「最新の内容を読み込んでから、もう一度編集してください」と「最新の内容を読み込む」ボタンを出す。押すと`useLoadLatestChannel`が詳細を取り直し、名前・説明・版を入れ替える（読み込みに失敗したら欄の外に文を出す）。**既知の差**：名前の重複以外の409は、すべて「ほかの人の変更と重なった」として扱う（この画面からは通常起きない、種類による409も同じ表示になる）（C-181 (10)）
- **アーカイブのダイアログ**：理由（任意。500文字まで。残りの文字数を表示）→「アーカイブ」→ 再認証（S-26。`useReauth`）→ 送信。**送る版は、ダイアログを開いた時点のもの**（復元のダイアログも同じ）。409はAPIの文を出し、詳細を取り直す。**成功したら、そのチャンネルの詳細は取り直さず**（もう見られず404になるため）、`/channels`へ移って「アーカイブしました」を出す（`pages/ChannelsPage.tsx`が`CHANNEL_ARCHIVED_STATE`の印を読む）。取り直すのは`channelKeys`の詳細以外のキーだけ。未読・スレッド・通知は、定期の取り直しで反映する（機能をまたぐ公開が要るため、後の子で見直す。C-181 (9)）【**143-bで見直した**：アーカイブ・復元の成功の後に、未読・スレッド・通知のキーも取り直す。C-183。下の「キャッシュ」】
- **復元のダイアログ**：確認 →「復元」→ 再認証 → 送信。143-aでは部品と画面のテストだけで、入口は143-bで作った（S-39の行の「⋯」とS-38の「復元」。下の「画面（S-39・S-38）」）
- 再認証が中止・失敗したときは要求を送らず、決まった文を出す（`ReauthNotCompletedError`）。再認証の有効期間切れ（REAUTH_REQUIRED）も決まった文にする
- 画面の文言（テストに定めがなかったため、実装のとおり。契約は`frontend/src/channel-manage.test.tsx`）：

| 場所 | 文言 |
| --- | --- |
| 「⋯」ボタン・メニューの名前 | 「（チャンネル名）の操作」 |
| メニューの項目 | 「名前・説明を編集」「アーカイブ」 |
| 編集の完了 | 「チャンネルの名前・説明を変更しました」 |
| 編集のダイアログ | 見出し「チャンネルの編集」、欄「名前」「説明」、ボタン「保存」「キャンセル」。入力の誤りは「名前は1〜50文字の、ひらがな・カタカナ・漢字・英数字・「-」「_」で入力してください」「説明は500文字以内で入力してください」 |
| アーカイブのダイアログ | 見出し「チャンネル「（名前）」をアーカイブしますか」、欄「理由（任意）」、ボタン「アーカイブ」「キャンセル」。理由の誤りは「理由は500文字以内で入力してください」 |
| 復元のダイアログ | 見出し「チャンネル「（名前）」を復元しますか」、ボタン「復元」「キャンセル」 |
| 再認証が完了しなかった | 「再認証が完了しなかったため、操作は実行していません」 |
| 再認証の期限切れ | 「再認証の有効期間が切れました。もう一度操作してください」 |
| アーカイブの後の一覧 | 「アーカイブしました」 |
| 編集で版が重なった（名前の重複以外の409） | 「ほかの人が先に変更しました。最新の内容を読み込んでから、もう一度編集してください」、ボタン「最新の内容を読み込む」 |

### 主な入出力（143-a）

| 処理 | 入力 | 出力 |
| --- | --- | --- |
| `createChannelManageService().update` | 操作者、ルームID、`version`、`name?`・`description?` | `ChannelUpdated`（`id`・`name`・`description`・`version`・`updatedAt`）。404・403・409・401は上の順 |
| `.archive` | 操作者（再認証の時刻を含む）、ルームID、`version`、`reason`（なければ`null`） | `ChannelArchived`（`id`・`version`・`deletedAt`） |
| `.restore` | 操作者（再認証の時刻を含む）、ルームID、`version` | `ChannelRestored`（`id`・`version`・`restoredAt`） |
| `createChannelRepository().findForManage` | ルームID、操作者のID | `ChannelManageRow`（種類・公開／非公開・部署・状態・版・操作者の参加・開いている記録のID）。行がなければ`null`。メッセージの中身は持たない |
| `.listNotifyRecipients` | ルームID、操作者のID | 宛先の利用者ID（有効な参加者で本人以外。昇順） |
| `.update`・`.archive`・`.restore` | 上の入力に、通知の宛先・記録のIDなど | 更新後の行。行がなければ`null`。前提の確認の失敗は`ChannelManageConflictError`、名前の重複は`ChannelNameTakenError` |
| `channelManageActions(channel)` | 種類・`deletedAt` | `rename`・`editDescription`・`archive`・`restore`の真偽（種類として可能か） |
| `createChannelService().get`の`manage` | 操作者、チャンネル | `canRename`・`canEditDescription`・`canArchive`（`can`で判定。拒否を監査に記録しない） |

### 143-aのテストの場所

- 純粋関数：`backend/src/lib/channel-rules.manage.test.ts`（種類×状態の全行）、`backend/src/lib/channel-name-rules.archive-reason.test.ts`、`backend/src/lib/notification-kinds.channel-archive.test.ts`、`backend/src/lib/audit-actions.channel-manage.test.ts`
- DB結合：`backend/src/db/channel-manage.db.test.ts`（`channelManagerSql`と権限の全組の一致、各batchの条件が崩れたら0行で監査・通知も0件、名前の一意、版、宛先の集合の変化、通知の理由・`roomArchived`、既存の通知の回帰）。部品は`backend/test/channel-manage-fixtures.ts`
- Service：`backend/src/services/channel-manage.service.test.ts`（判定の順、0行の後の読み直し、宛先のやり直し）
- route：`backend/src/routes/channels.manage.test.ts`（HTTPの形・判定の順・存在の非開示・再認証・422・Origin）、`channels.archive-effects.test.ts`（アーカイブ後の各経路の404と、復元で元に戻ること）、`backend/src/routes/notifications.test.ts`、API仕様との契約`backend/src/openapi.test.ts`
- フロントエンド：`frontend/src/channel-manage.test.tsx`（メニュー・ダイアログ・アーカイブ後の一覧。ページを描画するため、機能のフォルダーでなく`frontend/src/`に置く。`pages`を参照するテストを機能のフォルダーに置くと層の依存の決まりに違反する）、`frontend/src/features/notifications/notification-views.channel-archive.test.ts`・`notifications.channel-archive.test.tsx`、既存の詳細のテスト（`channel-detail.*.test.tsx`）のMSWの応答に`version`・`manage`を足した
- E2E：`e2e/channel-archive.spec.ts`（[e2e.md](../testing/e2e.md)）。シードは`e2e/seeds/channel-archive.sql`、後始末は`channel-archive-cleanup.sql`

## チャンネルの管理（Issue #143の2つ目・143-b。EP-2-40・42・43・S-39・S-38。C-183）

管理者が、管理できるチャンネルを一覧し（S-39）、アーカイブしたチャンネルを一覧して復元する（S-38）入口を作る。書き込みは143-aのAPIをそのまま使う（この子では書き込みのbatchを作らない）。コードは書き写さず、ファイル名・関数名で指す。migrationは足していない（新しい列・表・索引なし）。

### 範囲（143-b）

| 区分 | 内容 |
| --- | --- |
| 作ったもの | 管理者用の読み取りAPI 3本（一覧EP-2-42、1件EP-2-43、アーカイブしたものの一覧EP-2-40の`type=channel`）／セッションの`permissions`に`perm.channel.edit`・`perm.channel.delete`／S-39（チャンネル管理）・S-38（アーカイブ）の画面と入口（管理メニュー「部署」の「チャンネル管理」、サイドバーの独立した「アーカイブ」）／管理メニューのまとまりの名前を「マスタ・記録」に直した／編集のダイアログの#290の直し／アーカイブ・復元の後に取り直すキーの追加（C-181 (9)の見直し） |
| 後の子に回したもの | 物理削除（EP-2-39・S-38の「物理削除」。143-c）。S-38の「アーカイブした案件」の見出し・案件の行・`type=case`（#151）。案件専用チャンネルをS-39に出すか（2-6 AC-5①で未決定。いまは行がなく、出さない）。S-39のCSV・一括操作・並び替えの切り替え。閲覧の記録（要件に定めがない）。`channels.deleted_at`の索引（デモの規模では不要。件数が増えたらmigrationで足す） |

### ファイルと役割（143-b）

| ファイル | 役割 |
| --- | --- |
| `backend/src/db/channel-admin.repository.ts`（新規） | `createChannelAdminRepository`・`withChannelAdmin`。`listManageable`（S-39の一覧）・`findManageable`（1件）・`listArchived`（S-38）。**見える範囲を、行を読むSQLのWHEREで決める**（下の「見える範囲」） |
| `backend/src/services/channel-admin.service.ts`（新規） | `createChannelAdminService`・`withChannelAdminService`。`assertCanOpen`（入口の認可）・`list`・`get`・`listArchived`。行を応答の形に変え、`manage`・`canRestore`は143-aの`channelManageActions`から作る。0件のときの資格の読み直し |
| `backend/src/routes/admin-channels.ts`（新規） | `/api/admin/channels`の`GET /`・`GET /:channelId`。先頭のミドルウェア`requireChannelAdmin`が、入力の検証より先に`assertCanOpen`を呼ぶ。`state`・用途・公開／非公開の定義を持つ（OpenAPIの番人が突き合わせる） |
| `backend/src/routes/admin-deleted-items.ts`（新規） | `/api/admin/deleted-items`の`GET /`。`admin-channels.ts`のミドルウェアを`perm.channel.delete`で使う。`type`はいまは`channel`だけ |
| `backend/src/index.ts` | 上の2つのルートの登録 |
| `backend/src/services/authorizer.ts` | `canInAnyScope`（会社の範囲か、本人の部署範囲の割り当てのいずれかの部署で、`resolvePermissions`が権限を持つか。無効・存在しない利用者は偽）と、セッション用の`canManageAnyChannel` |
| `backend/src/routes/auth.ts` | セッションの`permissions`に`perm.channel.edit`・`perm.channel.delete`を足した（下の「入口とルートのガード」） |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 3操作（`listAdminChannels`・`getAdminChannel`・`listDeletedItems`）と、`state`・`type`・用途・公開／非公開のenumの番人 |
| `frontend/src/features/channels/api/channel-api.ts` | `fetchAdminChannels`・`fetchAdminChannel`・`fetchArchivedChannels`と、応答をzodで検査するスキーマ、型`AdminChannel`・`ArchivedChannel`・`AdminChannelFilter` |
| `frontend/src/features/channels/api/query-keys.ts` | `channelKeys`に`admin(利用者のID, 絞り込み)`・`archived(利用者のID)`を足した（`channelKeys.all`の下） |
| `frontend/src/features/channels/hooks/useAdminChannels.ts`・`useArchivedChannels.ts`（新規） | 無限スクロール形の取得（`useInfiniteQuery`）。利用者のIDをキーに入れ、IDが確かめられる前は取得しない |
| `frontend/src/features/channels/hooks/useManageChannel.ts` | アーカイブ・復元の成功で、未読・スレッド・通知のキーも取り直す |
| `frontend/src/features/channels/components/AdminChannelTable.tsx`・`ArchivedChannelTable.tsx`（新規） | S-39・S-38の表（パソコン）とカード（狭い画面）。枠の`ResponsiveTable`とセルの部品は`AdminChannelTable.tsx`に置き、2つの表で共用する |
| `frontend/src/features/channels/components/ChannelManageMenu.tsx` | `manage`に任意の`canRestore`を受け、真なら「復元」の項目を出す。任意の`onSelect`（渡されたら、アーカイブ・復元のダイアログを開かずページへ知らせる）・`onRestored`・`loadLatest`を足した。S-05の呼び出しは変えていない |
| `frontend/src/features/channels/components/ChannelEditDialog.tsx` | 任意の`loadLatest`（最新の内容の読み方）。#290の直し（読み込み中は入力欄と保存を無効にする） |
| `frontend/src/features/channels/labels.ts`（新規） | S-39・S-38の表示の文字（種類・公開／非公開・状態・部署の表示）と、日本時間の日時の書式`formatJstDateTime` |
| `frontend/src/features/channels/index.ts`、`unread/index.ts`・`threads/index.ts`・`notifications/index.ts` | 新しいフック・表・型の公開。各機能のキー（`unreadKeys`・`threadKeys`・`notificationKeys`）の公開（機能の`index.ts`から参照する決まり） |
| `frontend/src/pages/ChannelManagePage.tsx`・`ArchivePage.tsx`（新規） | S-39・S-38。ダイアログと対象はページの状態に持つ（下の「画面」） |
| `frontend/src/App.tsx` | `/channel-management`・`/archive`と、権限がなければ見つからない表示にするガード`ChannelAdminRoute` |
| `frontend/src/features/app-shell/navigation.ts`・`SidebarNav.tsx` | 管理メニュー「部署」に「チャンネル管理」、独立した項目`archiveNavItem`（「アーカイブ」）、まとまり`master-log`の表示名を「マスタ・記録」に直した（`id`は変えていない） |
| `frontend/src/features/auth/api/auth-api.ts` | セッションの`permissions`の型と検査に、2つの権限IDを足した |

### API（143-b）

すべて読み取り（GET）。`Cache-Control: no-store`を付ける。書き込み・監査の記録・通知はしない。詳細な形はOpenAPIが正。

| 操作 | 入力 | 出力・エラー |
| --- | --- | --- |
| 一覧（EP-2-42）`GET /api/admin/channels` | `q`（任意。前後の空白を除いて1〜55文字。上限はお知らせ専用の名前の最長に合わせた）、`state`（`all`〔既定〕・`active`・`archived`）、`limit`・`cursor`。余分なクエリは422（`strict`） | `items`と`nextCursor`。各行は`id`・`name`・`description`・`purpose`（案件専用は返さない）・`visibility`・`department`（`id`・`name`・`isActive`、会社直属は`null`）・`state`・`version`・`memberCount`・`archive`（アーカイブ中なら`archivedBy`・`archivedAt`・`reason`、使用中は`null`）・`manage`（`canRename`・`canEditDescription`・`canArchive`・`canRestore`）。**件数（total）は返さない**。メッセージの中身・参加者の一覧は返さない。401／403／422 |
| 1件（EP-2-43）`GET /api/admin/channels/{channelId}` | `channelId`（ULID） | 一覧の1行と同じ形。編集のダイアログの「最新の内容を読み込む」が使う（参加していない非公開は、詳細EP-2-06では404になるため）。401／403／404／422 |
| アーカイブしたチャンネル（EP-2-40）`GET /api/admin/deleted-items` | `type`（任意。いまは`channel`だけ。`case`は422）、`limit`・`cursor` | `items`（`type`・`id`・`name`・`caseNumber`〔常に`null`。案件は#151〕・`deletedBy`・`deletedAt`・`reason`・`version`・`department`・`canRestore`）と`nextCursor`。アーカイブした日時の新しい順。401／403／422 |

- `memberCount`は有効な社員の参加者だけを数える。`reason`は、開いているアーカイブの記録（`channel_archive_events`の`restored_at`が空の行）から読み、復元済みの古い記録の理由は出ない。`archivedBy`・`archivedAt`は`channels.deleted_by`・`deleted_at`
- `manage`・`canRestore`は、種類と状態だけで決まる`channelManageActions`の値（行が出ること＝その人が管理できる、という前提。範囲はSQLで決まる）。部署の専用・お知らせ専用・全社連絡は説明の編集だけ、アーカイブ中の通常のチャンネルは復元だけ

### 判定の順（Service・route。この順を変えない）

1. 認証（`app.ts`の既定の拒否）→ 401
2. **入口の認可（ミドルウェア。入力の検証より先）**：`assertCanOpen`が、`canInAnyScope`で、会社の範囲か、本人の部署範囲のいずれかの部署で権限（S-39は`perm.channel.edit`、S-38は`perm.channel.delete`）を持つかを見る。持たなければ`authorize`（会社の範囲）を呼んで403（拒否は`authorize`が運用ログに記録する）。壊れたクエリでも、存在しないIDでも、管理者でない人には同じ403（入力の規則も対象の有無も教えない）
3. 入力の形（`validate`）→ 422（`fields`）
4. 取得（行の範囲はSQLの条件で決まる）
5. **0件のときだけ、資格を読み直す**（`recheck`）：失っていれば403（成功に見せかけた空の一覧を返さない）。資格があれば、一覧は空の200、1件は404

### 見える範囲（行を読むSQLの条件で決める）

- 行の範囲は、**取得の後に取り除かず、行を読むSQLのWHEREに入れる**。条件は143-aの`channelManagerSql`をそのまま使う（操作者が**その時点で**有効で、全体管理者〔会社の範囲〕かチャンネルの部署のオーナー。会社直属は全体管理者だけ）。権限の規則を3つ目に書かない。先に読んだ材料（入口の認可で読んだ割り当て）は、行の範囲に使わない。案件専用は常に除く。部署の有効性は見ない（D-3。無効な部署のチャンネルも出し、画面で「（無効）」を添える）
- 一覧・1件・アーカイブの一覧は、同じ`select`（`channel-admin.repository.ts`）に、条件と並びを渡して作る。列名が重なる（`name`・`is_active`）ため、すべて別名を付ける
- **D1の1文あたりの値の数の上限（100）**：束縛する値は、操作者のID・ロールのID・検索語・カーソル・件数で、行・部署・参加者の数によらず一定。オーナーの部署の集合をServiceから渡さず、SQLの副問い合わせで割り当てを読む。全体管理者が100を超える部署のオーナーを兼ねても失敗しない
- **存在の非開示**：

| 経路 | 対策 |
| --- | --- |
| 403と404の違い | 403は「どの範囲でも管理者でない」ときだけで、対象を読む前に決まる。管理者には、対象によらず200か404 |
| 1件の404 | 存在しない・案件専用・管理の範囲外のチャンネル（ほかの部署の非公開、会社直属など）で、同じ文「チャンネルが見つかりません」・同じ形。管理の範囲の中なら、参加していない非公開も取得できる（参加していないこと自体は、拒否の条件に含めない） |
| 件数 | `total`を返さない。次のページがあるかは、`limit+1`件読んで範囲内の行だけで判定する |
| ページ送り | カーソルは並びの値とIDの位置だけで、範囲の条件は毎回WHEREに入る。改ざんしたカーソル（範囲外の行の名前・ID）でも、返るのは範囲内の行だけ。`nextCursor`は返した行からだけ作る |
| 検索 | 範囲の条件とANDで組む。範囲外の名前に一致しても行は出ない |
| 読み取りの記録 | 監査・通知を書かない（閲覧の記録は0-6の監査ログだけ）。403の拒否は運用ログ。業務の404は記録しない |

### 名前の部分一致（`nameMatches`）

- **`LIKE`・`GLOB`を使わず、`instr(c.name_normalized, 検索語) > 0`で比べる**。D1のLIKE・GLOBはパターンの長さに上限（50バイト前後）があり、55文字の日本語の検索語（約165バイト）で失敗するため（`profile.repository.ts`と同じ理由）。`instr`はパターンを解釈しないので、`%`・`_`・`\`はエスケープせず、そのまま文字として比べる
- **検索語は2つの形を作り、どちらかに一致すれば出す**：変換前の検索語（`channelNameKey(q)`＝前後の空白を除いて小文字にしただけ）と、全角の英数字を半角にした検索語（`channelNameKey(formatChannelName(q))`）。同じなら1つで比べる。理由：`name_normalized`の作り方が経路で違う。通常のチャンネル（申請・名前の変更）は、整形した名前を`name`に入れ、そのキーを`name_normalized`にする。部署から自動で作る専用・お知らせ専用は、部署名をそのまま`name`に入れてキーを作るため、**全角の英数字が残る**。どちらも`name_normalized = channelNameKey(name)`なので、**画面に表示された名前の一部は、変換前の検索語で必ず一致する**。整形後の検索語は、半角に整形済みの通常のチャンネルを、全角で入力して探せるようにするため（計画レビュー1回目の指摘。保存の形・一意性の規則は変えない）
- 大文字・小文字は、SQLの`lower()`を使わず、両側をJSの`toLowerCase`でそろえる（保存側は`channelNameKey`で済んでいる。SQLiteの`lower()`はASCIIしか変えず、全角の英字をJSと同じにできない）

### 並びとカーソル

- S-39：名前の比較キー（`name_normalized`）の昇順、同じなら`room_id`の昇順。カーソルは（名前の比較キー, `room_id`）。`name_normalized`は一意（アーカイブ済みを含む）なので、順序が決まる
- S-38：アーカイブした日時（`deleted_at`）の新しい順、同じなら`room_id`の降順。カーソルは（`deleted_at`, `room_id`）。`deleted_at`の索引はない（上の「後の子に回したもの」）
- カーソルの形・`limit`の既定と上限は`lib/cursor.ts`（ADR-0006）。ページ送りの間に名前・状態が変わった行は、重複・欠落しうる（その行だけ。取り直しで正しくなる。許容）

### 入口とルートのガード

| 立場 | S-39 チャンネル管理（`/channel-management`） | S-38 アーカイブ（`/archive`） |
| --- | --- | --- |
| 全体管理者・部署のオーナー | 管理メニュー「部署」のまとまりの「チャンネル管理」 | サイドバーの下の方の独立した「アーカイブ」（管理メニューの外。ドロワーにも出る） |
| 一般メンバー | 出ない。URLを直接開くと「ページが見つかりません」。APIは403 | 同左 |

- セッションの`permissions`に、`perm.channel.edit`（S-39の入口）・`perm.channel.delete`（S-38の入口）を足した。どちらも`canManageAnyChannel`（中で`canInAnyScope`）で、全体管理者かいずれかの部署のオーナーに載る。**表示の制御であり、認可ではない**（拒否の監査は出さない）。認可は3つのAPIが毎回行う
- 表示用の判定（`canInAnyScope`＝`resolvePermissions`）と、行の範囲のSQL（`channelManagerSql`）は別の書き方の**二重定義**。前者は「入口を出すか・403にするか」だけに使い、行の範囲は後者だけで決める。食い違っても行は漏れない（最悪で、入口が出て空の一覧か403）
- `App.tsx`の`ChannelAdminRoute`：セッション確認中は「確認中です」、権限がなければ`NotFoundPage`。権限があっても、利用者のIDが確かめられる前は描画せず、確かめられた後は**利用者のIDを`key`にしてS-39・S-38のページを描画する**（下の「キャッシュ」の方針）
- 管理メニューのまとまりの名前を、`screens.md`（S-01・C-118）のとおり「マスタ・記録」に直した（C-183。`navigation.ts`の`master-log`の表示名。`id`・監査ログ・取引先管理の項目は変えていない）

### 画面（S-39・S-38）

- **S-39**（`pages/ChannelManagePage.tsx`）：見出し「チャンネル管理」。絞り込みは「名前で検索」と「状態」（すべて〔初期値〕・使用中・アーカイブ中）で、**「検索」を押したときに確定する**（入力のたびには取得しない）。サーバーの422（`fields`に`q`）は名前の欄のエラーにする。列は名前・種類（「通常」「部署の専用」「お知らせ専用」「全社連絡」。文字の印）・公開／非公開・部署（無効なら「（無効）」、会社直属は「会社直属」）・状態（「使用中」「アーカイブ中」）・参加者数・操作（「⋯」）。名前はリンクにしない（参加していない非公開・アーカイブ中は開けないため）。メッセージの中身は出さない。物理削除の項目は置かない
- **S-38**（`pages/ArchivePage.tsx`）：見出し「アーカイブ」、小見出し「アーカイブしたチャンネル」。絞り込みなし。列は名前・部署・アーカイブした人・日時（日本時間の`YYYY-MM-DD HH:mm`）・理由（なければ「（なし）」）・操作（`canRestore`のときだけ「復元」）。物理削除のボタンは置かない
- **ダイアログをページの状態に持つ理由**：一覧の取り直しで操作した行が先に外れると、行の中にあるダイアログの`mutate`に渡した完了の通知（`onSuccess`）が呼ばれず、完了の表示が出ない（例：「使用中」で絞り込んでアーカイブすると、取り直しで行が消える。計画レビュー1回目の指摘）。そこで、アーカイブ・復元のダイアログと対象（ID・名前・版）をページの状態に持ち、表の外に描画する。行の「⋯」は`onSelect`で選んだ操作をページへ知らせるだけにする（S-05は`onSelect`を渡さないので、メニューの中でダイアログを開き、アーカイブ後は一覧へ移る143-aの動きのまま）。編集のダイアログは、メニューの中で開く（完了の文はメニューの下に出る）
- **完了の表示**：**一覧などの取り直しが終わってから出す**（既存のS-05と同じ順。計画レビュー2回目の決定。取り直しを待たずに出す案はコードレビュー1回目で指摘されたが、採用していない。C-183 (b)）。アーカイブ・復元の成功で、ページの上に「チャンネル「（名前）」をアーカイブしました」「チャンネル「（名前）」を復元しました」を出す（ページの状態に持つ）。チャンネルの詳細へは移らない。完了せずに閉じたとき（409・404の後を含む）は、一覧を取り直す
- **409・404**：ダイアログに143-aの文（`describeManageError`）を出す
- **編集の「最新の内容を読み込む」**：S-39では、管理者用の1件（EP-2-43）で読み直す（`AdminChannelTable`が`ChannelManageMenu`の`loadLatest`に渡す）。S-05は詳細（EP-2-06）のまま
- **4つの状態**：読み込み中「読み込み中です」／エラー（`describeError`の文と「再読み込み」）／データなし（S-39「該当するチャンネルはありません」、S-38「アーカイブしたチャンネルはありません」）／データあり。「さらに読み込む」で次のページ
- **#290の直し**：編集のダイアログで、「最新の内容を読み込む」の応答を待つ間は、名前・説明の欄と「保存」を無効にする（応答で入力が上書きされて失われないように）。応答の後に最新の内容を入れて有効に戻し、フォーカスを名前の欄（名前を変えられないときは説明の欄）へ戻す。失敗したら入力は保ったまま有効に戻る
- 画面の文言（テストに定めがなかった文は、実装のとおり。C-181 (8)と同じ扱い）：

| 場所 | 文言 |
| --- | --- |
| S-39の見出し・欄・ボタン | 「チャンネル管理」、欄「名前で検索」「状態」、ボタン「検索」。状態の選択肢「すべて」「使用中」「アーカイブ中」。名前の誤り「名前は1〜55文字で入力してください」 |
| S-39の列 | 「名前」「種類」「公開／非公開」「部署」「状態」「参加者数」「操作」 |
| S-38の見出し・列 | 「アーカイブ」、小見出し「アーカイブしたチャンネル」、列「名前」「部署」「アーカイブした人」「日時」「理由」「操作」、ボタン「復元」、理由なし「（なし）」 |
| メニューの項目（S-39・S-38で増えたもの） | 「復元」（アーカイブ中のチャンネル） |
| 完了 | 「チャンネル「（名前）」をアーカイブしました」「チャンネル「（名前）」を復元しました」 |
| 状態 | 「読み込み中です」「該当するチャンネルはありません」「アーカイブしたチャンネルはありません」「再読み込み」「さらに読み込む」 |

### キャッシュ（フロントエンド）

- 一覧のキーは`["channels","admin",利用者のID,絞り込み]`と`["channels","archived",利用者のID]`。**利用者のIDをキーに入れ**、IDが確かめられる前は取得しない。S-39の絞り込みを変えたときの前のデータ（`placeholderData`）は、**前のキーの利用者のIDが同じときだけ**残す（利用者が替わったとき、前の利用者の一覧を一度も描画しない。`useReviewCaseRequests`と同じ形）。既存の`channelKeys`の`list`・`detail`には利用者のIDを足していない（既存の設計の変更になるため）
- **C-181 (9)の見直し（C-183）**：`useArchiveChannel`・`useRestoreChannel`の成功で、`channelKeys.all`（アーカイブは対象の詳細を除く。既存）に加えて、`unreadKeys.all`・`threadKeys.all`・`notificationKeys.all`を取り直す。復元したチャンネルが、再読み込みなしでサイドバー・未読・スレッド・通知に戻る。名前・説明の変更は、既存のまま`channelKeys.all`だけ。各機能の`index.ts`でキーを公開し、機能の境界の検査（`npm run deps:check`）で循環のないことを確かめる
- 管理の操作（143-aのフック）は`channelKeys.all`を取り直すので、S-39・S-38の一覧も一緒に取り直される
- **方針：サーバーの状態のキーだけでなく、ページの中に持った状態（開いているダイアログの対象・完了の通知・絞り込みの入力）も、利用者ごとに作り直す**。`ChannelAdminRoute`が利用者のIDを`key`にしてページを描画するので、利用者が替わると、前の利用者のダイアログ・完了の文・入力は残らない（コードレビュー1回目の重大への対応。C-183 (a)）

### 同時の操作（143-b）

| 競合 | 結果 |
| --- | --- |
| 一覧を読んだ後に、ほかの人が編集・アーカイブ・復元した | 画面の操作は143-aのAPIが版の不一致で409。ダイアログに文を出し、閉じたら一覧を取り直す |
| 取得と同時に、オーナーの割り当てが外れた・無効化された | 行を読むSQLの条件で、その時点で範囲外の行は出ない。0件なら読み直して403 |
| 部署の異動・オーナーの交代と同時 | その時点の割り当てで範囲が決まる |
| S-38で2人が同時に復元 | 後の要求は143-aのAPIが409「この項目はすでに処理されています」 |

### 既知の差（143-b）

- 種類の一覧（通常・部署の専用・お知らせ専用・全社連絡）は、バックエンドの`channel-admin.repository.ts`（行の検査の`ADMIN_CHANNEL_ROW_PURPOSES`）と`admin-channels.ts`（`ADMIN_CHANNEL_PURPOSES`。OpenAPIの番人が突き合わせる）に別々に書いている。フロントエンドも`channel-api.ts`のスキーマと`labels.ts`に持つ（役割が違うため共通化していない）。コードの重複が残っている箇所で、後の整理の候補
- 日本時間の日時の書式`formatJstDateTime`（`YYYY-MM-DD HH:mm`）は`features/channels/labels.ts`に持った。監査ログの画面は、別に`AuditLogsPage.tsx`の`formatJst`（秒まで）を持っており、共通の関数にはまとめていない
- S-39の表の枠（`ResponsiveTable`）は、S-39・S-38で共用するが、監査ログの画面（`AuditLogsPage.tsx`）の表とは共通化していない
- 閲覧するセッションの有効性までは、一覧のSQLに入れていない（認証の時点で確かめ済み。読み取りだけで記録を書かないため、監査ログの閲覧〔C-180〕ほど厳密にしていない）。求められたら`viewerStillAllowed`と同じ形で足す
- `/api/auth/session`の応答に必須の項目は足していない（`permissions`の値が増えただけ）ので、本番形のE2Eの応答の見本は変えていない

### 主な入出力（143-b）

| 処理 | 入力 | 出力 |
| --- | --- | --- |
| `createChannelAdminService().assertCanOpen` | 操作者、権限（`perm.channel.edit`か`perm.channel.delete`） | なし。持たなければ403（`authorize`が拒否を記録する） |
| `.list` | 操作者、`q?`・`state`・`limit`・`cursor?` | `AdminChannel`のページ（`items`・`nextCursor`）。0件で資格を失っていれば403 |
| `.get` | 操作者、ルームID | `AdminChannel`。範囲外・存在しない・案件専用は404（資格を失っていれば403） |
| `.listArchived` | 操作者、`limit`・`cursor?` | `ArchivedItem`のページ |
| `createChannelAdminRepository().listManageable`・`findManageable`・`listArchived` | 操作者のID、条件・ルームID | 行（`AdminChannelRow`）のページ／1行か`null` |
| `canInAnyScope(repository, userId, permission)` | 利用者のID、権限 | 真偽（会社の範囲か、いずれかの部署の範囲で持つか） |
| `canManageAnyChannel(env, userId, permission)` | 同上 | 真偽（セッションの`permissions`用） |

### 143-bのテストの場所

- DB結合：`backend/src/db/channel-admin.repository.db.test.ts`（見える範囲の全組、その時点の資格、状態、名前の検索〔部署から作った全角・大文字の名前、`%`・`_`・`\`、55文字の日本語、範囲外〕、並びとカーソル〔101件超・改ざん〕、100を超える部署、`memberCount`、アーカイブの一覧、1件）
- Service：`backend/src/services/channel-admin.service.test.ts`（`assertCanOpen`、0件の読み直し、1件の404、`manage`・`canRestore`）、`backend/src/services/authorizer.any-scope.test.ts`（`canInAnyScope`・`canManageAnyChannel`）
- route：`backend/src/routes/admin-channels.test.ts`・`admin-deleted-items.test.ts`（認可が検証より先、同じ403・404、422、応答の形、`no-store`、401）、`backend/src/routes/auth.test.ts`（セッションの`permissions`）、`backend/src/openapi.test.ts`（3操作・enumの番人）
- フロントエンド（ページを描画するため`frontend/src/pages/`か`frontend/src/`の直下に置く）：`frontend/src/pages/ChannelManagePage.test.tsx`・`ArchivePage.test.tsx`（表示・絞り込み・メニュー・完了の表示・4つの状態）、`frontend/src/channel-admin.session-switch.test.tsx`（利用者の切り替え）、`frontend/src/channel-admin-routes.test.tsx`（ガード）、`frontend/src/channel-manage.test.tsx`（#290、メニューの復元の項目・`loadLatest`、キャッシュの取り直し、S-05の回帰）、`frontend/src/features/app-shell/navigation.channel-management.test.tsx`（入口）。MSWの部品は`frontend/src/test/channel-admin-handlers.ts`
- 既存のテストの変更：まとまりの名前（`audit-logs-route.test.tsx`・`navigation.audit-logs.test.tsx`・`SidebarNav.session.test.tsx`・`e2e/audit-logs.spec.ts`）、セッションの`permissions`の完全一致（`auth.test.ts`）
- E2E：`e2e/channel-management.spec.ts`（[e2e.md](../testing/e2e.md)）。シードは`e2e/seeds/channel-management.sql`、後始末は`channel-management-cleanup.sql`

## API契約

詳細な形はOpenAPI（`docs/api/openapi.json`）と[api-draft.md](../requirements/api-draft.md)のEP-2-04〜06に従う。

| 操作 | 契約 |
| --- | --- |
| 一覧（EP-2-04） | `GET /api/channels`。`departmentId?`・`joined?`・`limit`・`cursor`。200で`items`（`id`・`roomId`・`name`・`visibility`・`departmentId`・`departmentName`・`joined`）と`nextCursor`。401／404（存在しない部署）／422 |
| 詳細（EP-2-06） | `GET /api/channels/{channelId}`。200で`id`・`roomId`・`name`・`description`・`visibility`・`departmentId`・`joined`・`canPost`・`isCaseChannel`。参加者にだけ`memberCount`・`members`（`id`・`displayName`）を足す。**#201で`canPost`を足した**（既存の項目は変えていない）。401／404【Issue #134で、`readOnly`（チャンネルの部署が無効で読み取り専用。部署のない会社直属は偽）を足した。画面の編集・削除のボタンの表示に使う。投稿の権限`canPost`とは別。元の記述は残す】【Issue #148（148-A）で、`isCaseChannel`を実値（案件専用チャンネルなら真）にし、必須の`caseId`（案件専用チャンネルならその案件のID、それ以外は`null`）を足した。案件専用チャンネルは非公開なので、200になるのは有効な参加者だけで、その参加者にも`perm.case.view`を求める（403）。非参加者は404のまま。画面は`caseId`があれば案件の画面`/cases/:caseId`へ置き換えて移る。[cases.md](cases.md)の「148-A の設計」】 |
| 詳細への追記（#143） | 詳細（EP-2-06）の応答に、必須の項目として`version`（管理の操作が送る版）と`manage`（`canRename`・`canEditDescription`・`canArchive`。表示用）を足した（C-181 (3)）。既存の項目は変えていない |
| 変更・アーカイブ・復元（EP-2-36〜38。#143） | `PATCH /api/channels/{channelId}`（本文`version`必須、`name?`・`description?`は少なくとも1つ）→ 200で`id`・`name`・`description`・`version`・`updatedAt`。`POST …/delete`（本文`version`・`reason?`）→ 200で`id`・`version`・`deletedAt`。`POST …/restore`（本文`version`）→ 200で`id`・`version`・`restoredAt`。401／403（FORBIDDEN・REAUTH_REQUIRED（delete・restore）・Origin）／404／409／422。判定の順は上の「チャンネルの管理」 |
| 管理者用の一覧・1件・アーカイブした一覧（EP-2-42・43・40。#143の143-b） | `GET /api/admin/channels`（`q`・`state`・`limit`・`cursor`）、`GET /api/admin/channels/{channelId}`、`GET /api/admin/deleted-items`（`type=channel`・`limit`・`cursor`）。401／403（どの範囲でも管理者でない）／404（1件。範囲外・存在しない・案件専用で同じ）／422。形は上の「API（143-b）」 |
| 参加（EP-2-05） | `POST /api/channels/{channelId}/join`。200で`channelId`・`roomId`・`joinedAt`。参加済みでも200（べき等）。401／403（Origin）／404 |
| 招待（EP-2-12。#135） | `POST /api/channels/{channelId}/invitations`。本文は`userId`だけ。201で`channelId`・`userId`・`joinedAt`（要件の案の`invitationId`・`status`は返さない。C-175）。401／403（FORBIDDEN・REAUTH_REQUIRED・Origin）／404／409／422。判定の順は上の「チャンネルへの招待」 |

## 権限

新しい権限IDは作らない。認証済みの有効な社員であれば、一覧・詳細・参加を呼べる。見てよい範囲はチャンネルごとに`channel-rules.ts`で判定し、画面で隠すことを認可の代わりにしない（ADR-0012）。

## 主な入出力

| 処理 | 入力 | 出力 |
| --- | --- | --- |
| `createChannelService().list` | 操作者、`limit`・`cursor`・`departmentId?`・`joined?` | カーソル方式のページ。存在しない部署は404 |
| `createChannelService().get` | 操作者、ルームID | `ChannelDetail`。見えなければ404 |
| `createChannelService().join` | 操作者、ルームID | `ChannelJoined`（`channelId`・`roomId`・`joinedAt`）。見えない・参加できない・確認後に変わったときは404 |
| `createChannelRepository().join` | ルームID、利用者ID、trace ID | 参加日時。参加の行が作られず既存の行もなければ`null` |
| `createChannelService(repository, roles?, deps)().invite`（#135） | 操作者（再認証の時刻を含む）、ルームID、相手の利用者ID。権限の判定は`deps.authorizer`（省略時は`roles`） | `ChannelInvited`（`channelId`・`userId`・`joinedAt`）。404・403・409・401は上の判定の順と0行の後の読み直しのとおり |
| `createChannelRepository().invite`・`findInvitee`・`isUserActive`（#135） | ルームID、招待者・相手の利用者ID、trace ID | 参加日時か`null`／相手の`isActive`・`joined`か`null`／招待者が有効か |
| `canInviteToChannel(channel, inviterIsMember)`（#135） | チャンネルの状態（`purpose`・部署が有効か）、招待者が参加中か | `allowed`・`not_found`・`not_member`・`case_channel`・`department_inactive` |
| `canViewChannel(channel, isMember)` / `canJoinChannel(channel)` | `visibility`・`deletedAt`（と参加中か） | 真偽 |

## テストの場所

- 純粋関数：`backend/src/lib/channel-rules.test.ts`（全組み合わせ）
- DB結合：`backend/src/db/channel.repository.db.test.ts`（一覧・参加・監査の順序）、`backend/src/db/company-general-backfill.db.test.ts`（0010・0011の補完・冪等・名前衝突・新規DB・固定IDの突き合わせ）、`backend/src/db/channels.schema.db.test.ts`（表の制約と一意インデックス）、`backend/src/db/account.repository.db.test.ts`・`account.repository.errors.db.test.ts`（アカウント発行での参加・失敗時に何も残らない）、`backend/src/db/setup.repository.db.test.ts`
- Service・route：`backend/src/services/channel.service.test.ts`、`backend/src/routes/channels.test.ts`・`channels.unit.test.ts`、`backend/src/routes/accounts.channels.test.ts`、`backend/src/services/account.service.test.ts`・`account.service.logging.test.ts`（503とログ）、`backend/src/openapi.test.ts`
- テスト部品：`backend/test/company-general-fixtures.ts`、`backend/test/role-fixtures.ts`、`frontend/src/test/channel-handlers.ts`
- フロントエンド：`frontend/src/features/channels/channels.components.test.tsx`、`frontend/src/pages/ChannelsPage.test.tsx`、`frontend/src/channels-route.test.tsx`、`frontend/src/features/app-shell/navigation.channels.test.ts`
- #201で足したテスト：`backend/src/routes/channels.can-post.test.ts`（`canPost`）、`frontend/src/features/channels/channel-detail.messages.test.tsx`（S-05の統合）
- #243で足したテスト：`frontend/src/features/channels/channel-detail.profile-card.test.tsx`（S-05の投稿者名からカードを開く入口とDMの操作）、`frontend/src/features/messages/messages.profile-card-opt-in.test.tsx`（入口を渡した画面だけで有効にする契約）、`e2e/messages-profile-card.spec.ts`（開閉・フォーカス・表示名の維持・本人のカードとDMへの遷移）。詳細は[messages.md](messages.md)の「テストの場所」
- E2E：`e2e/channels.spec.ts`（[e2e.md](../testing/e2e.md)）。シードは`e2e/seeds/channels.sql`・`channels-cleanup.sql`
- #135で足したテスト：`backend/src/lib/channel-rules.test.ts`（`canInviteToChannel`）、`backend/src/services/channel.service.invite.test.ts`（判定の順と0行の後の読み直し）、`backend/src/routes/channels.invite.test.ts`（HTTPの形・同じ404・再認証・監査）、`backend/src/db/channel.repository.invite.db.test.ts`（書き込みの条件・原子性・0行）、`backend/src/lib/notification-kinds.channel-invite.test.ts`、`frontend/src/features/channels/channel-invite.test.tsx`・`frontend/src/features/notifications/notification-views.channel-invite.test.ts`、`e2e/channel-invite.spec.ts`（シードは`e2e/seeds/channel-invite.sql`・`channel-invite-cleanup.sql`）

## 未実施・未決定として記録するもの

| 項目 | 状態 |
| --- | --- |
| 親#132の未実施の受け入れ条件（検索、申請で作るチャンネル、非公開の招待、未読など） | 親に残す。このIssueでは作っていない（**招待は後から#135で実装した**。**未読は後から#237で実装した**。[unread.md](unread.md)。お知らせ専用の投稿制限とメッセージは#201で実装。申請で作るチャンネルは#131で実装） |
| Q-9：0009で名前が衝突して専用チャンネルが作られなかった部署の扱い | 未決。このIssueでは何も作らない。デモの前に、`audit_logs`の`department.channel_backfill`と`channel.company_general_backfill`の`failure`の有無を確かめる |
| 全社連絡の退出 | APIを作っていない。全社連絡から外れる経路はない |
| レート制限（EP-2-04〜06） | 入れていない。上限がX-8で決まっていないため、別Issueで扱う（[project-rules.md](../project-rules.md)） |
| 本番のD1での0010・0011の適用 | **未実施**。ローカルの使い捨てD1でのリハーサル（0009まで適用 → 部署・有効2名・無効1名を投入 → 0010・0011を適用 → 再適用／名前衝突／新規DB）は実施済み。本番への適用は、利用者の承認が別途必要（[ADR-0022](../adr/0022-company-general-channel-seed-migration-exception.md)） |
| `DepartmentFilter`の選択肢 | 読み込み済みの一覧にある部署だけが選べる（上記） |
| 共通フォルダ（2-7） | #418で、管理の側（DB・API・S-32）を[channel-folders.md](channel-folders.md)に作った。社員の画面（S-09の絞り込み・サイドバー）は#419。チャンネルの物理削除（143-c）を作るときは、`channel_folder_items`の所属の行を先に消す（外部キーが連鎖しないため） |

## 関係するIssue・ADR

- Issue #200：本Issue。親Issue #132。#201（メッセージ。`channel.repository`・EP-2-06・S-05が重なる）が後続。#201で実装済み（[messages.md](messages.md)）
- [department-management.md](department-management.md)（#196。`rooms`・`channels`・`channel_members`の約束）、[accounts.md](accounts.md)（#199）
- [channel-requests.md](channel-requests.md)（#131）：通常のチャンネルは、申請の承認の時に初めて作られる（`rooms`→`channels`→`channel_members`を承認の`db.batch`で作る。承認待ちの間は`channels`に行がないため、このIssueの一覧・詳細・参加には出ない）。申請の名前の重複は、`channels.name_normalized`（アーカイブ済みを含む）と、承認待ちの申請が対象
- ADR-0006：ID・カーソル／ADR-0012：サーバー側で毎回認可する／ADR-0020：ミューテーション・E2Eの実行範囲
- [ADR-0022](../adr/0022-company-general-channel-seed-migration-exception.md)：全社連絡を補う手作成migrationの例外
- Issue #135（親 #132 の残りを含む。2-4 AC-2・AC-3、2-5 AC-1〜7。招待）：決定記録C-175
- Issue #143（チャンネルの管理とアーカイブ。最初の子・143-a。PR #287）：決定記録C-181。要件：2-6 AC-1・4・5・6、3-4 AC-5、EP-2-36〜38、S-05。ADR-0024（列の追加で作り直しが生成されたとき。今回は新しい表のため該当しない）
- Issue #143の143-b（S-39・S-38・入口の権限。#290を含む）：決定記録C-183。要件：2-6 AC-5①⑥・AC-6・AC-8、EP-2-40・42・43、S-38・S-39。ADR-0006（カーソル）・ADR-0020（セッションの応答を変えたため、E2Eは全件）
- Issue #148の148-A（案件のやり取り）：チャンネルの詳細（EP-2-06）の`isCaseChannel`を実値に、必須の`caseId`を足した（`findForViewer`が`cases`を外部結合して`caseId`・`caseStatus`を返す）。`/channels/:id`で案件専用チャンネルを開くと案件の画面へ移る。決定記録C-184。詳細は[cases.md](cases.md)の「148-A の設計」
- 要件：2-1 AC-16・17、0-1 AC-15、2-3 AC-1・2、S-09。決定記録C-94・C-95・C-163

## アーカイブしたチャンネルの物理削除（#498-a）

EP-2-39 は会社の範囲で `perm.deleted.purge` を持つ全体管理者が実行できる。認証と送信元の確認を経て、入力を検証する前に認可を確認する。再認証後、対象の有無、種類、削除中、アーカイブの有無、版を判定する。使用中で版が変わっていれば「復元されたため削除しませんでした」を返す。

`CHANNEL_PURGE_ENABLED` は既定で受付停止。認可の直後に設定を読み、停止中は 503 `SERVICE_UNAVAILABLE` と「チャンネルの物理削除の受け付けを一時停止しています」を返す。S-38 は `canPurge: false` を受けて「削除」を表示しない。確定済みの処理は設定にかかわらず再開する。[配布と切り戻しの手順](../operations/channel-purge-rollout.md)

| 状態 | `channels` の行 | `deleted_at` | `channel_purges` |
| --- | --- | --- | --- |
| 使用中 | あり | NULL | なし |
| アーカイブ中 | あり | 値あり | なし |
| 削除中 | あり | 値あり | 未完了 |
| 削除済み | なし | ― | 完了時刻あり |

`purgeMarkStatements` は一つの D1 バッチで前提を確かめ、確定時点の名前、投稿・返信・リアクション・添付の件数、理由の原文を監査に記録する。同じバッチで削除記録と非公開チャンネルの参加者の写しを作る。監査一覧 S-25 では理由を「理由あり」と表示する。

削除の記録の複合外部キーがチャンネル ID とアーカイブ時刻を参照する。参照中は旧版からもアーカイブ時刻を空にできない。チャンネルを消しても削除記録の `room_id` は残る。マイグレーションは表と索引を追加する。

### バックグラウンド処理

削除の確定は `202 { id, state: "deleting" }` で応答する。S-38 と S-39 は削除中の行を外す。管理者の復元・編集・アーカイブ・再削除は「削除中です」で拒否する。S-38 の `canPurge` は、一覧の取得と同じ問い合わせで読んだ会社範囲の削除権限を通常のチャンネルに適用する。S-38 は一覧を取り直す前に行と操作を外す。

S-38 で削除の確認を開いている間に、一覧の取得で対象の行または削除の資格が失われたと分かったら、確認と入力を捨て、送信前の再認証を中止する。

削除の要求が `FORBIDDEN` を返したら、`ArchivePage` は確認と入力を捨てて理由を案内し、`useArchivedChannels` はその利用者の一覧を `resetQueries` で初期化するため、開き直しや再接続の後も取得できた範囲だけを表示する。

S-05 を開いている途中で閲覧を拒否されたら、最初の描画からチャンネル全体の表示を外し、対象の詳細・メッセージ・スレッドと関連する取得を中止してキャッシュを破棄する。S-09 に移り、`ChannelAccessDeniedNotice` で「チャンネルが見つかりません」と案内する。この画面で実行したアーカイブが成功した場合は、一覧を取り直す間に閲覧を拒否されても、S-09 で「アーカイブしました」と案内する。移動時は案内の印だけを渡す。閲覧できるように戻った場合は、利用者がチャンネルや依頼を開き直せる（C-240 の 5・7 と 2026-12-10 の利用者決定）。

【2026-12-11 注記（#505-b・#498-b。上の段落は 498-a の時点の記録として残す）】上の「S-09 に移り、`ChannelAccessDeniedNotice` で「チャンネルが見つかりません」と案内する」は、今の動きではない。閲覧済みのチャンネルで通常の 403・404 を受けると、S-09 に移り「このチャンネルを表示できなくなったため、チャンネルの一覧に移りました」と案内する（#505-b。次々段落）。一度も中身を表示していないチャンネルは、移らずにその場で「チャンネルが見つかりません」を出す。削除を伝えてよい相手に `CHANNEL_DELETED` が返った場合は、移らずに「このチャンネルは削除されました」か「このチャンネルは削除済みです」を出す（下の「削除済みの見せ方（#498-b）」）。

S-05 の外枠の `useForgetDeletedChannel` は `QueryCache#subscribe` と `useSyncExternalStore` で詳細とメッセージ一覧の拒否を同期に受け、その最初の描画で中身を外す。アーカイブの再認証を待っている間に拒否されたら、`ChannelArchiveDialog` は画面から外れるときに再認証を中止し、アーカイブの要求は送られない。

【Issue #505（505-b）、C-240】閲覧済みのチャンネルで通常の 403・404 を受けると、上記の破棄に加えてスレッド一覧から部屋の行を除く。S-09 に履歴を置き換え、「このチャンネルを表示できなくなったため、チャンネルの一覧に移りました」と案内する。`CHANNEL_DELETED` の合図はこの移動の対象外で、自分でアーカイブした場合はアーカイブの完了案内を使う。初回の詳細 403・404 の案内は従来どおり。詳細の一時的な失敗では取得済みの名前・一覧・入力欄を保ち、詳細だけの「もう一度読み込む」を出す。

`runChannelPurge` は検索索引、未投稿添付、返信、親投稿、削除待ちの保存物の順に処理する。検索索引は `created_at, id` の順に読む。添付は R2 の削除の後に行を消す。保持期限の掃除が添付行を外す場合は、同じバッチで保存先を `attachment_storage_operations` に記録する。アップロードも R2 への保存前に同表に登録する。記録が残る間は完了を保留し、部屋の ID と残件数だけを warn ログに記録する。

毎日の添付掃除は、開始から24時間を過ぎた `uploading` の記録を古い順に処理する。添付行が存在するものは記録だけを外し、添付行がないものは `cleanup` に移す。各処理は1回最大100件。添付行への登録は、R2 の保存から戻った時点で同じ部屋と保存先の `uploading` 記録が残る場合だけ行う。

24時間は画面のアップロード上限10分に余裕を置いた運用上の期限。Workers は接続中の HTTP 要求に固定の実行時間上限を設けておらず、R2 の保存結果を確認できない場合は掃除の後でも保存が成功しうる。その保存物は DB からたどれない孤立ファイルになる。孤立ファイルの掃除は #514 で扱う。[Workers の実行時間](https://developers.cloudflare.com/workers/platform/limits/#duration) [R2 の保存と読み取りの順序](https://developers.cloudflare.com/r2/reference/consistency/#negative-reads-and-in-flight-writes)

要求後の続きは `waitUntil` に渡す。残りは毎日 18:17 UTC（日本時間 03:17）の Cron が再開する。D1 バッチの先頭で取得したリースの識別子と期限を確かめ、書き込みと解放は同じ識別子に限定する。Cron は未実行か前回の試行が古い部屋から進める。部屋ごとの失敗と既存ジョブの失敗を記録し、予算内で残りを処理してから失敗を返す。

ランナーのエラーは元の原因を `cause` に保持する。R2 のログにはエラー名とコードを記録する。D1 のログにはエラーの分類を記録し、Drizzle のクエリ例外が持つ SQL とパラメータは共通ロガーで伏せる。D1 から直接届くエラーの本文は出さない。

| 実行 | 予算 |
| --- | --- |
| 要求後 | 最大20秒、12段。1段あたり D1 呼び出しは最大3回 |
| Cron | 次の処理を始めるまで最大30秒、最大3部屋。1部屋10秒、最大8段 |
| リース | 120秒 |
| 1塊 | 検索索引500行、未投稿添付100件、メッセージ100件。R2 の1回の削除は最大1,000キー |

Workers Paid では、応答後の継続は最大30秒、Cron は最大15分、D1 は1回の起動で最大1,000問い合わせ。D1 バッチは全体で1問い合わせとして数える。既存ジョブは最大912問い合わせ（認証の掃除200、未投稿添付と保存記録の掃除104、削除済み添付の掃除506、アバターの掃除102）。チャンネル削除は一覧の1回と3部屋それぞれ最大27回（8段×3回、リースの取得・解放と保存記録の件数確認に各1回）の計82回以内に抑える。合計の上限は994回。時間の予算は次の塊を始める判断に使う。[Workers の上限](https://developers.cloudflare.com/workers/platform/limits/) [D1 の上限](https://developers.cloudflare.com/d1/platform/limits/) [R2 の API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)

未投稿添付の掃除は、同じ起動の D1 問い合わせの予算に収めるため、1日1回、期限を過ぎた未投稿添付の行を最大100件外し、削除待ちの R2 の実体を最大100件処理する。期限切れの行や未処理の保存物が残った場合は `attachment-cleanup` が info ログを出し、次回の Cron に持ち越す。

`purgeFinalStatements` はリース、対象のアーカイブ状態、未処理の削除対象がないことを確かめてから、既読・参加・共通フォルダの項目・アーカイブ記録・チャンネル・部屋を消す。チャンネルと部屋の両方が消えたことを同じバッチで確認し、完了通知と完了時刻を記録する。その時点で名前を再利用できる。過去の固定通知、整理スペースの登録、監査、作成申請の履歴、削除の記録と参加者の写しは残る。削除済みのリンクの表示は下の「削除済みの見せ方（#498-b）」。

部屋の既読位置は migration `0044` が追加する `read_positions_room_id_idx` で対象の部屋から読む。変更は索引の追加だけで、既読位置の行と記録の意味は従来どおり。

## 削除済みの見せ方（#498-b）

削除を確定した時点で戻せないので、利用者には削除中も削除済みと同じに見せる（管理の操作だけが「削除中です」）。表と migration の追加はない。

### 誰に伝えるか

`channel-purge.sql.ts` の `channelDeletedForViewerSql` が唯一の定義。閲覧者が有効で、削除の記録があり、公開チャンネルであるか、確定時の参加者の写し（`channel_purge_viewers`）に閲覧者がいる場合に真。非公開から削除の前に外された人と、存在しない部屋には、これまでどおりの応答を返し、存在を教えない（C-240 の 7）。

| 経路 | 伝える相手への応答 | ファイル |
| --- | --- | --- |
| 詳細（EP-2-06） | 404 `CHANNEL_DELETED`「このチャンネルは削除されました」 | `channel.service.ts` の `requireVisible`（読み取りの `get` と、S-05 メンバー一覧の `members` が伝える。書き込みの経路の 404 は変えない） |
| メッセージの一覧 | 同上 | `message.service.ts` の `requireRoomReadable`（`list` が伝える） |
| 通知の一覧・1件の既読 | `roomDeleted: true`（[通知の設計](notifications.md)） | `notification.repository.ts` の `archiveStatesFor` |
| 整理スペースの一覧 | `sourceStatus: "deleted"`（[整理スペースの設計](personal-space.md)） | `personal-item.sql.ts` の `personalTargetStatusSql` |

削除を伝える相手かどうかは、読めないと分かった後にだけ問い合わせる。

### 画面（S-05）

`useForgetDeletedChannel` が、詳細とメッセージ一覧のエラーから `lost`・`deleted-on-open`・`deleted-while-open` を見分ける。通常の拒否（`lost`）は messages の `useRoomReadDenial` と `forgetRoomMessages`（#505-b）で受け、削除はこのフックの購読で受ける（`useRoomReadDenial` は中身を一度も持たない拒否を返さないため）。`CHANNEL_DELETED` のときは中身の部品を外し、開いていた間なら「このチャンネルは削除されました」、開いた時点で削除されていたら「このチャンネルは削除済みです」と、チャンネル一覧へ戻る入口を出す。「開いていた間」かは、この画面で詳細かメッセージ一覧の取得に一度でも成功したかで判定する（前に開いたときのキャッシュは数えない）。詳細画面は開くたびに詳細を聞き直し（`useChannelDetail` の `refetchOnMount: "always"`）、この画面で応答が返るまでは、キャッシュが残っていても「読み込み中です」だけを出して名前・説明を描画しない。聞き直しが一時的に失敗した場合は、これまでどおり取得済みの分と「もう一度読み込む」を出す（C-240 の 2）。対象の部屋のキャッシュを捨て、未読・スレッド・通知・整理スペース・検索・チャンネルの一覧は、使っていないものを捨てて使っているものを取り直す。先に通常の 404 を受けた場合は、#505-b の権限を失ったときの扱い（中身を捨てて一覧へ移る）になる。

アーカイブ中のチャンネルを開けるようになるのは #499 なので、開いている間の切り替えは部品と API のテストで確かめる。実ブラウザでの確認は #499 または #500 で足す。#499 では、閲覧の条件（`canViewChannel`・`roomViewableBy`・検索）に「未完の削除がない」を足す。

【#499-a で反映】詳細とメッセージ一覧は読む側の関数を使い、未完了の削除を除く。書き込み・未読に使う使用中の条件は、削除中のチャンネルがアーカイブ状態にあるため、すでに削除中の行も除く。開いていたアーカイブの削除を E2E の E-3 で確かめる。

### テストの場所

`backend/src/db/channel-purge.viewer.db.test.ts`・`personal-item.channel-purge.db.test.ts`、`backend/src/routes/channels.deleted.test.ts`・`notifications.channel-purge.test.ts`・`personal-space.channel-purge.test.ts`、`backend/src/lib/error-handler.channel-deleted.test.ts`、`frontend/src/features/channels/channel-detail.deleted.test.tsx`、`frontend/src/features/notifications/notifications.channel-purge.test.tsx`、`e2e/channel-purge.spec.ts`。

## アーカイブ中のチャンネルを読む（#499-a）

アーカイブ中の公開チャンネルは有効な社員、非公開チャンネルは現在の参加者が読める。参加していない非公開チャンネルの詳細・本文・添付は管理者にも開示しない。管理権限は S-39 の名前・説明の変更や復元に使う。S-38 で非公開チャンネルの理由を見られるのは、行を管理できる人か参加者である（U-3 B。S-38 の全社員向けの範囲は #499-b）。

| 判定 | 経路 |
| --- | --- |
| `canReadChannel`（`channel-rules.ts`） | 詳細、メッセージと返信の一覧、管理操作の存在を開示できるか。削除中とアーカイブ中の案件専用を除く |
| `roomReadableBy` と `messageReadableBy`（`room-visibility.sql.ts`） | 本文、返信、添付・リアクション・メンション、検索の取得時点で有効な社員と部屋の資格を確認する。投稿済み添付の配信には `attachmentReadable` を使う |
| `canViewChannel` と `roomViewableBy` | 書き込み、未読、通知、通常の一覧に使用中の条件を適用する。未投稿の添付の配信も使用中の部屋のアップロード本人に限る |

`message.service.ts` の `requireRoomReadable` はメッセージ一覧と `change-request.service.ts` の部屋の印に使う。アーカイブ中の部屋の印は空になる。お知らせの変更依頼の作成・詳細と緊急削除の申請は `requireRoomVisible` を使い、アーカイブ中は 404 になる。既読・参加・招待・投稿・返信・添付・リアクションなどの書き込みも 404 とする（U-4 A）。整理スペースと通知は従来の案内を出す（U-5 A）。

`channel.repository.ts` の `findForViewer` は未完了の削除の有無を取得する。詳細には必須の `archived` を返し、アーカイブ中は `canPost` が偽になる。削除が確定すると本文・添付・検索から外れ、詳細とメッセージ一覧は伝えてよい相手に `CHANNEL_DELETED` を返す。開いたままの画面はメッセージの次回取得で本文を消し、「このチャンネルは削除されました」と一覧への入口を表示する。

詳細を読む文は、セッション解決後も閲覧者が有効で、対象の部屋を読めることを `roomReadableBy` で確かめる。参加者数と名簿は、読む資格と有効な参加を各文で確かめ、同じ batch で取得する。閲覧者本人を含むはずの数が 0 なら、名前・説明・名簿を返さず、削除を伝えてよい相手には `CHANNEL_DELETED`、ほかは通常の 404 を返す。

アーカイブ中に開いた S-05 は公開範囲に「（アーカイブ中）」を添え、参加または投稿欄の位置に「このチャンネルはアーカイブされています。読むことだけできます」と一度だけ表示する。編集・削除・リアクション・招待・整理スペースへの登録の操作を表示せず、部屋とスレッドの既読要求を送らない。スレッドの返信理由は `read_only` で「このチャンネルは読み取り専用のため、返信できません」と出す。親が削除済みなら `deleted_parent` が優先される。検索結果に状態の印は表示しない（U-6 A）。

通常のチャンネルの名前・説明は、自部署のオーナーと全体管理者がアーカイブ中にも編集できる。S-05 と S-39 は `channelManageActions` の結果で編集を表示する。編集・アーカイブ・復元の管理操作は、対象が無いか読めず管理もできないときに 404、読めるが管理権限が無いときに 403 とする。管理者の編集では、削除中・種類・版を `channel-manage.service.ts` と `channel-manage.sql.ts` で確認する。書き込み・前提の確認・監査は同じ条件を使い、アーカイブの日時と記録を保ったまま版を進める。名前の重複や削除・復元との競合は 409 になる。

開いている使用中のチャンネルが別の人にアーカイブされた場合、詳細の再取得までは入力欄が残る。書き込みは 404 で拒否され、画面の即時切り替えと下書きの扱いは #500 で実装する。【Issue #500・C-244 により実装した。下の「開いている画面を読むだけに切り替える（#500）」。元の記述は残す】

DB と HTTP の認可は `room-visibility.readable.db.test.ts`・`channels.archive-read.test.ts`・`search.repository.archived.db.test.ts`、編集は `channels.archive-manage.test.ts`・`channel-manage.archived.db.test.ts` で確かめる。画面は `channel-detail.archived.test.tsx`、検索からの遷移・管理者の編集・削除の切り替えは `e2e/channel-archive-read.spec.ts` で確かめる。

## 開いている画面を読むだけに切り替える（#500）

開いている S-05 は、2秒ごとのメッセージの取得の応答に `archived: true` が付いたら、詳細の取得を待たずに読むだけへ切り替える（C-244）。詳細の取り直しは正常時は1回で、失敗や古い応答のときは、アーカイブを含む応答が届くまで重ねずに続ける。

| 順 | 処理 | 場所 |
| --- | --- | --- |
| 1 | EP-1-01 の応答に、アーカイブ中だけ `archived: true` を付ける | `message.service.ts` の `list` |
| 2 | 取得に成功した応答が `archived` なら知らせる。取り足しは受けたページごとに知らせ、後のページの保留や失敗で遅らせない | `useRoomMessages.ts`（`onRoomArchived`）・`useThreadReplies.ts`（`onArchived`） |
| 3 | 確かめた事実を `archiveSeen` に保ち、詳細を取り直す。新着が描かれる前に反映する（`flushSync`） | `ChannelDetailView.tsx` の `ChannelRoomQueries` |
| 4 | 表示する詳細を `archived`・`canPost: false` として扱う。本体の案内・入力欄・既読の送信・編集とリアクションが従う | `ChannelDetailView.tsx` |
| 5 | スレッドの返信の取得が先に `archived` を伝えた場合も、本体を閉じる | `ThreadReplies.tsx` → `ThreadPane.tsx` → `ThreadLayout.tsx` |

- この画面の成功応答で読めた詳細が `archived` の場合も、`archiveSeen` に入れる（前に開いたときの詳細は数えない）
- 端末の下書きを出す本体の入力欄は、この画面の成功応答で詳細を読めるまで作らない（`ChannelDetailView.tsx` の `confirmed`）。開き直した直後の詳細が失敗したときに、前の詳細の参加の状態で下書きを出さないため。読めた後の一時的な失敗では保つ
- `archiveSeen` は詳細のキャッシュとは別に持つ。詳細の取り直しの失敗や、遅れて届いた使用中の応答で書き込みを再開させないため。この画面を開き直すまで保つ（開いている間の復元は反映しない）
- 閲覧の拒否（404）と削除中は、これまでの流れ（中身を捨てて一覧へ）が優先する
- 入力欄は作り直さず `locked` にする（`MessageComposer.tsx`）。送る手段を出さず、書きかけを `LockedDraft.tsx` の読み取り専用の欄に残す。送信の途中で切り替わっても同じ部品が結果を受け、失敗を知らせる（送り直さない）。投稿の要求を出す前の送信（添付のアップロード中・通信の復帰待ち）は切り替えと同時に打ち切り、次の添付と投稿を出さない。出した後の投稿は結果を受ける。404 は「アーカイブされたため送信できませんでした」と知らせる
- 端末の下書きは消さない。アーカイブ中のチャンネルを開き直した参加者には、下書きがあれば同じ欄に出す
- 部署の無効化だけの読み取り専用（154-a）では、欄を出さない。アーカイブと重なる場合はアーカイブの案内を優先する
- 保留している既読の再送は、`useReadPositionSender` の `enabled` が偽の間は行わない
- 詳細を取り直すかは、通知を受けた時点の状態（この画面の成功応答でアーカイブの詳細を読めたか）で決める。取り足しは開始時の関数を持ち続けるため
- 詳細の取得の成功（初回を含む）は、`QueryCache` の購読で受け取り、アーカイブ中だったことを記録して、描き直しを待たずに反映する（`ChannelDetailView.tsx` の `ChannelDetailQueries` の `archivedFetched`）。描画の後の effect だけだと、描き直しまでの間に待っていた書き込みが送られる
- 読むだけへの確定・書き込みの中止・詳細を取り直すかの判断は、この記録と、一覧・返信の印だけに従う。詳細のキャッシュに手で書き込んだ `archived` は使わない。詳細の取得が失敗して読めていない間の表示も同じで、前の画面で実際に取得した `archived`（`lastFetchedArchived`。画面の寿命とは別に、キャッシュごとの購読で記録する。編集の「最新の内容を読み込む」の取得は画面を離れた後も続くため）がアーカイブ中のときだけ、その値で表示する。キャッシュの `archived` そのものは表示に使わない
- スレッドの返信の印は、親の部屋が開いている部屋と一致する応答だけを使う（別の部屋のスレッドを URL で開いた場合に、この部屋を読むだけにしない）

### 待っている書き込みを止める

切り替えの時点でまだ送っていない要求（再認証・通信の復帰・前の操作の完了・添付の完了を待つもの）は、送らない。送った後の要求は結果を受ける。

- `ChannelRoomQueries` が画面ごとの中止の合図を持ち、確かめた時点で中止する。`WriteStopContext`（`lib/write-stop.ts`）で配る。合図を配らない画面（案件・DM・スレッド一覧）の動きは変わらない
- 各フックは送る直前に合図を確かめ、再認証を待つ操作は合図を `withReauth` に渡す。対象は投稿・返信・添付、本文・返信・添付の削除、編集、リアクション、部屋とスレッドの既読、招待、参加、アーカイブ、整理スペースへの登録
- 開いている招待のダイアログは閉じる
- 名前・説明の編集は、アーカイブ中も許可される操作なので止めない
- お知らせの削除・変更の依頼・緊急削除の依頼は、通信の復帰を待たずにその場で送る（直接の削除の再認証は、部品が外れるときに中止する）

書き込みが 404 のとき、「チャンネルが見つかりません」が出てから読むだけに変わるまでの時間は、次の閲覧できる一覧でアーカイブを確かめるまでである（取得の間隔、取り足しのページ数、通信の時間、非表示のタブが影響する）。

確かめ方：`messages.archived-flag.test.ts`、`channel-detail.archive-while-open.test.tsx`、`channel-detail.archive-writes.test.tsx`、`threads.archive-while-open.test.tsx`、`MessageComposer.locked.test.tsx`、`message-api.archived.test.ts`、`e2e/channel-archive-open.spec.ts`。

## S-38 を社員みんなに（#499-b）

ログイン済みの社員はサイドバーとドロワーの「アーカイブ」または `/archive` から S-38 を開ける。`ArchiveRoute` は利用者の ID を確認し、その ID で `ArchivePage` を作り直す。

EP-2-40 は `GET /api/admin/deleted-items` を使う（C-242）。認証、クエリの検証、一覧の取得の順に進み、見られる行がなければ空の 200 を返す。`channel-admin.repository.ts` はアーカイブ中のチャンネルから削除中と案件専用を除き、`channelManagerSql` で管理できる行か `roomReadableBy` で読める行に取得範囲を絞る。部署のオーナーは管理できる自部署の行に加え、他部署や会社直属で読める行も見られる。

| 項目 | 判定と画面の表示 |
| --- | --- |
| `canOpen` | 読める行の名前を S-05 へのリンクにする。管理だけできる行は名前を文字で表示する |
| `reasonVisible`・`reason` | 行を管理できる人と現在の参加者に理由を返す。理由を表示できる行で未入力なら「（なし）」、理由を表示できない行には「―」を出す。理由を返せない行では SQL が `null` を選ぶ |
| `canRestore`・`canPurge` | 管理できる行で操作ごとの資格を満たす場合だけ、対応するボタンを表示する。削除は会社範囲の権限があり、受付が有効な通常のチャンネルに限る。各操作の API でも資格を確認する |

一覧はアーカイブ日時と部屋 ID の降順。SQL で絞った行にだけページの上限を適用し、返した最後の行から `nextCursor` を作る。カーソルを指定した場合も同じ資格を確認し、総件数は返さない。

`useArchivedChannels` は利用者ごとにキャッシュを持ち、開き直すたびに取得する。`ArchivePage` は、この画面での取得に成功してから行を表示する。読み込みの失敗時は行を外して「再読み込み」を出す（C-240）。「再読み込み」は `reloadFromFirstPage` で旧いページと処理中の取得を捨て、先頭から今の資格で取り直す（失敗した追加のページだけを取り直さない）。開いた復元の確認は、最新の行が無いか `canRestore` が偽なら閉じ、送る前の再認証も中止する。取り直しで捨てた一覧の GET は `signal` で通信も中止し、遅れた 401 を共通の処理が受けないようにする。一覧の取得に失敗している間は、旧い行を復元・物理削除の確認の資格に使わない（開いた確認と入力は閉じ、再認証を中止する）。復元を送った後は応答が出るまで閉じず、API が 403 `FORBIDDEN` か 404 で拒否したら閉じて一覧を先頭から取り直す。送った後に資格を確かめられなくなった（一覧の失敗、または受け付けの前に行が消える）場合は、確認の名前と操作を消して結果だけを待ち、行が戻っても名前を戻さず、成否を名前なしで知らせる。復元の成功の後も、確認の対象の行が一覧に無い間は名前を出さない。完了の文は、受け付けの前に資格を失っていず、一覧の失敗も無い場合に限り、`useConfirmedChannelName` が EP-2-43 で今も管理できると確かめてから、返った名前を出す（確かめている間と取り直している間、失敗は名前なし）。一覧を読めない間は確かめをやめて名前を外し、一覧が読めるようになってから確かめ直す。一覧の失敗は `useArchivedChannels` が QueryCache の出来事で数える（`listFailures`。失敗と回復が同じ描画にまとまっても数える）。回数が変わると別の確かめになり、前の結果は使わない。削除の完了の文の名前も、受け付けの後に一覧が一度でも失敗したら出さない。どの知らせにもチャンネルの名前を含めない（今も見えると確かめた完了の文を除く）。物理削除の確認も、送る前に資格を確かめられなくなれば閉じて再認証を中止する。削除を送った後は閉じず（POST を中断しない）、名前と理由の欄を外して結果を待ち、結果が出るまで同じ画面で削除を開き直さない。一覧の失敗や対象の消失があった後の 202・拒否・失敗は、名前を含めずに知らせる。復元と削除のどちらも、失敗の応答を受けた時点で一覧の失敗や対象の消失がキャッシュにあれば、画面に届く前でも確認に文を出さず、ページに失敗を知らせる（判定は `hooks/loss-watch.ts`）。一覧が失敗している間は、202 を受けてもキャッシュを書き換えない。セッションは互換性のため `perm.channel.delete` を返す。アーカイブ一覧の入口はログイン中の利用者の ID で開ける。

`channel-admin.archive-scope.db.test.ts` が範囲・理由・ページ送りを、`admin-deleted-items.everyone.test.ts` が HTTP の契約を確かめる。画面側は `ArchivePage.everyone.test.tsx`・`ArchivePage.access-loss.test.tsx`・`archive-route.everyone.test.tsx`・`channel-admin.session-switch.test.tsx`、ブラウザの経路は `e2e/channel-archive-read.spec.ts` の E-4 で検証する。

## S-39 の管理中の資格喪失（#506 の 506-a）

共通の守りは [management-access.md](management-access.md)。

- `ChannelAdminAccessGuard`：画面全体の喪失。一覧（`useAdminChannels`）の `403 FORBIDDEN` も同じ扱い
- `useAdminChannelCheck`：アーカイブ・復元・編集の書き込みが `403`・`404` になったら、セッションを確かめてから1件の取得（EP-2-43）で対象を確かめる。`404` ならその対象だけを閉じる
- `useMissingChannelWatch`：ダイアログの対象や完了の文のチャンネルの行が、取り直した一覧から消えたら、1回だけ確かめる
- S-39 から開くダイアログには、守りの中止の合図と書き込みの印（`meta`）を渡す。S-05・S-38 からは渡さないので、動きは変わらない

## アーカイブの確認の書き込み中の人数（Issue #501 の確認画面。C-239）

確認画面（`ChannelArchiveDialog`）が、書き込み中の人数を受け取り、操作する人に「待つ」「そのまま進む」を選ばせる部分。人数を数える仕組みは、サーバー側の記録と取得（下の「書き込み中の人数（#501 PR-B1）」。C-249、[ADR-0052](../adr/0052-record-composers-with-short-lived-rows.md)）で決まり、両入口は #501 C1-確認でその人数の取得（EP-2-48）につないだ（下の「両入口の接続」）。各画面からの書き込み中の報告（EP-2-47。C1-報告）と、書き込み中の人への呼びかけ（C2）は、まだ作っていない。報告がない間は人数がいつも0人になるため、画面は「アーカイブ」だけの従来とほぼ同じになる（「0人」の文は出さない）。

### 両入口の接続（#501 C1-確認）

S-05 の「⋯」（`ChannelManageMenu`）と S-39（`pages/ChannelManagePage.tsx`）は、`ChannelArchiveDialog` を直接ではなく、`components/ConnectedChannelArchiveDialog.tsx` で開く（`features/channels/index.ts` から公開）。`ChannelArchiveDialog` は、人数を渡さずに直接使う従来の形のままにしてある。

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/composer-presence/api/presence-api.ts`・`index.ts` | 人数の取得 `fetchComposerCount`（`GET /api/channels/:channelId/composers`、`readFailureMode: "immediate"`、応答は余計な項目を許さない `{ count }`（非負の整数）だけ）と、人数のキー `composerPresenceKeys`。この機能はチャンネル・投稿・スレッドに依存しない（依存の向きは channels → composer-presence。公開口は `index.ts`） |
| `frontend/src/features/channels/hooks/useArchiveComposers.ts` | 開いた回の取得と、確定1回ごとの状態（下の「確定1回ごとの状態」）。`composers`（描画用）・`subscribe`（購読）・`retry`（やり直し）・`begin`（確定を押した）・`beforeSend`（送る直前の確認）・`resume`（送る処理の失敗の後に通常の取得へ戻す）を返す |
| `frontend/src/features/channels/components/ConnectedChannelArchiveDialog.tsx` | 利用者・チャンネルごとに部品を作り直し（`key`）、上のフックの戻り値を確認画面の `composers`・`subscribeComposers`・`onRetryComposers`・`onConfirmStart`・`beforeSend`・`commitSend`・`onSendFailed` に渡す。取得の拒否（開いた直後・送る直前のどちらでも、拒否1回につき1回）を `forbidden`（403 `FORBIDDEN`・404）と `conflict`（409 `CONFLICT`）に分けて入口へ渡す（`onComposersDenied`） |
| `hooks/useManageChannel.ts` の `useArchiveChannel` | 再認証（有効期間内の省略を含む）の後、`onSend` の直前に任意の `beforeSend(signal)` を待つ。待った直後に、読むだけへの切り替え（`writeStop`。`WriteStoppedError`）と中止の合図を確かめ、その後は別の待ちを入れずに `onSend` → 送信。`beforeSend` を待ち終えてからこの続きが動くまでには、ほかの処理が入りうる（約束の続きの順番待ち）ため、最後の確かめは `onSend` の中（確認画面の `commitSend`）で行う。今回の再修正（コードレビュー2回目の指摘の直し）では、このファイルは変えず、既存の `onSend` を使った |

取得の進み方（`useArchiveComposers`）：

- 開いた時（描画した時）に1回、以後2秒ごと、タブが裏から表に戻った時（`visibilitychange`。周期を待たずに1件）、「もう一度読み込む」を押した時。どれも同じ入口を通し、同時に1件まで。前の要求が決着していなければその回は飛ばし、遅れた分をまとめて送らない。閉じたら（外したら）取らず、走っている要求は TanStack Query の取り消しで止める
- 結果は TanStack Query に置く（`enabled: false` で自動の取得をせず、`retry: false`・`gcTime: 0`・`networkMode: "always"`）。キーに利用者・チャンネル・開いた回の番号を入れ、同じ QueryClient でも閉じた回の結果を開き直した回に使わない。取得中は発行済みの番号だけを渡し、失敗の後に残った前の成功を新しい結果として渡さない
- 要求の番号は、実際に送る直前に1から振る。発行（`loading` と `issuedSeq`）と結果を、描画を待たずに購読へ同期に知らせる（結果は描画に反映する前）。購読を始めた時点でも、その時の状態を1回知らせる
- 形の違う応答（`ZodError`）は `error`（0人にしない）。待っても直らない応答（形の違う応答と、要求そのものの拒否の 403 `FORBIDDEN_ORIGIN`・422）は、1回の応答につき1回だけブラウザの標準の報告（`reportError`）に渡す（計画書 88行）。要求の拒否は状態と code だけの文で記録し、本文は記録しない。資格の確かめ（入口）には渡さない。記録は `useArchiveComposers.ts` で行い、`presence-api.ts` では行わない。通信の失敗・5xx・資格の拒否・中止は記録せず、通信の失敗と 5xx は今までどおり次の周期で取り直す
- 403 `FORBIDDEN`・404・409 `CONFLICT` は取得をやめ、入口へ1回渡す（開いた直後・再認証を待つ間・送る直前のどれで受けても同じ入口へ、拒否1回につき1回）。401・409 `SESSION_USER_MISMATCH` も取得をやめ、後始末は共通の処理（`api-client.ts` の登録先）に任せる。利用者が分からない間は取らない
- 取得をやめるか（`halted`）は、最後に決着した応答で決める。上の待っても直らない応答・拒否・本人の喪失の後は、周期でも再表示でも取らず、「もう一度読み込む」と送る直前の確認だけが取る。その後に正しい応答を得れば（送る直前の確認の応答を含む）止める理由は解け、送信が失敗して確認画面に戻った後は2秒ごとの取得に戻る。最後の応答そのものが形の違うもの（など）なら、送信が失敗しても押すまで取らない（やり直しの応答も形が違えば、また1回記録して止まる）
- 文書を保護している間（下の「確定1回ごとの状態」）は取らない。保護中・セッションが替わった後に届いた応答は、結果として反映しない（購読にも描画にも渡さない）。描画には、その要求の前に反映した最後の結果を渡し（`DiscardedCountError`）、「取得中」のまま残さない。復元の確認が済んで保護が外れたら、止める理由（`halted`）がなければ通常の取得を戻す。止める理由がある（前の応答が形の違うものなど）ときは自動では取らず、「もう一度読み込む」を押せば1件取る（コードレビュー2回目の重大2）
- 開発時の二重の登録（`StrictMode` の登録 → 解除 → 再登録）で、前の登録の要求が取り消されて残っていれば、その決着の後に、まだ何も得ていない場合だけすぐ取る（周期まで遅らせない。要求は重ねない）

確定1回ごとの状態（`useArchiveComposers.ts` の `Confirmation`。コードレビュー1回目の重大1〜3、2回目の重大1）：

- 確定を押した時（`choice.begin` が通った後、再認証の前）に、確認画面が `onConfirmStart`（`begin`）を押した回の中止の合図を鍵として呼び、その時のセッション（`captureSession`）を控える。控えは送信を呼ぶ瞬間（`commit`）まで残す。対象と開いた回は、部品（取得の進み方）が利用者・チャンネル・開いた回ごとに1つなので、その部品が持つ確定であることで決まる。`begin` を呼ばない呼び出し（フックを直接使う場合）は、`beforeSend` を始めた時から確定の間とする
- 失効させる出来事：どの要求の応答でも、拒否（403 `FORBIDDEN`・404・409 `CONFLICT`）と本人の食い違い（401・409 `SESSION_USER_MISMATCH`）を受けたら、その ApiError を理由に残す。復元の確認に入った（`subscribePageRestoreState` の知らせ）、閉じた（外した）ときは中止を理由に残す。最初の理由だけを残す
- 確かめは1つ（`checkLive`）。中止の合図（再認証の取り消し、画面を閉じた・移った、S-39 の対象の喪失、読むだけへの切り替え、入力の再開による失効は、どれも確定の `AbortController` を中止する）・閉じた・セッションが替わった（`isSameSession`。同じ利用者 ID の再ログインを含む）・文書の保護のどれかなら失効させ、その理由を投げる。失効した確定は、同じ本人や状態に戻っても生き返らない
- 確かめを通る場所：(1) 送る直前の確認で、走っている要求を待った後、(2) 新しい人数の要求を出す前（(1) と同じ1回）、(3) その要求の応答を待った後（`beforeSend` の最後）、(4) 送信を呼ぶのと同じ同期の処理の中（確認画面の `onSend` → `commitSend` → フックの `commit`。この後、待たずに `archiveChannel` が `apiClient.post` を呼ぶ）。(3) の後、`beforeSend` を待っていた処理の続きが動くまでに、ほかの処理（セッションの交代・保護の開始など）が入りうるため、(4) で同じ `checkLive` をもう一度通す。外れたら送らず、完了の知らせも出さない。応答を反映する前は、要求ごとに出した時のセッションと保護を確かめ、外れた応答は反映しない（このため失効の理由を残さない応答も (3) で確かめる）
- 文書の保護（計画書 86行）は、既存の状態の取得と購読だけで判定する：復元の確認中（`getPageRestoreState()` が `idle` 以外。`access-loss/index.ts` から `getPageRestoreState`・`subscribePageRestoreState` を公開した）、資格の喪失による再読み込み待ち（`getAccessLossReloadState()` が `idle` 以外）、利用者の切り替え中（`isUserSwitchReloadRequested()`、または切り替えの待機で `getAccessLossReloadState()` が `waiting`・`reloading`）。再読み込み待ちと切り替えは、同じ利用者のまま `idle` に戻らない（取りやめは別の利用者になったときだけで、そのときは利用者ごとの `key` で部品が作り直される）ため、購読は持たず、上の確かめの場所で読む。復元の確認は `idle` に戻るため購読し、入った時点で失効させ、外れたら通常の取得を戻す。S-05 と S-39 は同じ部品を使うので、3つの保護の扱いは両入口で同じ
- 失効の後：確定は送らず、ApiError の理由（拒否・本人の食い違い）はそのまま、ほかは中止で `beforeSend`（または `commit`）が失敗する。次の人数の要求は出さない。確認画面の `onError` は `onSendFailed`（`resume`）を押した回の鍵で呼び、その確定の控えだけを外す。操作は自動で送り直さない
- 控えを外すのは、その確定のものだけ：`commit` が通った時（送り始めた）、`beforeSend` がその確定で失敗した時、`resume` の鍵が一致する時（または控えを送り始めて外した後）。後から押した確定の控えと予約は、前の確定の遅い失敗（取り消しの後・送信の失敗の後）では外さない。閉じた回の確定は、部品ごと失効する（開き直した回は別の部品）

送る直前の確認（`beforeSend`）：

- 確定の順は、理由の検査 → `choice.begin` → `onConfirmStart` → 再認証（省略を含む）→ `beforeSend` → `onSend`（`choice.isLive` → `commitSend` → `choice.sent`）→ `POST …/delete`。再認証を待つ間は通常の取得を続け、その結果の再入力でも止める（上の「送る前の確定を止める」）
- `beforeSend` は、走っている1件を先に終え、確定が失効していなければ、前の結果を流用せずに新しい要求を必ず1件送り、その結果を購読へ知らせてから決着する。待つ間は定期・再表示・やり直しの取得を割り込ませない。0人で押した確定は、ここで初めて1人以上と分かれば、購読の受け手が失効させ、`onSend` が送らずに止める
- 人数だけが分からない失敗（通信の失敗・時間切れ・5xx・規定外の応答）なら送る（本人回答⑤）。規定外の応答は、ここでも1回記録し、送信が失敗して確認画面に戻った後も「もう一度読み込む」を押すまで取り直さない。403・404・409 などは ApiError のまま失敗で決着し、確定画面の `onError` へ届く。人数の取得での拒否は、取得の側（`onComposersDenied`）が入口の確かめへ1回だけ渡しているため、確定画面は `beforeSend` の失敗では入口へ渡さず（`check.failed`）、失敗の文だけを出す。実際の送信（`POST …/delete`）の失敗は従来どおり（409 `CONFLICT` は詳細の取り直し、403 `FORBIDDEN`・404 は `onForbidden`）。403 `FORBIDDEN_ORIGIN`・422 なら送らない。中止の合図（画面を閉じた・移った、S-39 の対象の喪失）と、閉じた後も失敗で決着する
- 送る直前の確認から送り終わるまで、人数を取らない（成功した後の取得で、自分のアーカイブの後の409を起こさない）。送る処理が失敗した（送らずに止めたものを含む）ときは、確定画面の `onError` が `onSendFailed`（`resume`）を呼び、止める理由（`halted`）がなければ通常の取得へ戻す。操作は自動で送り直さない
- 送る直前の確認を待つ間は送信中の扱いのまま（「キャンセル」と Esc は効かない。既存の決まりのまま）
- 直前の GET と POST は別の要求のため、GET の後に初めて届いた入力まで止める保証はない

人数の取得の拒否（各入口の既存の確かめへ）：

| 入口 | 403 `FORBIDDEN`・404 | 409 `CONFLICT` |
| --- | --- | --- |
| S-05（`ChannelManageMenu`） | 詳細を取り直す（`useRefetchChannelDetail`）。閲覧の拒否・読むだけ・管理の操作がすべて消えたときに切り替われば、メニューごと確認画面が外れる。取り直した詳細が変わらなければ、確認画面は「確認できませんでした」のまま残り、「もう一度読み込む」で取り直せる | 同左 |
| S-39（`ChannelManagePage`） | 送信の拒否と同じ `onForbidden`（資格と対象を確かめ、対象を失えば閉じて「このチャンネルを管理できなくなったため、閉じました」） | 閉じて、管理の一覧を読み直す（`useChannelManageTargets` の `close`）。「管理できなくなった」の文は出さない |

S-05 で確認画面が残る条件（コードレビュー1回目の軽微1。既存の動きで、画面の動きは変えていない）：メニュー（`ChannelManageMenu`）は出せる操作が1つ以上ある間は消えず、開いた確認画面は開いた種類（`dialog === "archive"`）だけで出し続ける。そのため、別の操作でチャンネルがアーカイブ済みと分かっても、名前・説明の編集の権限（`canRename`・`canEditDescription`）が残る自部署のオーナー・全体管理者では、アーカイブの確認画面が残り、「アーカイブ」と「キャンセル」も押せる形で残る。この場合も、送信は読むだけへの切り替え（`writeStop`）で止まり（未送信の確定は中止で失敗する）、人数の取得もサーバーの 409 `CONFLICT` で止まる。閉じるのは「キャンセル」（または Esc）

### 確認画面が受け取る形

| Props | 形 | 使い方 |
| --- | --- | --- |
| `composers?` | `ArchiveComposerCount`。`channelId`、`status`（`loading`・`error`・`success`）、`success` だけ `count`、`loading` 以外は `seq` と `fetchedAt`、すべて `issuedSeq` | 描画用の値。一度でも受け取ったら、後で渡されなくなっても未接続には戻さない |
| `subscribeComposers?` | `ArchiveComposerSubscribe`。受け手を登録し、解除の関数を返す | 受信した時点で、描画を待たずに同期に知らせる入口。効果は `subscribeComposers` だけに依存する。対象のチャンネルが替わると部品を作り直す（`key={channelId}`）ので、閉じたときと替えたときに解除される |

- 受け取るのは人数と取得の状態だけ。誰が何を書いているかは受け取れない形にした
- 順は、チャンネルごとに増える要求番号で決める。`seq` はその結果を返した要求、`issuedSeq` はその時点で最後に発行した要求。時刻では、同じミリ秒、逆順の到着、待つ前に出した要求の遅着を区別できない。`fetchedAt` は判定に使わない
- 古い要求の遅着と同じ番号の2回目は捨てる（`absorb`）。情報が欠けた（渡されない・ほかのチャンネルの結果）ときは、その時点の番号を覚え、欠落の前の要求の結果では0人と知らせない（`markGap`・`isLatestZero`）

### 画面の動き

| 状態 | 案内 | ボタン |
| --- | --- | --- |
| 正常な1人以上 | 「書き込み中の人がN人います」 | 「待つ」「そのまま進む」「キャンセル」 |
| 初回の取得中（まだ結果がない）・取得失敗 | 「書き込み中の人数を確認しています」「書き込み中の人数を確認できませんでした」。0人とは言わない | 同上。取得失敗のときだけ、やり直しの口（`onRetryComposers`）を渡されていれば「もう一度読み込む」も出す。やり直しの取得中（いま渡されている取得状態で要求が走っている間。累計の発行番号では決めない）は押せない。反映しなかった・取り消した要求の後は押せる |
| 0人が出た後（待っていない）の次の取得中 | なし。出ていた0人のまま | 「アーカイブ」「キャンセル」。押した確定は、出ていた0人の番号で守る |
| 「待つ」の後 | 「書き終わるのを待っています」 | 「そのまま進む」「キャンセル」 |
| 「待つ」の後に発行した要求の、最新の正常な0人 | 「書き込み中の人が0人になりました。確定するときは『アーカイブ』を押してください」（`role="status"`）。自動では送らない | 「アーカイブ」「キャンセル」 |
| 最初から正常な0人（待っていない） | なし | 「アーカイブ」「キャンセル」 |
| 送る前に止めた後 | 「書き込みを始めた人がいるため、アーカイブを止めました。もう一度選んでください」。選び直す（「待つ」「アーカイブ」「そのまま進む」）まで、0人に戻っても出す | 人数に応じて上のとおり |

「そのまま進む」と「アーカイブ」は、どちらも同じ `confirm()`（理由の検査 → 再認証 → 送信）を通る。

### 送る前の確定を止める

0人の表示で「アーカイブ」として押した確定は、送る前に入力が始まったら止める。待った後の0人、止めた後にもう一度出た0人、最初からの0人、次の人数を取得している最中に押した場合のどれも同じで、番号は画面に出ていた0人の結果の要求番号。「そのまま進む」の確定、人数の取得につながっていないときの確定、送り始めた確定は止めない。

- 未送信の確定は、参照（`useRef`）に持つ。`begin` で入れ、送る直前（`onSend` から呼ぶ `sent`）で外す。描画の途中では読み書きしない
- 判定：受信と描画のどちらも `inputResumed`（今回届いた結果が、同じチャンネルの正常な1人以上で、押した0人の番号より新しいか）で決める。比べるのは押した0人の番号だけで、表示用に残した結果とは比べない。番号が逆順に届いても（新しい失敗や0人の後に、押した0人より新しい1人が遅れて届いても）判定は変わらない
- 受信：購読の受け手は、上の判定が真なら、その場で失効させる（失効の集合に入れ、再認証を中止し、参照から外す。`expireHeld`）
- 押す前に受信済み：受け手は正常な1人以上の最も新しい番号を控える。`begin` は、それが0人の番号より新しければ確定を始めず、止めた案内を出す。再認証が要らない状態でも要求は出ない
- 描画：購読を渡さない呼び出し元のため、描画で届いた `composers` でも、同じ判定で検知する（表示は要求番号の新しい結果を保つが、失効は届いた結果そのもので決める）。失効と中止は描画の確定の時点（`useLayoutEffect`）で参照を確かめて行い、もう参照にない（送り始めた）確定なら止めた案内を出さない
- 送る直前：`useArchiveChannel` の `mutationFn` は、再認証を終えた後、`beforeSend`（渡されていれば。上の「両入口の接続」）を待ってから、送り始める直前に `onSend` を呼ぶ。確認画面は失効した確定なら例外を投げて送らない。中止の合図が効かない場合の守り
- 「待つ」の基準：「待つ」を押した時点の番号は、表示で知った発行番号と、購読で知った最大の発行番号（取得中を含む）の大きい方。描画の前に「待つ」を押しても、待つより前に出した要求の0人では知らせない
- ボタン：「待つ」「そのまま進む」「アーカイブ」は操作ごとに `key` を分ける。押している途中（空白キーやマウスを離す前）に人数が変わっても、同じボタン要素を別の操作に使い回さないので、離した操作が別の操作にならない。替わった後のボタン（別の操作のボタン）へ、自動でフォーカスを移さない。消えたボタンの後にフォーカスがどこへ移るかは、ブラウザーに任せ、ここでは決めない（試験で確かめていないため。PR #568 の2回目のレビューの軽微）

### 失敗したときの動き

- 人数の取得の失敗は0人にしない。「確認できませんでした」と出し、「待つ」「そのまま進む」を選ばせる
- 確定の後に人数を確かめられなくなった（取得中・取得失敗だけを受けた）ときは、止めずにそのまま送る（決定済み）。止めるのは、押した0人より新しい要求の正常な1人以上を受けたときだけ
- 人数の取得のやり直しは「もう一度読み込む」（#501 C1-確認。PR #568 の指摘5）。押しても、理由・待機の境界・止めた案内は消さない。待っている間の失敗でもやり直せ、やり直しの後の新しい要求の0人でだけ「0人になりました」を出す
- 書き込みの再開で止めた確定の失敗は、止めた案内で知らせる。`onError` の先頭で `archive.reset()` し、選び直した後にも失敗の文として残さない。押す前に止めた（確定を始めない）ときも、前の確定の失敗を `archive.reset()` で消す
- 再認証の取りやめ・期限切れ、409（詳細を取り直す）、403・404（`onForbidden`）、通信の失敗は、これまでどおりの文と処理（上の「画面（S-05の『⋯』メニュー）」）。送る直前の確認の拒否も、同じ `onError` で扱う
- 送信が失敗したら、自動で送り直さず、通常の人数の取得に戻り、選び直せる

### 試験の場所

- 部品：`frontend/src/features/channels/components/ChannelManageDialogs.test.tsx` の describe「アーカイブの確認の書き込み中の人数」と、入れ子の「受信した時点での失効（購読 subscribeComposers）」。再認証の到達と応答を差し替えた処理で数え、mutation の終わりと要求の件数で確かめる
- 取得：`frontend/src/features/composer-presence/api/presence-api.test.ts`（通信の形と失敗）、`frontend/src/features/channels/hooks/useArchiveComposers.test.tsx`（開閉・2秒・再表示・やり直し・購読の順・送る直前の確認・拒否）
- 両入口：`frontend/src/channel-archive-wait.test.tsx`（S-05 と S-39 から開いた実際の部品で、開く前・取得中・失敗・待機・再認証中と再認証の後の再入力・送る直前の取得・送信中・拒否。「補い3回目」は確定の間の拒否・本人の食い違い・セッションの交代・送る直前だけの拒否・止める理由の解除）、`frontend/src/channel-archive-protect.test.tsx`（S-05 で、送る直前の取得を待つ間の復元の確認と再読み込み待ち）、`frontend/src/channel-archive-send-gap.test.tsx`（両入口で、送る直前の確かめの後、送信の関数を呼ぶまでのすき間に入るセッションの交代・保護、保護中に捨てた応答の後の取り直し、S-39 の3つの保護と S-05 の利用者の切り替え中）、`frontend/src/user-switch.session-switch.test.tsx` の「#501 C1-確認 T21」（取得の途中の本人の入れ替わりと 401）
- 既存の画面の試験は、開いた直後の「アーカイブ」を人数の初回の取得（既定の0人。`frontend/src/test/server.ts`）の後に探す（`findByRole`）
- E2E：既存の3本で、確定の動きが変わらないことを確かめる。S-05 の確認画面からの従来の確定は `e2e/channel-archive.spec.ts`、開いている参加者の画面が読むだけに変わることは `channel-archive-open.spec.ts`（アーカイブは API で行う）、アーカイブ後の読み取りは `channel-archive-read.spec.ts`。S-39 の確認画面からの確定（行の「⋯」→「アーカイブ」→ 理由 → 再認証 → 完了の文）は `e2e/channel-management.spec.ts`。人数の表示を通す E2E は、書き込み中の報告（C1-報告）で足す

## 書き込み中の人数（#501 PR-B1）

アーカイブの確認の画面に、チャンネルで書きかけを持っている人の数だけを出すための、サーバー側の記録と取得（C-249、[ADR-0052](../adr/0052-record-composers-with-short-lived-rows.md)）。画面のうち人数の表示は PR-C の C1-確認でつないだ（上の「両入口の接続」）。10秒ごとの報告は C1-報告、呼びかけ・一覧の印・監査は PR-B2 で入る。

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts` の `channelComposers`、migration 0046 | 表 `channel_composers`。タブごとに1行（主キー `channel_id`・`user_id`・`tab_id`）、`seq`・`state`・`reported_at_ms`。外部キーはどちらも CASCADE |
| `backend/src/db/channel-composer.sql.ts` | 資格の部品 `composerEligibleSql`（報告できる人）・`composerManagerSql`（人数を見られる人）、報告の2文 `composerReportStatements`、資格の読み直し `composerEligibleQuery`、人数の1文 `composerCountQuery` |
| `backend/src/db/channel-composer.repository.ts` | `report`（2文目の変更行数を返す）・`isEligible`・`count`（NULL は管理の資格がない）。結果は Zod で検証する。時計を持たない |
| `backend/src/services/channel-composer.service.ts` | 定数 `COMPOSER_HOLD_MS`（30秒）・`STALE_ROW_RETENTION_MS`（10分）。時計を1回だけ読み、下限を作って渡す |
| `backend/src/services/channel-manage.service.ts` | `assertManageable`（版の照合より前の判定）・`assertArchivable`・`reassertArchivable` |
| `backend/src/db/channel-manage.sql.ts` の `channelArchiveStatements` | アーカイブの batch で、入力中の行を `ended` にする文 |
| `backend/src/routes/channel-composers.ts` | `PUT /api/channels/:channelId/composing`（EP-2-47）・`GET /api/channels/:channelId/composers`（EP-2-48）。`tabId` は UUID と確かめた後に小文字にそろえて Service に渡す（同じ UUID の大文字・小文字は同じタブとして扱う。大文字も 422 にしない。主キーは文字列で比べるため）。`index.ts` で `channelRoutes()` の後に組み込む |

依存の向きは `channel-composer.sql.ts` → `channel-manage.sql.ts`（`channelManagerSql`）・`channel-member.sql.ts`・`department-writable.sql.ts`・`channel-purge.sql.ts`。`channel-manage.sql.ts` は新しいファイルを参照しない（アーカイブの文は表の定義だけを使う）。

### 判定の順

| 主体 | 報告（EP-2-47） | 人数（EP-2-48） |
| --- | --- | --- |
| 存在しない ID・読めない非公開 | `200 { tracked: false }` | 404（同じ文言） |
| 読めるが管理できない一般社員 | 参加者なら `true`、未参加なら `false` | 403（`authorize` が拒否を監査に残す） |
| 未参加の非公開で、範囲内の管理者 | `false` | 200 |
| 管理できるが、通常以外・アーカイブ済み | `false` | 409。削除中は `reason: "deleting"` |

- 報告の資格（`composerEligibleSql`）：通常のチャンネルで、アーカイブ・削除中でなく、本人が有効な参加者で、部署が有効（会社直属を含む）。`requirePostable` は使わない（お知らせ専用の投稿権限を見るため欄ごとに資格が食い違い、10秒ごとの読み取りも増えるため）
- 人数の資格（`composerManagerSql`）：通常のチャンネルで、アーカイブ・削除中でなく、既存のアーカイブと同じ `channelManagerSql`（部署の有効性は見ない）
- 人数の Service の順：`assertArchivable`（404 → 403 → 種類・状態 409。再認証と版は求めない）→ 集計。集計が NULL なら `reassertArchivable`（401 を先に）で理由を読み直し、どれにも当たらなければ例外（0 にしない）
- 報告の Service：書き込みが0行のときだけ `isEligible` を読み直し、資格があれば `true`（同じ番号・古い番号。統括の判断 T3）
- `tracked: true` は「この報告の資格があり、報告を続けてよい」の意味で、今回の報告を採用した保証ではない。書き込みの時点ではアーカイブ済みで0行になり、読み直しの前に復元された場合も `true` を返す。端末は `true` なら報告を続け、`false` ならそのチャンネルへの報告をやめるので、ここで `false` を返すと、復元の後も書いている人が数えられないままになる。`true` なら次の報告（10秒後）で正しく数えられる
- 人数の監査：取得に成功した時は監査を残さない（状態を変えない）。権限の拒否（403）は `authorize` が監査（運用ログ）に残し、隠す 404 は残さない（範囲外の人への拒否を記録に出さない）

### 報告の2文と人数の1文

- 1文目（掃除）：そのチャンネルの `reported_at_ms <= now − 10分` の行を消す。報告の資格がある時だけ（資格のない人の要求で、ほかの人の行を消さない）
- 2文目（書き込み）：資格がある時だけ `INSERT … SELECT … ON CONFLICT DO UPDATE … WHERE excluded.seq > channel_composers.seq`。同じ番号・古い番号では書かず、期限を延ばさない。終了の報告も、行がなければ終了の行として入れる（後から届いた古い入力中を番号で断る）
- 人数：`SELECT CASE WHEN <人数の資格> THEN (SELECT COUNT(DISTINCT k.user_id) … ) END`。数えるのは、最後に採用した状態が `state = 'composing'`・採用から30秒未満（`reported_at_ms > now − 30秒`。30,000ミリ秒ちょうどは数えない）・操作者本人以外・数える時点で報告の資格がある人。空白・改行だけの入力と、変更していない編集は入力中に含めない。サーバーは本文を受け取らないので、その判定は端末が行う
- 2つの文はどちらも、主キーの自動の索引（`sqlite_autoindex_channel_composers_1`）で `channel_id` から探す。索引は足さない

### アーカイブ・削除との関係

- アーカイブの batch の最後のチャンネルの UPDATE の前に、そのチャンネルの入力中の行を `ended` にする文を置く（後ろだと `deleted_at IS NULL` が偽になる）。取り消された batch では何も変わらない。行を消さずに番号を残すので、復元の後に遅れて届いた、保存した番号以下の報告を断れる
- 物理削除（`purgeFinalStatements`）と `cleanup.sql` は変えない。外部キーの CASCADE で一緒に消える
- 残る場面（仕組みを足さない）は ADR-0052 に書いた

### 時刻

時刻はアプリの時計のミリ秒（整数の列）。Service が1回の操作で `now()` を1回だけ呼び、同じ値から下限（`staleBeforeMs`・`countedAfterMs`）を作って Repository に渡す。DAO は Service の定数を参照しない。端末の10秒とサーバーの30秒は変わる理由が違うので、`shared/` には置かない。

### テストの場所

- DB：`backend/src/db/channel-composer.db.test.ts`（30秒の両側・番号・資格・掃除・実行計画）、`channel-composer.archive.db.test.ts`（アーカイブ・復元・物理削除・`cleanup.sql`）、`channel-composers.schema.db.test.ts`（表の形）
- Service：`backend/src/services/channel-composer.service.test.ts`
- ルート：`backend/src/routes/channel-composers.test.ts`
- 仕様書：`backend/src/openapi.channel-composers.test.ts`、`openapi.test.ts`
- ミューテーションの全体実行（#160）の対象に、`channel-composer.service.ts`・`channel-composer.repository.ts`・`channel-composer.sql.ts` を足す

## アーカイブ前の呼びかけ（#501 PR-B2）

アーカイブの確認の画面で、アーカイブできる人が「待つ」を押してから確定かキャンセルまでの間、チャンネルで書き込める参加者の一覧に印を出すための、サーバー側の記録と印（C-239・C-249、[ADR-0054](../adr/0054-close-call-with-short-lived-wait-rows.md)）。画面（「待つ」の操作と印の表示）は PR-C で入る。

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts` の `channelCloseCalls`、migration 0047 | 表 `channel_close_calls`。待機1回ごとに1行（主キー `channel_id`・`called_by`・`wait_id`）、`expires_at_ms`・`stopped`（0・1 の CHECK）。外部キーはどちらも CASCADE。索引は主キーだけ |
| `backend/src/db/channel-close-call.sql.ts` | 開始・延長の3文 `closeCallStartStatements`、停止の3文 `closeCallStopStatements`、印の条件 `closeCallVisibleSql` |
| `backend/src/db/channel-composer.repository.ts` | `startCloseCall`・`stopCloseCall`（書き込みの文が行を返したか）・`isCloseCallStopped`（本人のその部屋のその回が停止済みか。管理の条件は付けない） |
| `backend/src/services/channel-composer.service.ts` | 定数 `CLOSE_CALL_TTL_MS`（30秒。`COMPOSER_HOLD_MS` と意味が違うので分ける）、`setCloseCall` |
| `backend/src/db/channel-composer.sql.ts`・`channel-manage.sql.ts` | `composerManagerSql`・`channelManagerSql` の操作者を、値のほかに外側の列の式（`k.called_by`）でも受ける |
| `backend/src/db/channel-manage.sql.ts` の `channelArchiveStatements` | アーカイブの batch で、その部屋の未停止行すべて（期限切れを含む）を停止にする文 |
| `backend/src/db/message.repository.ts`・`backend/src/services/message.service.ts` | `roomReadState` の列 `closeCall`、一覧4関数の末尾の `nowMs`、応答の任意の `closeCall: true`（[messages.md](messages.md)・[threads.md](threads.md)） |
| `backend/src/routes/channel-composers.ts` | `PUT /api/channels/:channelId/close-call`（EP-2-49）。`waitId` は UUID と確かめた後に小文字にそろえる。応答は `{ calling }` だけ |

依存の向きは `message.repository.ts` → `channel-close-call.sql.ts` → `channel-composer.sql.ts` → `channel-manage.sql.ts`。`channel-manage.sql.ts` は新しいファイルを参照しない（アーカイブの文は表の定義だけを使う）。

### 待機1回の区切りと応答

- 端末が「待つ」を押すたびに新しい `waitId` を作る。待っている間は同じ `waitId` で `active: true` を送り直し（延長）、止める時は `active: false`
- 判定の順は人数（EP-2-48）と同じ `assertArchivable`（404 → 403 → 種類・状態 409。再認証と版は求めない）。時計は1回だけ読み、期限（`now + 30秒`）と下限（`now − 10分`）を作って渡す
- 書き込みが行を返せば、開始・延長は `{ calling: true }`、停止は `{ calling: false }`（読み直さない）
- 0行は「停止済みの回」か「書き込みの時点で管理できなかった」。`reassertArchivable`（401 → 404 → 403 → 409）で読み直し、通った時だけ `isCloseCallStopped` を読む。停止済みなら `{ calling: false }`、違えば 409 `CONFLICT`「ほかの操作と重なりました。もう一度お試しください」（既存の `RETRY_CONFLICT_MESSAGE`）。普段の要求（行が返る場合）は読み取りが増えない
- **409 の意味**：「書き込みが0行で、資格の読み直しを通ったが、その後の照会で対象の回の停止を確かめられなかった」。成功は返さず、再試行を促す。書き込みの batch と照会は別なので、間に別の要求の更新・掃除が割り込めば、下の時刻ごとの例と違う応答になる。その場合も、この条件で決まる。例：
  - 書き込みの時だけ管理できなかった（開始・延長・停止とも）
  - 停止の時刻から 600,000 ミリ秒以上たった停止の再送：書き込みは0行（停止済みの回は変えない）で、その後の掃除（停止の3文目。`expires_at_ms <= now − 10分`）がその行を消すので、照会で見つからない
- **時刻ごとの例**（資格があり、再照会まで別の更新・掃除が割り込まない場合）
  - 停止の再送：停止の時刻から 599,999 ミリ秒までは `{ calling: false }`。600,000 ミリ秒以上では、行がまだ残っていれば上のとおり 409。同じ部屋のほかの開始・停止の掃除で既に消えていれば、停止は行を作り直して `{ calling: false }` を返す（停止していない行がないので、停止の監査は増えない）
  - 同じ回の開始・延長：停止の時刻から 599,999 ミリ秒までは断る（`{ calling: false }`）。開始・延長は掃除を先に行うので、600,000 ミリ秒以上では新しい回として受け入れ（`{ calling: true }`、開始の監査が1件増える）、印も出うる。端末は停止した `waitId` を使い直さないが、停止の前に送った要求の遅着は、この約束では避けられない（ADR-0054 の残る場面1）
- **409 の後に印が出る期間**：書き込みの時だけ管理できなかった 409 では停止は書かれていないので、その回に停止していない行が残っていれば、その回の印は元の期限（最後に採用した開始・延長 + 30秒）まで出うる。ただし、その後に同じ回の開始・延長が採用された場合は、その期限まで出る（「元の期限まで」は、その後に採用されない場合に限る）。行が掃除で消えた 409 では、その回の印は出ない

### 開始・延長の3文（掃除 → 監査 → 書き込み）

- 1文目（掃除）：そのチャンネルの `expires_at_ms <= now − 10分` の行を消す。管理の資格がある時だけ
- 2文目（監査）：掃除の後にこの回の行がなく、管理の資格がある時だけ `channel.close_call`（`detail` は `{ active: true }`）。延長・停止済みの回の再送では書かない
- 3文目（書き込み）：資格がある時だけ `INSERT … SELECT … ON CONFLICT DO UPDATE SET expires_at_ms = max(保存済み, 今回) WHERE stopped = 0 RETURNING wait_id`。停止した回は延ばさない。期限は大きい方を残すので、時刻を読んだ順と書いた順が前後した延長でも期限は縮まない。停止していなければ期限が変わらなくても行を返す（0行は停止済みか資格なしだけ）
- 監査と書き込みが同じ「掃除の後の行」を見るように、掃除を先に置く。掃除で消えた回への延長は、新しい回として開始の監査が1件増える

### 停止の3文（監査 → 書き込み → 掃除）

- 1文目（監査）：この回が停止していない行として在り、管理の資格がある時だけ `channel.close_call`（`{ active: false }`）
- 2文目（書き込み）：資格がある時だけ、行を停止にして `expires_at_ms` に停止の時刻を入れ直す。行がなければ停止済みの行を作る（後から届く開始・延長を断るため）。停止済みの回は変えない（10分の起点を延ばさない）
- 3文目（掃除）：開始と同じ。今止めた行は `expires_at_ms = now` なので消えない。開始が届かず停止だけが届く場合に、停止の行が増え続けないようにする
- 停止が先に届いた回は、開始・停止のどちらの監査も残らない（サーバーではその回が一度も有効にならず、印も出ていない）

### 印の条件（`closeCallVisibleSql`）

- ほかの人の有効な待機（`stopped = 0` かつ `expires_at_ms > now`）があり、その人が今も管理できる（`composerManagerSql(k.channel_id, k.called_by)`）
- 見ている人自身に、今も管理できる人としての有効な待機がない（待っている管理者には出さない。オーナーを外された人の待機は隠す理由にしない）
- 見ている人が、今書き込める参加者（`composerEligibleSql`）
- 呼びかけた人がオーナーを外された・無効化された・チャンネルの部署が変わって管理できなくなった時と、停止の時は、**その回**が期限を待たずに次の一覧の応答から印の根拠に数えられなくなる
- **部屋の印**は一覧の応答ごとに判定する。見ている人以外の、今も管理できる人の有効な待機が1つも残らなければ消える。同じ管理者のほかの画面の待機や、ほかの管理者の待機が残れば、見ている人が今書き込める参加者で、自分が管理者として待っていない場合に出る（例：部署が A から B に変わると、元の部署だけのオーナーの回は外れるが、全体管理者の回は残る。管理できなくなった見る人の待機は、隠す理由にしない）。アーカイブの確定では、その部屋の未停止行すべて（期限切れを含む）が停止になるので、印は消える
- 表示の制御だけで、認可には使わない
- `roomReadState` の1列として同じ batch で読むので、一覧の問い合わせの数は増えない。印の2つの参照と掃除は、主キーの自動の索引（`sqlite_autoindex_channel_close_calls_1`）で `channel_id` から探す

### アーカイブ・削除との関係

- アーカイブの batch で、入力中を終了にする文の後・チャンネルの UPDATE の前に、その部屋の停止していない行すべて（期限切れの行、確定した人以外の行も含む。期限の条件は付けない）を停止にし、`expires_at_ms` に確定の時刻（`input.now` をミリ秒に直した値。時計は読まない）を入れる。停止済みの行は元の停止の時刻のまま。停止の監査は `channel.archive` に含め、`channel.close_call` は増やさない。取り消された batch では何も変わらない
- 停止と同じく確定から10分残すので、復元の後に遅れて届いた同じ回の延長は断る（新しい回は通常どおり）
- 物理削除（`purgeFinalStatements`）と `cleanup.sql` は変えない。外部キーの CASCADE で一緒に消える

### 掃除と残る行

- 掃除は、そのチャンネルの次の開始・停止の batch で行う（毎日の掃除はしない）。停止の時刻・期限から 600,000 ミリ秒ちょうどで対象になる
- 残る行の数は、各チャンネルで最後に掃除した時点から遡って、停止していない回は直近10分30秒の開始・延長、停止した回は直近10分の停止の分で、固定の上限はない。同じ人の複数の回・停止済み・期限切れの行も残るので、行の数は待っている人の数だけでは決まらない
- 残る場面（停止・期限から 600,000 ミリ秒以上たって届いた同じ回の開始・延長は新しい回として受け入れる、など）は ADR-0054 に書いた

### テストの場所

- DB：`backend/src/db/channel-close-call.db.test.ts`（表の形・30秒と10分の両側・延長の前後・停止が先・資格・監査・掃除・アーカイブ・CASCADE と `cleanup.sql`・部品の型・一覧4関数・実行計画）
- Service：`backend/src/services/channel-close-call.service.test.ts`（0行の後の読み直しと 409、時刻の受け渡し、一覧の Service の時計）
- ルート：`backend/src/routes/channel-close-call.test.ts`、`channel-composers.unit.test.ts`（`principal` が null）、`messages.close-call-flag.test.ts`（一覧の印）
- 仕様書：`backend/src/openapi.channel-close-call.test.ts`、`openapi.test.ts`
- ミューテーションの全体実行（#160）の対象に、`channel-close-call.sql.ts` を足す

## S-05 メンバー一覧（listChannelMembers）

チャンネルのメンバーを、一人ずつの状態とともに20人ずつ返すサーバー側（決定記録 C-252。Issue #585）。画面（S-05 のチャンネル名の横の「メンバー N人」のボタンと一覧）は後続の作業で作る。案件の参加者の状態はこの節に含めない。

### ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `backend/src/routes/channels.ts` | `GET /api/channels/:channelId/members?cursor=`。受けるのは `cursor` だけ（`cursorQuerySchema` の `cursor` を使い、`limit` などほかの項目は 422）。件数は変えられない |
| `backend/src/services/channel.service.ts` の `members` | 判定の順（下）と、cursor がこのチャンネルのものかの確認 |
| `backend/src/db/channel.repository.ts` の `readMemberPage` | 人数（`countMemberRows`）と行（`memberPageRows`）を1つの `db.batch` で読む。どちらも `activeMemberRows` を条件にする |

### 判定の順

0. 共通の入力の形に合わない cursor（壊れた cursor）は、ルートの入力チェックで 422（`fields: ["cursor"]`）。部屋を読めるかより先
1. 見てよいか：詳細（EP-2-06）と同じ `requireVisible(…, "read")`。見えない・存在しないは 404 NOT_FOUND、物理削除の確定を伝えてよい相手には 404 CHANNEL_DELETED。アーカイブ中も、公開と参加中の非公開は読める
2. 名簿を読めるか：詳細の閲覧の条件に加えて、参加中であり、案件専用チャンネルでないこと。案件専用は、部屋の用途（`purpose = "case"`）か案件の行（`caseId`）のどちらかで判定する（案件の行が読めない部屋でも拒否する。一般のチャンネルの一覧と同じく用途で除く）。当たらなければ 404 NOT_FOUND（人数も名前も返さない。1 と同じ文）。詳細の判定は変えていない
3. 名簿を読める場合に限り、cursor の v（チャンネルのID）がこのチャンネルと違えば 422（`fields: ["cursor"]`）。読めない場合は 1・2 の 404 が先。cursor の発行の記録は持たない（同じチャンネルの応答の `nextCursor` を渡すのは使い方の決まり）
4. 人数と行を読む。人数が 0（参加の確認の後に、閲覧者が外れた・無効になった）なら、詳細と同じく `rejectRead` で 404 を返す。人数の SQL 自体が閲覧者の今の参加を条件にするので、確認の後の変更も読み取りで拒否される。読んだ後の変更まで遡る保証はない

### 応答

- `memberCount`：`activeMemberRows`（相手が有効、閲覧者が今も有効な参加者、部屋を読める）で数えた人数。閲覧者自身を含み、退職者（無効）を含めない。ページごとに数え直す
- `items`：同じ条件の行を利用者ID順に最大20件（`MEMBERS_PREVIEW_LIMIT`）。各行は `id`・`displayName`・`status`（`kind`・`returnAt`）。状態は `users` の列をそのまま返す（DM の相手と同じ読み方。戻り予定を過ぎても種類は変えない。記録が無い人は既定の在席・`null`）。一言（`status_message`）は読まない
- `nextCursor`：続きがあるときの cursor（`v` はチャンネルのID、`id` はそのページの最後の利用者ID）。次のページは `afterId(users.id, …)` でそれより後を読む。ページの間に参加・退出があっても重ならないが、読み終えた範囲に後から入った人は先頭から読み直すまで出ない（複数のページを通した固定の名簿の保証はない）

### 作らないもの

- レート制限：一覧・詳細・参加（EP-2-04〜06）と同じく、上限が X-8 で決まっていないため入れない
- 新しい表・列・索引・`shared/` の定義（件数は `backend/src/lib/channel-rules.ts` の `MEMBERS_PREVIEW_LIMIT` を使う）

### テストの場所

- ルート（扱いの表・ページ・状態・案件の行の無い案件専用の部屋・404 と 422 の順・`limit` の 422）：`backend/src/routes/channels.members.test.ts`
- 参加の確認の後に閲覧者が外れる・無効になる順番（本物の Repository を包んで挟む）：`backend/src/services/channel.service.members-interleave.test.ts`
- 削除中・削除済みの 404：`backend/src/routes/channels.deleted.test.ts`（伝える相手の表に一覧の経路を足した）
- 仕様書：`backend/src/openapi.channel-members.test.ts`、`openapi.test.ts`（操作の数）
