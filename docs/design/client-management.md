# 取引先マスタ（Issue #192）

## 目的

案件で参照する取引先を管理し、全社員向けの参照一覧と有効な申請候補を提供する。管理操作は全体管理者に限る。コード変更と案件・採番履歴への結合は親Issue #145 に残し、このIssueではコード編集API/UIや案件・履歴テーブルを追加しない。【Issue #410（C-218）で、コードの変更を実装した。案件・採番履歴の表は既存のものを読むだけで、DBの構造は変えない】

## ファイルと役割

Issue #192のバックエンドと管理画面は実装・統合済みで、2026-11-08の最終QAは合格した。Issue #412（C-217）で、重複エラーの欄への表示・狭い幅のカード表示・操作ボタンの読み上げの名前を足した。Issue #410（C-218）で、取引先コードの条件つきの変更（新しいAPI・画面・監査）と、案件の再編集の前提の追加を足した。下記の先行テストは途中時点の履歴として最終結果と区別し、親#145・#189の完了とは扱わない。

| ファイル | 役割 |
| --- | --- |
| `backend/db/schema.ts`、`backend/db/migrations/0005_add_clients.sql` | 取引先テーブルとコード・正規化名の一意制約、コード・IDの一覧索引を定義 |
| `backend/db/schema.ts`、`backend/db/migrations/0007_add_client_api_rate_limits.sql` | 取引先APIのレート制限状態を利用者・read/write区分ごとに保存。利用者削除時は関連行も削除 |
| `shared/client-rules.ts` | コード・名前・検索語の入力schemaと名前比較キーを定義 |
| `backend/src/routes/clients.ts` | `adminClientRoutes`と`clientRoutes`で管理・社員向けHTTP契約を受け付け、入力検証と応答を行う |
| `backend/src/services/client.service.ts` | `createClientService`が管理認可、登録・改名・無効化規則、競合エラー（重複は、`DuplicateClientError.field`に応じて文言と`fields`を決める。C-217）を扱う。`withClientService`がserviceを構成し、`consumeClientApiRateLimit`がレートRepositoryの受付操作を呼ぶ。`changeCode`がコードの変更の判定の順（下の「コードの変更（#410）」）と409の`reason`・`fields`・文言を決める（#410。C-218） |
| `backend/src/db/client.repository.ts` | `createClientRepository`が永続化・コード順cursor一覧・更新と監査記録のbatchを扱う。一意制約違反は、`duplicateFieldOf`で重複した列を見分け、`DuplicateClientError`の`field`（`code`・`name`・`null`）に持たせて投げる（C-217）。`withClients`がRepositoryと権限Repositoryを組み立てる。#410で、`changeCode`（条件つきの更新と監査のbatch）・`findCodeLock`（変えられない理由の先読み）を足し、`listAdmin`の各項目に変えられない理由`codeLock`を足した（型`ClientCodeChange`・`ClientCodeLock`・`ClientAdminListItem`） |
| `backend/src/db/client-rate-limit.repository.ts` | `createClientRateLimitRepository().consume`が利用者・区分ごとの固定UTC 1分窓を原子的に更新し、保存済み窓と回数を返す。`withClientRateLimit`がRepositoryを構成 |
| `backend/src/services/authorizer.ts` | `canManageClients`が利用者の取引先管理権限を照会する |
| `backend/src/lib/audit-actions.ts` | `client.create`・`client.rename`・`client.code_change`・`client.deactivate`の監査操作名を定義（`client.code_change`は#410） |
| `backend/src/db/case.repository.ts`、`backend/src/services/case.service.ts` | #410で、案件の再編集（EP-5-20）の取引先の付け替えの書き込みの前提（`editCondition`）と、前提が崩れたときのやり直し（`edit`・`sameEditClientCodes`）を変えた。詳細は[cases.md](cases.md)の「前提が崩れたとき」 |
| `backend/src/index.ts` | `/api/admin/clients`と`/api/clients`へ各routeを登録 |
| `docs/api/openapi.json`、`backend/src/openapi.test.ts` | 取引先のAPI仕様と実routeとの契約確認（#192で6操作。#410で`PATCH /api/admin/clients/{id}/code`を足して7操作。管理一覧の項目`ClientAdminListItem`は、更新の応答の基本の管理DTOと別のスキーマ） |
| `frontend/src/features/clients/` | API呼び出し、一覧・登録・名前変更・コード変更・無効化の画面部品。`client-api.ts`が`changeClientCode`と一覧専用の`adminListItemSchema`・型`AdminClient`を、`ClientForm.tsx`が`mode`（`create`・`rename`・`code`）ごとの欄と検証を、`ClientsManager.tsx`が「コードを変更」のボタン・理由の文・フォームの切り替え・409のときの一覧の取り直しを扱う（#410）。監査の操作名の表示は`frontend/src/features/audit-logs/action-labels.ts`（「取引先のコードの変更」）。`ClientForm.tsx`が入力欄と重複エラーの欄への表示を、`ClientsManager.tsx`が一覧（狭い幅のカード・操作ボタンの読み上げの名前）を扱う（C-217） |
| `frontend/src/features/clients/invalidate-client-dependents.ts` | `invalidateClientDependents`が取引先の変更成功後に、取引先・申請候補・申請・案件・検索の案件の区画のキャッシュを取り直す（#409） |
| `frontend/src/pages/ClientsPage.tsx` | S-36の画面構成 |
| `frontend/src/features/app-shell/navigation.ts`、`frontend/src/App.tsx` | 管理メニューと画面ルート |
| `frontend/src/features/auth/api/auth-api.ts`、`backend/src/routes/auth.ts`、`backend/src/services/authorizer.ts` | セッション取得に `canManageClients` が判定した管理権限を含め、画面の管理ルートガードに渡す |

## 処理の流れ

#245（C-228）で、`ClientForm.tsx` の登録・名前変更・コード変更に離脱の確認を追加した。欄のキャンセルはすぐに閉じる。 [離脱の確認の設計書](drafts.md)

- 管理APIは既存セッションと `perm.client.manage` をサーバー側で確認する。画面上のメニュー制御は認可の代替にしない。
- 登録時に安定IDを割り当て、コード・名前・状態・管理用versionを保存する。コードは英大文字3文字、名前は前後空白を除いて1〜50文字。名前の比較は大文字小文字を区別しない。
- 名前変更と無効化は管理用versionを条件に更新する。古いversionや重複名などの競合は409とし、失敗時に取引先・version・監査ログを更新しない。業務更新と監査ログは同じbatchで確定する。
- 一覧はコード順のカーソルページングを用い、検索語は名前・コードに対する大文字小文字を区別しない部分一致とする。未指定・空・trim後空は検索なし、trim後1〜100文字を許可し、101文字以上は422とする。`client.repository.ts` はパラメーター化した `instr` 検索を使い、`%`・`_`を通常文字として扱う。これによりD1の`LIKE`パターン長の制約を避ける。
- 全社員向け一覧は有効・無効双方を返し、申請候補一覧は有効な取引先だけを返す。どちらも安定IDを参照キーとして公開し、案件や採番の実装は行わない。
- 予約コード `INT` の無効化は拒否する。初期データは、承認された[ADR-0018](../adr/0018-client-initial-seed-migration-exception.md)に従い専用migration `0006_seed_internal_client.sql` で登録する。通常生成した `0005_add_clients.sql` はテーブル作成を担当し、手作成migrationでは固定ULID・`INT`・「社内」・有効状態・version 1の初期行を投入する。名前変更は許す。無効化後の再有効化経路は設けない。
- 管理一覧の状態は `all`・`active`・`inactive`。省略時は `all`、不正値は422 `VALIDATION_ERROR`。
- version競合と `INT` の無効化は409 `CONFLICT`。失敗時は取引先と監査ログを変更しない。これらの409には`fields`を付けない。
- 登録・改名の重複は409 `CONFLICT`（C-217）。Repositoryの`duplicateFieldOf`が、DBのエラー（`cause`を最大5段たどる）の`UNIQUE constraint failed:`の対象が、既知の列（コード、正規化した名前）と完全に一致するときだけ`code`・`name`を返し、それ以外は`null`を返す。Repositoryはこれを`DuplicateClientError.field`に持たせ、元のエラーを`cause`に残す。`client.service.ts`は、登録では`code`なら取引先コードの重複の文言と`fields: ["code"]`、`name`なら名前の重複の文言と`fields: ["name"]`、`null`ならこれまでの文言で`fields`なしにする。改名では`name`のときだけ`fields: ["name"]`を付け、それ以外は`fields`なしにする。文言に入力の値を入れない。認可は書き込みより前のままで、権限のない人に欄の情報は出ない。コードと名前が両方重複したときはDBが最初に見つけた1つだけが返る。`fields`を409に付けるのは、この取引先の重複だけである（共通のエラー形式の`fields`の意味の拡張。[API仕様](../api/openapi.json)）。
- コードの変更（#410。C-218）：`PATCH /api/admin/clients/{id}/code`。本文は`{code, version}`（余剰項目は422）。応答は更新後の管理DTO（`codeLock`は含めない）。Serviceの`changeCode`の判定の順は、(1) 管理認可 (2) 取引先がなければ404 (3) 予約コード`INT`の取引先は409 `reserved_code` (4) 版が違えば409（`reason`・`fields`なし。名前の変更と同じ文言） (5) 送られたコードがいまのコードと同じなら、書き込み・監査なしで現在のDTOを200 (6) `findCodeLock`で案件の参照があれば409 `client_in_use`、なければ発行の履歴があれば409 `case_number_issued`（`fields: ["code"]`つき。案内の文のための先読み） (7) Repositoryの`changeCode`。(5)は(3)(4)より後なので、「同じコードなら常に成功」ではない（古い版の再送と、`INT`に`INT`を送る場合は409）。
- コードの変更の守りは、Repositoryの`changeCode`の更新1文の`WHERE`に入れた条件である。`id`・版・Serviceが読んだいまのコード（`expectedCode`）が一致し、`INT`でなく、`cases`が`client_id`・`number_client_id`のどちらでも参照せず、`case_number_sequences`に行がないこと。外側の列は表の名前つきで書き、内側の表には別名を付ける（#294）。同じ`db.batch`に、`changes() = 1`のときだけ書く監査`client.code_change`（`detail`は版の前後とコードの前後だけ）を入れ、更新と監査は一緒に確定・取り消しになる。有効・無効は条件に入れない。これにより、承認（採番）や付け替えが確かめと更新の間に入っても、先に確定した側が勝ち、後の更新は0件になる（承認が後なら、承認のbatchの中でその時のコードを読むので新しいコードで番号が付く）。
- コードの変更の失敗の扱い：コードの一意制約違反は`DuplicateClientError`に変え、Serviceが`field`が`code`なら409（`fields: ["code"]`。`reason`なし。C-217と同じ）、それ以外は`fields`なしの409にする。`INT`への変更も重複として拒否する。更新が0件のときは、Serviceが取引先と`findCodeLock`を読み直し、(2)(3)(4)(6)の順で理由を決め、どれにも当たらなければ版の競合の409にする。理由の文言にほかの取引先・案件の情報を入れない。
- 取引先APIの利用者単位レート上限は読み取り3操作合算120回/分、登録・改名・コード変更・無効化4操作合算30回/分（コード変更は#410で足した。C-218）。固定UTC 1分窓で数え、超過時は429と次の窓までの `Retry-After` 秒数を返す。窓の保存は単調に進め、遅れて到着した古い窓の要求で制限をリセットしない。DB障害時は503で拒否し、取引先の変更を続行しない。具体方式と閾値はX-8・`backend/src/db/client-rate-limit.repository.ts`・`backend/src/routes/clients.ts`に実装済み。
- 取引先routeのrate middlewareは、global authentication後かつ各routeの入力validation・業務認可前に動く。ログイン済みの403/422要求も枠を消費し、401要求は計数しない。read/write bucketは独立し、利用者あたり最大2行を保持する。429拒否は利用者・trace ID・bucketを含む`logger.audit`へ記録する。記録DB障害はbucket付き`logger.error`へ記録し、DBエラーのSQL・パラメーターは共通Loggerが伏せる。

## API契約

管理DTOは `{id, code, name, active, version}`。作成時の `active` は `true`、`version` は `1`。更新APIは更新後の管理DTOを単体で返す。管理一覧の項目だけは、これに変えられない理由`codeLock`（`reserved`・`in_use`・`number_issued`・`null`。`INT`、案件の参照、発行の履歴の順。条件がなければ`null`で、無効な取引先も同じ）を足した形（`ClientAdminListItem`。#410）。社員向けの一覧・候補・各更新の応答には`codeLock`を含めない。

| 操作 | 契約 |
| --- | --- |
| 管理一覧 | `GET /api/admin/clients`。`items`（管理DTOに`codeLock`を足した配列）と `nextCursor`（文字列またはnull）を返す。`status`は`all`・`active`・`inactive`（省略時`all`）、不正値は422 |
| 登録 | `POST /api/admin/clients`。成功時201と管理DTOを返す |
| 名前変更 | `PATCH /api/admin/clients/{id}`。本文は `{name, version}`。余剰項目（`code`を含む）は422 `VALIDATION_ERROR` とし、データは不変 |
| コード変更（#410） | `PATCH /api/admin/clients/{id}/code`。本文は `{code, version}`（`.strict()`）。成功時200と管理DTO。409は、変えられない理由のとき`reason`（`reserved_code`・`client_in_use`・`case_number_issued`）と`fields: ["code"]`、コードの重複は`fields: ["code"]`だけ、版の競合は`reason`・`fields`なし。認可は取引先・案件の状態の読み取りより先。未認可は403 |
| 無効化 | `PATCH /api/admin/clients/{id}/status`。本文は `{active: false, version}`。有効化要求や余剰項目は受け付けず、version競合・INTは409 `CONFLICT` |
| 社員向け一覧 | `GET /api/clients`。`items`（`{id, code, name, active}`配列）と `nextCursor` を返し、有効・無効の両方を含む |
| 申請候補 | `GET /api/clients/candidates`。`items`（`{id, code, name}`配列）と `nextCursor` を返し、有効な取引先だけを含む |

ページングの上限は共通 `PAGE_LIMIT` とし、OFFSETは使わない。管理一覧の検索・状態絞り込みは要件5-7 AC-11に従う。共通エラー形式は既存API仕様に従う。取引先APIはX-8のread合算120回/分・write合算30回/分で制限し、rate middlewareのDB障害は503でfail closedにする。

## 主な入出力

| 処理 | 入力 | 出力 |
| --- | --- | --- |
| `createClientService().listAdmin` | 管理者、検索・状態・cursor・limit | Repositoryの管理DTOページ |
| `createClientService().create` | 管理者、code、name | 作成された管理DTO。Repositoryは登録と監査記録をbatchで確定 |
| `createClientService().rename` | 管理者、安定ID、name、version | 更新後管理DTO。競合・無効行・重複名はエラー |
| `createClientService().changeCode` | 管理者、安定ID、code、version | 更新後管理DTO（同じコードで版が合えば現在のDTO）。404・409（理由つき・重複・版の競合）はエラー（#410） |
| `createClientRepository().changeCode` | `ClientCodeChange`（id・version・`expectedCode`・code）、操作者・追跡ID | 更新後の管理DTO。条件を満たさず0件なら`null`。コードの一意制約違反は`DuplicateClientError`、それ以外のDBエラーはそのまま投げる。更新と監査は1つのbatch（#410） |
| `createClientRepository().findCodeLock` | 安定ID | `{ reserved, inUse, numberIssued }`。取引先がなければ`null`（#410） |
| `createClientService().deactivate` | 管理者、安定ID、`active:false`、version | 更新後管理DTO。競合・INT・既無効行はエラー |
| `createClientService().listPublic` / `.listCandidates` | 検索・cursor・limit | 社員向けページ／有効候補ページ |
| `duplicateFieldOf` | 一意制約違反のエラー（`cause`の入れ子を含む） | 重複した列を表す`"code"`・`"name"`。対象が既知の列と完全に一致しないとき、エラーでない値のときは`null`（部分一致は使わない） |
| `createClientRepository().listAdmin` / `.listPublic` / `.listCandidates` | `ClientListOptions` | コード・ID順でカーソル化された各DTOページ。検索はパラメーター化 `instr` を使う |
| `createClientRateLimitRepository().consume` | userId、`read`/`write`、現在時刻、区分の上限 | 原子的に記録した窓開始時刻と受付回数。窓が競合・逆順到着した場合も保存窓を戻さない |
| `withClientService(env, run)` | Workers環境、serviceを受け取る処理 | `createClientService`を構成してcallbackの結果を返す |
| `consumeClientApiRateLimit(env, input)` | Workers環境、利用者・bucket・現在時刻・上限 | 固定窓へ原子的に加算した結果。次窓までのRetry-After計算に必要な保存済み窓を含む |
| `canManageClients(env, userId, traceId)` | Workers環境、利用者ID、trace ID | `perm.client.manage`の会社scope判定 |
| `invalidateClientDependents` | `QueryClient`、利用者ID（`undefined`可） | 対象のキャッシュに取り直しの印を付け、表示中のクエリの再取得の完了を待つ。利用者IDがなければ検索だけを除く |

`clientRateLimit(bucket)` は `backend/src/routes/clients.ts` のroute middleware。次の固定窓までの残秒はRepositoryが返す実際の保存窓から算出し、429 `AppError` の `retryAfterSeconds` として渡す。レート状態の保存に失敗したときは `consumeClientApiRateLimit` から伝わるエラーを、routeが安全なERRORログに記録して503 `SERVICE_UNAVAILABLE` を返す。routes層からDB Repositoryを直接importせず、`withClientService`・`consumeClientApiRateLimit`・`canManageClients`のDB境界はservices層に置く。

フロントエンドでは `client-api.ts` の `fetchAdminClients`・`createClient`・`renameClient`・`changeClientCode`・`deactivateClient`・`fetchClientCandidates` がAPIを呼び、`query-keys.ts` の `clientKeys` がキャッシュキーを定義する。`ClientsManager` が一覧の検索・状態・ページ送り、登録・改名・無効化を組み立て、`ClientForm` が入力を扱う。`ClientsPage` は `ClientsManager` を配置する。登録・改名で409が返った場合はサーバーの安全な案内を表示し、フォームを閉じず入力値を保つ。

重複のエラーの出し方（Issue #412。C-217）：`ClientForm.tsx`の送信の失敗の処理は、次の順で分ける。(1) `ApiError`でなければそのまま投げる。(2) 422で`fields`があれば、これまでどおり欄ごとに出す。(3) `isConflictError`（409かつ`CONFLICT`。`SESSION_USER_MISMATCH`は含まない）で、`fields`のうち**いま描いている欄**（登録は`code`・`name`、改名は`name`）に当たるものがあれば、その欄にサーバーの文言を`type: "server"`で設定し、最初の欄へフォーカスを移す。全体のエラーは出さず、入力は残す。文言が空なら、欄ごとの既定の文を使う。(4) それ以外（`fields`なしの409、描いていない欄だけの`fields`、ほかのエラー）は、これまでどおりフォーム全体のエラーにする。欄の文は、`type`が`server`のときだけサーバーの文言を出し、それ以外は固定の入力チェックの文を出す。欄とエラーの文の結び付け（`aria-invalid`・`aria-describedby`）は`TextField`に任せ、新しい`aria`属性は足さない。

一覧の狭い幅の表示（Issue #412。C-217）：`ClientsManager.tsx`は、同じ表を1回だけ描き、CSSで切り替える（先例は`AdminChannelTable.tsx`・`AuditLogsPage.tsx`。クラスは完全な文字列で書く）。狭い幅では`table`・`tbody`・`tr`・`td`をブロックにして、行をカードにし、`thead`は読み上げ用に残して画面から隠す。部品`CellLabel`が、狭い幅だけ、各項目の前に列の名前（コード・取引先名・状態・操作）を出す。広い幅では従来の表に戻り、外枠だけが横にスクロールできる。取引先名は、空白のない50文字でも幅をはみ出さないよう`break-all`で途中で折り返す。操作の2つのボタンは、折り返せるよう`flex flex-wrap`の枠で包む。キーボードの順は、コード・名前・状態・操作のままである。「名前を変更」「無効にする」のボタンは、見た目の文字を変えず、`aria-label`に取引先名を入れる（「<取引先名>の名前を変更」「<取引先名>を無効にする」）。「取引先を登録」「次のページ」など行に属さないボタンは変えない。

コードの変更の画面（Issue #410。C-218）：`client-api.ts`は、一覧の項目を専用の`adminListItemSchema`（`codeLock`を必須。`null`か`reserved`・`in_use`・`number_issued`）で検証し、登録・改名・コード変更・無効化の応答は基本の`clientSchema`（`codeLock`なし）で検証する。`ClientsManager.tsx`の`Editor`は、登録・名前の変更・コードの変更の3種で、`ClientForm`の`key`に種類と取引先のIDを入れる（同じ取引先で名前とコードのフォームを切り替えても、入力・エラーが残らない）。`codeLock`が`null`の行（無効の行を含む）に「コードを変更」のボタン（読み上げの名前は「<取引先名>のコードを変更」）を出し、`codeLock`がある行にはコードのセルに理由の短い文を出す。`ClientForm.tsx`は`mode`ごとに欄と検証のスキーマを分け（登録はコードと名前、名前の変更は名前だけ、コードの変更はコードだけ。ほかの項目は文字で表示）、サーバーの409の`fields`は、そのモードで描いている欄だけを対象にして欄に出す。送信は、成功すれば閉じて`invalidateClientDependents`を呼ぶ。409のときは`clientKeys.all`だけを取り直し（ボタンと理由の文を最新にする）、申請・案件・検索は取り直さない。

### 既知の制限（Issue #412）

- 表をCSSでカードに切り替えた後の、読み上げの道具での表の構造（行・列の関係）は、保証できない。`CellLabel`の列名は、失われた構造を元に戻す保証にはならない。ほかの画面（S-25・S-38・S-39）と同じ扱いで、実際の読み上げは未検証である。
- 重複した欄の見分けは、DBのエラーの文の、既知の形（`UNIQUE constraint failed: clients.code`・`clients.name_normalized`）だけに頼る。D1の文面が変わると、`duplicateFieldOf`は`null`を返し、画面は`fields`なしの全体のエラーに戻る（別の欄に誤って割り当てない）。

### 既知の制限（Issue #410）

- 審査中の「案件を作る申請」で選ばれている取引先は、「案件で使用中」に含めない（C-218(8)）。承認の時点のコードで番号を付けるので、番号の食い違いは起きない。
- 版の競合の409の後、開いているフォームは古い版を持ったままになる（名前の変更のフォームも同じ）。別のIssueで扱う。
- 案件の再編集の監査（`case.edit`）の取引先の名前は、これまでどおり読んだ時点の値（C-129(3)）。コードだけを確定の時点の値に保つ。
- 本物のD1での同時の更新の確かめは#160。手元のテストは、Miniflareの上で起こりうる結果の組を限って確かめる。
- コードの重複を見分けられない場合（D1の文面が変わった場合）は、`fields`なしの全体のエラーになる。理由（`reason`）は、コードの重複には付けない。

取引先の登録・名前変更・コード変更・無効化が成功したら、`ClientsManager` の `onSuccess` から `invalidate-client-dependents.ts` の `invalidateClientDependents` を呼ぶ（#409）。対象は `clientKeys.all`（取引先の一覧・候補）、`caseRequestChoiceKeys.clients`（申請の取引先候補）、`caseRequestKeys.all`（自分の申請・審査の一覧など）、`caseKeys.all`（案件の一覧・概要・詳細など）、`searchKeys.casesAll(userId)`（検索の案件の区画）。対象のキャッシュに取り直しの印を付け、表示中のクエリは即時に取り直して完了を待ち、表示していないクエリは次に開いたときに取り直す。取引先の変更に失敗したときは呼ばず、関連キャッシュを取り直さない。

利用者IDは `useSignedInUserId` でセッションのキャッシュから読み、`invalidateClientDependents` に渡す。`undefined` のときは検索だけを対象から外し、取引先・申請候補・申請・案件は対象に含める。ほかの機能のキーは `frontend/src/features/case-requests/index.ts`・`cases/index.ts`・`search/index.ts`、`useSignedInUserId` は `auth/index.ts` の公開部分から読み、参照先の機能は取引先の機能を参照しないため循環しない。

`App.tsx` の `ClientManageRoute` はセッション取得中に待機表示を出し、権限がない場合は `NotFoundPage` を表示する。`auth-api.ts` の `SessionInfo` は `GET /api/auth/session` 専用の読み取り専用 `permissions` を持ち、ログインAPIの応答形は従来どおりに保つ。パスワード変更後の `usePasswordChange` は同じ利用者のsession cacheに現在の権限を保ってからGET sessionを再取得し、再検証の結果を反映する。再取得中に別利用者へ切り替わった場合は、前利用者の応答で新利用者のsession cacheを上書きしない。`navigation.ts` の管理メニュー項目は `perm.client.manage` を要求し、`SidebarNav` が権限に応じて表示する。画面側のチェックはサーバー認可の代替ではない。

## テストの場所

Issue #409で追加した画面のテストと補助ファイルは次のとおり。

| ファイル | 確かめること・役割 |
| --- | --- |
| `frontend/src/pages/ClientsPage.dependents.test.tsx` | #409 AC-1：登録・改名・無効化の成功後に、取引先候補・申請候補・自分の申請・審査・案件の一覧と概要と詳細・検索の案件の区画に取り直しの印が付くこと、無関係なキーは変わらないこと。改名の失敗（409・422・500）では関連キャッシュを取り直さないこと、利用者IDがないときは検索を除くこと、表示中の申請候補に新しい名前が反映されること |
| `frontend/src/test/client-dependents-harness.tsx` | `ClientChoicesProbe`が申請と同じ取得先・キーで候補を表示し、表示中の候補の取り直しを確かめる。画面のテスト向けに`clientKeys`を再公開する |
| `frontend/src/pages/SearchPage.cases.inactive-client.test.tsx` | #409 AC-2：検索の案件の結果で、無効な取引先には「（無効）」を付け、有効な取引先には付けないこと。担当部署だけが無効でも印を付けないこと（[search.md](search.md)） |

Issue #412（C-217）で追加・変更したテストと補助ファイルは次のとおり。

| ファイル | 確かめること・役割 |
| --- | --- |
| `backend/src/db/client.repository.test.ts`（新規） | `duplicateFieldOf`の単体。対象が既知の列と完全に一致するときだけ欄を返し、`cause`の入れ子もたどること。未知の対象・列名を含むだけの文・`Error`でない値は`null` |
| `backend/src/db/client.repository.db.test.ts` | 本物の一意制約で、登録・改名の重複の`DuplicateClientError.field`が`code`・`name`になること |
| `backend/src/services/client.service.test.ts` | `field`が`null`のとき、従来の文言で`fields`なしの409になること |
| `backend/src/routes/clients.test.ts`・`clients.behavior.test.ts` | 登録・改名の重複の409の`fields`（コード・名前・予約コード・無効な取引先との重複・両方の重複・同時の登録）。版の競合・`INT`の無効化の409に`fields`が付かないこと |
| `frontend/src/features/clients/ClientForm.test.tsx` | 409の`fields`が、その欄の`aria-invalid`・`aria-describedby`・フォーカスと結び付くこと。文言が空のとき既定の文。`SESSION_USER_MISMATCH`と、描いていない欄の`fields`は全体のエラー。旧「409は全体に出す」のテストは、この仕様に置き換えた |
| `frontend/src/pages/ClientsPage.test.tsx`・`ClientsPage.dependents.test.tsx` | 操作ボタンの読み上げの名前に取引先名が入ること（見た目の文字は変わらない）。登録の重複409が欄に出て、フォームが開いたままになること。ボタンの探し方は、新しい名前に直した |
| `e2e/clients.spec.ts` | 375pxの幅で、空白のない50文字の名前の取引先が横のスクロールなしにカードで出て、操作できること。広い幅では表に戻ること。`afterAll`の後始末は、`seedFile`の出力から残数を読み、すべて0であることを確かめる |
| `e2e/seeds/clients.sql`・`e2e/seeds/clients-cleanup.sql` | #412用の取引先（`[E2E_CLIENT_412]`の接頭辞・上限50文字）の追加と削除、残数の出力 |

Issue #410（C-218）で追加・変更したテストと補助ファイルは次のとおり（テスト名は`#410 AC-n: …`。データは`[UNIT_TEST_410]`・`[E2E_CLIENT_410]`の接頭辞）。

| ファイル | 確かめること・役割 |
| --- | --- |
| `backend/src/db/client.repository.db.test.ts` | 条件つきの更新（有効・無効とも変更できること、案件の参照・発行の履歴〔過年度を含む〕・`INT`・版・いまのコードの不一致では0件で行も監査も変わらないこと、重複は`DuplicateClientError`）、`findCodeLock`と一覧の`codeLock`、副問い合わせの相関（別の取引先にだけ案件がある場合）。`EXPLAIN QUERY PLAN`の記録 |
| `backend/src/db/client.code-change.concurrency.db.test.ts` | 承認が先・コード変更が先・並行の各順序（D1）。起こりうる結果の組を限り、案件番号の英字が発行時のコードであること、参照・履歴のある取引先のコードが発行後に変わらないこと |
| `backend/src/db/client.audit-atomicity.test.ts` | 監査の書き込みを失敗させると、コード・版・監査のどれも変わらないこと |
| `backend/src/services/client.service.test.ts` | 判定の順（404 → `INT` → 版 → 同じコード → 参照 → 履歴）、`reason`・`fields`・文言、同じコードの扱い、権限のない人では読み取り・書き込みを呼ばないこと |
| `backend/src/services/client.service.code-change.db.test.ts` | 先読みの直後に本物のD1へ案件が入ると、更新0件を読み直して`client_in_use`の409にすること |
| `backend/src/routes/clients.test.ts`・`clients.behavior.test.ts`・`clients.security.test.ts`・`clients.rate-limit.test.ts` | 新しいAPIの契約（200・409・404・422）、管理一覧の`codeLock`、同時の変更、認可・Origin・本文の誤り、writeの枠に数えること。`clients.security.test.ts`は、コードの入口が404であることの確かめを外した（C-218(6)。再有効化の本文を受け付けない確かめは残した） |
| `backend/src/openapi.test.ts` | 新しいルートとOpenAPIの一致 |
| `backend/src/db/case-edit.repository.db.test.ts`・`backend/src/services/case-edit.service.test.ts` | 案件の再編集の前提に足した、付け替え元・先のコードの一致と、やり直し（共通の1回、`stale`が先、2回目の崩れは`retry`）。詳細は[cases.md](cases.md) |
| `backend/test/client-code-change-fixtures.ts` | コードの変更のテストの取引先の用意と、行・監査の写し（テスト部品） |
| `frontend/src/features/clients/ClientForm.test.tsx`・`client-api.test.ts` | モードごとの欄・検証、409の`fields`の割り当て、`changeClientCode`と一覧の項目の検証 |
| `frontend/src/pages/ClientsPage.test.tsx`・`ClientsPage.dependents.test.tsx` | ボタンと理由の文の出し分け、保存後の一覧の更新、409のときの一覧の取り直し、同じ取引先での名前とコードのフォームの切り替え、成功後の取り直し。`ClientsPage.test.tsx`の「コードを変更」のボタンが無いことの確かめは、`INT`の行だけに狭めた（C-218(6)） |
| `e2e/clients.spec.ts`、`e2e/seeds/clients.sql`・`clients-cleanup.sql` | 管理者が未使用の取引先のコードを変えると再読み込みなしで一覧に出ること、案件で使う取引先にはボタンがなく理由の文が出ること。`[E2E_CLIENT_410]`のデータの追加・削除・残数0の確認 |

関連テストは `backend/src/routes/clients.test.ts`・`clients.behavior.test.ts`・`clients.security.test.ts`・`clients.rate-limit.test.ts`、`backend/src/db/client.repository.db.test.ts`・`client-rate-limit.repository.db.test.ts`・`client.audit-atomicity.test.ts`、`backend/src/services/client.service.test.ts`、`backend/src/lib/client-rules.test.ts`、`backend/src/openapi.test.ts`、`frontend/src/features/clients/client-api.test.ts`、`frontend/src/pages/ClientsPage.test.tsx`、`frontend/src/clients-route.test.tsx`、`frontend/src/features/app-shell/navigation.test.ts`・`SidebarNav.session.test.tsx`、`frontend/src/features/auth/hooks/usePasswordChange.test.tsx`、`e2e/clients.spec.ts`。E2Eは専用の架空role/user/client fixtureと自己cleanupを用い、setup前提を保持する。Playwright workerは1に固定する。INT初期行の確認を含む先行5テストファイル33件はテスト専用D1でGreen。レート制限の検証には別途 `clients.rate-limit.test.ts` と `client-rate-limit.repository.db.test.ts` を追加した。テスト専用DB以外へは適用していない。

先行Green結果は当時の画面11件、候補navigation 16件、Sidebar 1件、URL guard 3件。重複登録409の安全な案内と入力保持も確認した。これらは途中時点の個別結果であり、最終合否には追加検証後の全体結果を使う。

品質計測の途中では、658変異中433検出・153生存・72 NoCoverage、65.81%で基準80%に達しなかった。Stryker 10.0.0の0件テスト時の誤分類と、明示`testFiles`が静的変異の起動を遅らせる制限を切り分け、公式修正版10.1.1へ更新した。同じテスト集合をVitest `include`・`related=false`で選び、製品・対象・閾値を変えず、公開動作を確認するテストを追加した。

最終QAは全体チェック106ファイル1179件、開発形式E2E55件、ローカル本番形式CSP E2E9件が成功した。重要15source・658変異の公式スコアは81.53%（Killed 534 / 有効分母655）で、Survived 108・NoCoverage 13・RuntimeError 3・Timeout 0。RuntimeError 3件は変異によるHonoのroute初期化失敗2件とZod schema初期化失敗1件で、公式分類のまま保持し、手動のKilled補正や対象除外は行っていない。元658変異の署名を保持した。追加8ケース後も製品・依存・設定のハッシュが不変であるため、直前のbuild・E2E・画面確認結果を再利用した。独立最終コードレビューは重大0・軽微0。検証用の起動物を終了し、使い捨て設定は既存値を読まず再生成済みである。親#145の実結合と#189の利用者との最終動作確認は、この子のQA合格とは別に行う。

## 関係するIssue・ADR

- Issue #192：取引先マスタ先行実装
- Issue #409：取引先の変更成功後に申請・案件・検索も取り直し、検索の案件の結果にも無効な取引先の印を表示する
- Issue #412：取引先の管理の画面を仕様に合わせる（スマートフォンのカード表示・ボタンの読み上げの名前・重複エラーを欄の近くに出す）。決定は[C-217](../requirements/decision-register.md)
- Issue #410：取引先のコードを、条件つきで変えられるようにする（新しいAPI・画面・監査・案件の再編集の前提の追加）。決定は[C-218](../requirements/decision-register.md)
- Issue #145：コード編集条件と案件・採番履歴への最終結合確認。#146・#147・#150・#410は完了。残りは全13ACの確認
- Issue #189：全体確認と完了判断
- ADR-0006：安定IDとカーソルページング
- ADR-0012：サーバー側で毎回認可する
- ADR-0018：`INT` 初期登録専用migrationの手作成例外
- 要件X-8：取引先APIの利用者単位レート上限
