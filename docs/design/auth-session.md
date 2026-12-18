# 設計書：ログイン・認証情報・セッション・試行制限

Issue #120（親 #108）と #123 で実装した、ログイン（S-02）・ログアウト・セッション・本人のパスワード変更・再認証・試行制限・掃除・既定拒否の設計。コードは書き写さず、ファイル名・関数名で指す。

## 目的

- 社員IDとパスワードでログインし、Cookieのセッションで本人を確かめる（0-2 AC-1〜AC-7）
- ログインしていない人には、公開の許可リスト以外のAPIを使わせない（既定拒否。0-2 AC-3、ADR-0012）
- 初回パスワードのままの利用者には、パスワードの変更が済むまで、ほかのAPIを使わせない（0-3 AC-5）
- 本人によるパスワード変更（0-3 AC-1〜5・AC-10・AC-11）と、後続の重要な操作で使う再認証（0-5）を提供する
- ログインの総当たりを、接続元単位の受付枠と社員ID単位の待ち時間で抑える（C-150。ADR-0008）
- 期限切れのセッションと古い試行制限の行を、Cronで掃除する
- 範囲外：TOTP（#122）、管理者によるパスワード再発行（#127）、アカウント無効化に伴う全セッション失効（別Issue）、実際の業務操作への再認証の組み込み（各業務Issue）、共通レイアウト（S-01。#121）

## 重要な境界

#245（C-228）で、`PasswordChangeForm.tsx` の初回と通常のパスワード変更に離脱の確認を追加した。成功直後の遷移の前に見張りを解除し、パスワードと再認証の入力は端末に保存しない。 [離脱の確認の設計書](drafts.md)

- ログインは2段で、第二要素（TOTP）を挿入できる位置を作ってある。**#122が入るまで、全体管理者もパスワードだけでログインできる**（ADR-0009の「全体管理者はTOTP必須」は未実装）。このため、**#122が入るまで、本番に出さない**
- 初回パスワード（`must_change_password`）の利用者はログインできるが、ゲート許可リスト（ログアウト・セッション確認・`PUT /api/me/password`）以外は`403 PASSWORD_CHANGE_REQUIRED`になる。変更APIは認証必須であり、公開の許可リストには加えない。S-03は変更フォームとログアウトを表示し、成功後ホームへ移る

## ファイルと役割

### バックエンド

| ファイル | 役割 |
| --- | --- |
| `backend/src/routes/auth.ts` | `authRoutes`。`POST /login`・`POST /reauthenticate`・`POST /logout`・`GET /session`（すべて`no-store`）。Cookieの設定と削除、`LOGIN_THROTTLE_KEY`未設定時の503、接続元キーの算出をここで行う。認証情報処理は`WithCredentials`で受け取る |
| `backend/src/routes/me.ts` | `meRoutes`。`PUT /password`を登録し、JSON検証・認証済み主体・現在セッション・設定・接続元キーを`changePassword`へ渡す。初回変更中も使えるよう、共通middlewareのゲート許可に含める |
| `backend/src/services/auth.service.ts` | `verifyFirstFactor`（第一要素の確認。セッションは作らない）・`issueSession`（セッションの発行）・`login`（この2つ＋再ハッシュ）・`logout`・`admitSource`（接続元の受付枠）・`cleanupExpired`・`authCleanupJob`（Cronのジョブ）。`createAuthDeps`が時刻・待ち・乱数・パスワードの計算を束ねる（テストが差し替える） |
| `backend/src/services/credentials.service.ts` | `changePassword`・`reauthenticate`が本人確認・規則判定後の処理をまとめる。内部の`checkPassword`は共通接続元受付枠・社員ID単位の遅延・現在のパスワード照合・失敗記録を行う。`assertRecentReauth`は業務Serviceから再認証の有効期限を確かめる |
| `backend/src/db/credential.repository.ts` | `createCredentialRepository`・`withCredentials`。現在の認証情報取得、試行失敗記録、パスワード変更と再認証時刻の条件付き更新を提供する。変更ごとの監査・社員ID失敗数リセット・他セッション失効を同じD1 `batch`にまとめる |
| `backend/src/lib/password-policy.ts`・`password-denylist.ts` | `isPasswordAllowed`が共通の構成判定と禁止判定を組み合わせてサーバー側で最終検証する。`password-denylist.ts`は既存の公開入口を保つ再exportで、判定定義は`shared/password-rules.ts`に置く |
| `backend/src/lib/session-policy.ts` | セッション期限判定とCookieの共通属性を定義する。`SESSION_COOKIE_ATTRIBUTES`は`Path=/`・`Secure`だけを共有し、`HttpOnly`・`SameSite`・`Max-Age`はCookieを設定する呼出元が個別に指定する |
| `backend/src/services/session.service.ts` | `resolveSession`。トークンからログイン中の利用者を求める（期限は読み取り時に判定。最終操作の時刻は1分に間引いて更新）。任意の第4引数`expectedUserId`（画面の想定する利用者）が渡され、有効なセッションの利用者の ID と一致しないときは、最終操作の時刻を更新せずに、`SessionUserMismatch`（`{ mismatch: true }`）を返す（Issue #298。下の「画面の利用者とセッションの利用者の食い違い」） |
| `backend/src/db/auth.repository.ts` | `createAuthRepository`・`withAuth`。受付枠の確保（`acquireSourceSlot`）、社員IDの失敗数（`readAccountThrottle`・`recordLoginFailure`）、利用者の検索（`findLoginUser`）、セッションの作成（`createSession`）、再ハッシュの置き換え（`updatePasswordHashIfUnchanged`）、ログアウト（`revokeSession`）、掃除（`deleteExpiredSessions`・`deleteExpiredLoginAttempts`）、ロックの監査（`recordRateLimited`） |
| `backend/src/db/session.repository.ts` | `createSessionRepository`・`withSessions`。セッションの読み取り（`findSession`）と最終操作の更新（`touchSession`）。失効の文`revokeAllForUserStatement`・`revokeOthersForUserStatement`（文を返すだけで、実行しない）。後者は`credential.repository.ts`がパスワード変更batchで実行する |
| `backend/src/db/audit-log.repository.ts` | 既存の`auditLogInsert`に加えて、`auditLogInsertForSession`（セッションがあるときだけ書く条件付きの監査。ログインの成功・ログアウトで使う） |
| `backend/src/lib/session-middleware.ts` | `loadSession`・`noStoreForProtected`・`requireAuth`・`requirePasswordChanged`。公開の許可リストと、ゲートの許可リストをここに持つ。`loadSession`は、`X-Expected-User-Id`を読んで`resolveSession`に渡し、食い違いなら`no-store`を付けて409`SESSION_USER_MISMATCH`を投げる（Issue #298）。使えないセッションでもCookieは消さない（Issue #383。「セッション」） |
| `shared/session-user-header.ts` | 画面が想定する利用者を伝える要求ヘッダーの名前`EXPECTED_USER_ID_HEADER`（`X-Expected-User-Id`）の定義元。バックエンドと画面（`frontend/src/services/api-client.ts`）が、同じ名前を参照する（Issue #298） |
| `backend/src/lib/session-policy.ts` | Cookie名`SESSION_COOKIE`（`__Host-session`）、無操作30分・ログインから24時間・最終操作の更新間隔1分の定数、`isSessionExpired` |
| `backend/src/lib/session-token.ts` | `generateSessionToken`（32バイトの乱数のbase64url）・`hashSessionToken`（SHA-256の16進。DBの`sessions.id`） |
| `backend/src/lib/throttle-policy.ts` | 試行制限の値（`SOURCE_WINDOW_MS`・`SOURCE_LIMIT`・`SOURCE_LOCK_MS`・`ACCOUNT_RESET_MS`）、`accountDelayMs`・`retryAfterSeconds` |
| `backend/src/lib/source-key.ts` | `normalizeSourceIp`（IPの正規化）・`hmacKey`・`accountBucketKey`・`sourceBucketKey`（接続元不明時の扱い） |
| `backend/src/lib/trace-id.ts` | `traceIdOf`。`X-Request-Id`を使うが、`[A-Za-z0-9._-]`の1〜64文字だけを受け付け、それ以外は新しいULIDにする |
| `backend/src/lib/password.ts` | 既存の`hashPassword`・`verifyPassword`に加えて、`needsRehash`・`verifyPasswordConstantCost`（ログイン用の検証）。scryptの`maxmem`指定を含む（ADR-0007） |
| `backend/src/lib/app-error.ts`・`backend/src/lib/error-handler.ts` | エラーコード`INVALID_CREDENTIALS`（401）・`PASSWORD_CHANGE_REQUIRED`（403）を追加（Issue #298で`SESSION_USER_MISMATCH`（409）も追加）。`RATE_LIMITED`の`details.retryAfterSeconds`は、本文に出さず`Retry-After`ヘッダーにだけ出す |
| `backend/src/lib/audit-actions.ts` | 操作の種類に`auth.login`・`auth.logout`・`auth.rate_limited`・`setup.rate_limited`を追加 |
| `backend/src/lib/logger/logger.ts` | DBのエラー（SQLとパラメータを含む）を、固定の文言にして出力する（下の「ログ」） |
| `backend/src/app.ts`・`backend/src/index.ts` | `/api/*`の既定拒否の組み立て、`/api/auth`・`/api/me`・`/api/setup`の組み込み、Cron（`authCleanupJob`）の登録 |
| `backend/src/config.ts` | `loadConfig`が`loginThrottleKey`を読む。未設定・形式不正（43文字のbase64urlでない）は`null` |
| `backend/db/schema.ts`・`backend/db/migrations/0004_add_sessions_login_attempts.sql` | `sessions`・`login_attempts`（下の「テーブル」） |
| `wrangler.jsonc` | `triggers.crons`に`17 18 * * *`。本番への適用は利用者のデプロイ後 |

### フロントエンド

| ファイル | 役割 |
| --- | --- |
| `frontend/src/pages/LoginPage.tsx` | 画面S-02（`/login`）。部品を組み合わせるだけ。ログイン済みなら`/`へ移る。未ログインでも見えるよう、`HealthStatus`と`SetupEntryLink`もここに置く |
| `frontend/src/pages/HomePage.tsx` | ログイン後のホーム（`h1`「ホーム」と`WelcomeMessage`）。枠（`main`）と、ログイン済みの確認は、`App.tsx`のレイアウトルート（`RequireAuth`→`AppShell`）が持つ（#121。[app-shell.md](app-shell.md)） |
| `frontend/src/features/auth/components/LoginForm.tsx` | 入力フォームと送信。401（`INVALID_CREDENTIALS`）・429・422・通信エラー・その他で文言を分ける。どちらが違うかは示さない |
| `frontend/src/features/auth/components/RequireAuth.tsx` | `AppShell`を包む外側のガード。ログイン済みのときだけ中身を出す。`UNAUTHENTICATED`なら`/login`へ。確認中・確認できない・`mustChangePassword`は枠なしで`PageLayout`に包み、後者は`PasswordChangePending`からS-03のフォームを出す。成功の後の出力（初回のパスワード変更の分岐と子）は、同期で読んだ利用者のID（`useSignedInUserId`）をkeyにして作り直し、そのIDがセッションの内容と一致しない間は中身を出さず「確認中です」だけを出す（Issue #284。下の「利用者の切り替え」） 【#355（C-215）：`sessionGateOf` と見張りの信頼で、一時的な取り直しの失敗で子を保つ場合と、隠す場合を分ける。初回変更の枝にも知らせを置く。下の「セッションの取り直しの失敗の分け方」】 |
| `frontend/src/features/auth/user-switch-guard.ts` | 利用者の切り替えの見張り`installUserSwitchGuard`（`main.tsx`で1回だけ登録。解除の関数を返す）と、セッションの公開`publishSession`（古いセッションの取得を取り消してから書く。`useLogin`が使う）。`features/auth/index.ts`から公開する（Issue #284）。【Issue #298】`installUserSwitchGuard`は、第2引数`onOtherUser`（別の利用者に替わったときに呼ぶ関数。`main.tsx`が切り替えの読み込み直しの入口を渡す）を受け取り、別の利用者を見つけたとき、キャッシュを捨てる前に`reportOtherUser`を通して呼ぶ 【#355：セッションのキーの比較 `isSessionKey` を同じ認証機能の見張り `session-trust.ts` に公開し、比較の定義を共有する。切り替えの動きは変えない】 |
| `frontend/src/services/api-client.ts` | 【Issue #298】要求のインターセプターで、`setExpectedUserIdProvider`に登録された関数が返す利用者の ID を、`X-Expected-User-Id`（名前は`shared/session-user-header.ts`）に付ける（`api-client`は機能を知らない）。応答のインターセプターで、409 `SESSION_USER_MISMATCH`を、`setSessionUserMismatchHandler`に登録された処理へ渡し、エラーはそのまま呼び出し元へ返す（もみ消さない）。判定の関数`isSessionUserMismatchError`を公開する（競合の`isConflictError`とは、コードで区別する）。【Issue #391（C-213）】読み取りの失敗を待たせるかを決める方針の登録口`setReadFailurePolicy`と、待たせない要求の印`readFailureMode: "immediate"`を足した。待たせた GET の送り直しも`apiClient`を通るので、想定の利用者のヘッダーは送る時点の値で付け直し、401・409 の処理は送り直しの内側で1回だけ動く（[access-loss.md](access-loss.md)の「覆いの間の通常の読み取りの失敗」） |
| `frontend/src/features/auth/document-user.ts` | 【Issue #298。ADR-0035】文書（ページ）の利用者。`installDocumentUser`（`main.tsx`が、見張りより前に1回呼ぶ。解除の関数は覚えた利用者を忘れる）、`getDocumentUserId`、要求に付ける想定の利用者を決める`expectedUserIdFor`（GET `/auth/session`・POST `/auth/login`には付けない）、別の利用者に替わったと分かったときに入口を呼ぶ`reportOtherUser`（文書の間に1回だけ）。最初に確定した利用者を、401・ログアウト・切り替えでも変えない。【#391】セッションの取得のパスは、`auth-api.ts`の定数`SESSION_PATH`を参照する（動きは変えない） |
| `frontend/src/features/auth/session-user-mismatch-handler.ts` | 【Issue #298】409 `SESSION_USER_MISMATCH`を受けたときの処理。`createSessionUserMismatchHandler`（`main.tsx`が`setSessionUserMismatchHandler`に渡す）・`confirmSessionUserAfterMismatch`（進行中の取り直しに合流する。資格の確かめ（`useCaseAccessLoss.ts`）も使う）。結果は`switched`・`same`・`unauthenticated`・`unknown`（型`SessionUserOutcome`）。`same`が続けて3回目で`unknown`、30 秒で数え直す。`features/access-loss`は取り込まず、入口は関数で渡される。【#391】`isSessionUserConfirmationRequest(request)`：409 の後の取り直しが進行中で、要求が GET の`SESSION_PATH`なら真（`index.ts`から公開。`main.tsx`が、覆いの間の読み取りの失敗の方針に渡し、その失敗を待たせない） 【#355：`confirmSessionUserAfterMismatch` が `beginSessionConfirmation` で確かめの始まりと終わりを見張りに知らせる。合流・回数・結果の判定は変えない。取得の実際の決着までの追跡は `session-trust.ts` が持つ】 |
| `frontend/src/lib/refetch-answer.ts` | 【Issue #298】取り直しの答えの見分け`refetchAnswerOf`。取り直しの間にその Query に届いた更新の種類（取得の成功・失敗・手での書き換え）から、`data`・`error`・`none`を返す。手での書き換えと取り消しの重なりを答えと見誤らない。`auth`と`cases`が共通で使う |
| `frontend/src/features/auth/components/LogoutButton.tsx`・`PasswordChangePending.tsx`・`WelcomeMessage.tsx` | ログアウトのボタン（共通レイアウトではアバターメニュー内に置く）、初回変更フォームと成功後ホームへの移動、ようこそ表示と案内文 |【Issue #239：`LogoutButton`は、入力中の変更があるとき、ログアウトのAPIの前に確認を出す。失敗の案内は`LogoutFailureNotice`（共通レイアウト）、ログイン画面の案内は`DraftCleanupNotice`。詳細は[drafts.md](drafts.md)。元の記述は残す】
| `frontend/src/features/auth/hooks/useSession.ts`・`useLogin.ts`・`useLogout.ts` | セッションの取得、ログイン、ログアウト（成功したら`queryClient.clear()`して`/login`へ） |【Issue #239：`useLogout`に`mutationKey`（`authKeys.logout`）を付け、成功時にその利用者の端末の下書きを消す。`useSignedInUserId`（キャッシュの`user.id`を購読して返す）を足した。元の記述は残す】
| `frontend/src/features/auth/api/auth-api.ts`・`query-keys.ts` | `SessionInfo`型と`fetchSession`・`login`・`logout`・`changePassword`・`reauthenticate`。共通の`apiClient`を使い、ログイン時の`reauthenticatedAt`は`null`。【#391】セッションの取得のパスの定数`SESSION_PATH`（取得・409 の後の確かめの見分け・想定の利用者のヘッダーの見分けが参照する1か所）と、復元の守りの直接の確かめ専用の`fetchSessionForVerification()`（`readFailureMode: "immediate"`。覆いの間でも失敗を待たせない）を足した。`fetchSession()`は引数を取らないまま（Query の`queryFn`にそのまま渡されても、Query の文脈・中断の信号を読まないため）。接続先と応答の検証は、内部の`readSession`で共有する |
| `frontend/src/features/auth/schemas/password-change-form.ts`・`components/PasswordChangeForm.tsx` | `createPasswordChangeSchema`は`shared/password-rules.ts`の構成・禁止判定を使い、確認欄と画面固有の項目エラーも検証する。これは入力時の案内であり、確定処理ではサーバーが`isPasswordAllowed`で再検証する。`PasswordChangeForm`は共有する長さ定数から説明を表示し、確認欄は送信しない |
| `frontend/src/features/auth/login-generation.ts` | 【Issue #151（レビュー4回目 R3）】ログインの世代。`renewLoginGeneration`は、`useLogin`がログインの成功のたびに（セッションを書く前に）呼び、同じ端末のタブが共有する`localStorage`へ新しい乱数を書く（先に消してから書く。書けない失敗は`reportError`に渡し、ログインは進める）。`readLoginGeneration`は、いまの世代（記録が無ければ`null`、参照を拒まれる端末では一定の値）を返す。トークン・セッション ID とは関係のない値で、認証には使えない。別のタブで同じ利用者がログインし直したことを、元のタブが見分けるために使う（いまの利用者は、本人の案件のアーカイブの記録`case-own-archive.ts`。詳しくは[access-loss.md](access-loss.md)） |
| `frontend/src/features/auth/hooks/usePasswordChange.ts` | `usePasswordChange`が`changePassword`を呼び、成功した`SessionInfo`でセッションQueryを更新する |
| `frontend/src/pages/PasswordChangePage.tsx` | 通常変更（S-04）。`safeReturnPath`でアプリ内の戻り先を選び、成功・キャンセル後に戻る。直接訪問や不正な戻り先はホームへ戻す |
| `frontend/src/features/auth/ReauthProvider.tsx`・`hooks/useReauth.ts`・`components/ReauthDialog.tsx` | `ReauthProvider`が`withReauth(title, operation)`を提供する。再認証済み5分以内なら操作を直ちに実行し、それ以外は一つのダイアログで再認証してから操作する。キャンセル・ルート移動・認証切れでは保留操作を破棄し、遅延応答から操作を実行しない |
| `shared/password-rules.ts` | パスワードの長さ定数、本人識別子の最小部分一致長、禁止一覧、構成判定`isPasswordCompositionAllowed`、禁止判定`isDeniedPassword`と`PasswordIdentity`を定義する。バックエンド・フロントエンドから参照される共通定義で、画面側の確認・エラーは各フォームに残す |
| `shared/reauth-policy.ts` | 再認証の有効期間`REAUTH_VALIDITY_MS`を定義する。`credentials.service.ts`と`ReauthProvider.tsx`が同じ境界を参照する |
| `frontend/src/features/auth/schemas/login-form.ts` | 入力チェック（空でないこと） |
| `frontend/src/features/auth/unauthenticated-handler.ts` | 401の共通処理。`code`が`UNAUTHENTICATED`のときだけ、セッションのキャッシュを捨てて`/login`へ移る（`INVALID_CREDENTIALS`では移らない）。`frontend/src/main.tsx`が`setUnauthenticatedHandler`で1回だけ登録する（そのためルーターを部品の外で作る） |
| `frontend/src/components/SecretField.tsx` | 秘密の入力欄（表示の切り替え）。setupと共通にするため`features/setup/components/`から移した。表示切替の名前・`autoComplete`はpropsで渡す |
| `frontend/src/features/auth/session-trust.ts` | 【#355。C-215】`isTransientSessionFailure`・`sessionGateOf` による表示の判定と、`installSessionTrust` による信頼・確かめ由来の取得の見張り。Query は読むだけ。状態と移り方は下の専用の節 |
| `frontend/src/features/auth/components/SessionCheckFailureNotice.tsx` | 【#355】取得済みのセッションの取り直しの一時的な失敗を知らせる。`Alert` の `role="status"` と「確認し直す」。表示の条件・文言はこの部品が持ち、ほかの機能へは `index.ts` から公開 |
| `frontend/src/main.tsx` | 【#355】確かめが始まりうる前、描画の前に、画面と同じ QueryClient で `installSessionTrust` を同期で 1 回だけ登録する。`features/auth/index.ts` を通す |
| `frontend/src/App.tsx` | 【#355】権限つきの 7 つのガードは、取得済みのデータがあればその権限で表示を続ける。中身を隠すかは外側の認証の枠が決める |

## テーブル

詳細な列は`backend/db/schema.ts`と`docs/requirements/data-model.md`が正。

- `sessions`：`id`（トークンのSHA-256の16進。トークンは保存しない）・`user_id`・`created_at`・`last_active_at`・`reauthenticated_at`（再認証の有効期間判定に使う）・`revoked_at`。索引は（`user_id`, `created_at`）
- `login_attempts`：主キーは（`bucket_type`, `bucket_key`）。`bucket_type`は`'source'`（ログインの接続元）・`'account'`（社員ID）・`'setup_source'`（初回セットアップの接続元）のCHECK制約。`bucket_key`は`HMAC-SHA256(LOGIN_THROTTLE_KEY, 値)`の16進で、生のIP・社員IDは保存しない
  - 接続元（`source`・`setup_source`）が使う列：`attempt_count`（受付数。成功も数える）・`window_started_at`・`locked_until`
  - 社員ID（`account`）が使う列：`failed_count`・`last_failed_at`
  - 全行：`updated_at`（最後に更新した時刻。掃除が使う）。索引は`updated_at`

## ログインの流れ

`POST /api/auth/login`（`routes/auth.ts`→`login`）の順序。

1. 入力の形（社員ID 1〜64文字、パスワード 1〜1024文字）の検証で422。社員ID・パスワードの規則（文字種など）は確かめない（規則に合わない入力も、存在しない社員IDと同じ401にして、規則を推測させないため）
2. `LOGIN_THROTTLE_KEY`が未設定・不正なら503
3. 接続元のキーを求める（`sourceBucketKey`。下の「接続元の特定」）。特定できなければ503
4. **接続元の受付枠を確保する**（`admitSource`→`acquireSourceSlot`）。**ハッシュの計算・利用者の検索より前**に行う。取れなければ429と`Retry-After`
5. 社員IDのキーの状態を読み、失敗数に応じた待ち時間だけ待つ（`deps.sleep`）。ロックはしない
6. 利用者を探し、`verifyPasswordConstantCost`で検証する。存在しない・無効な利用者は保存値なし（`null`）で呼び、現行パラメータのダミーの計算を1回行う
7. 失敗：社員IDの失敗数の加算と監査`auth.login`（失敗。`detail`は`reason`のみ。`unknown_user`・`inactive_user`・`wrong_password`）を1つの`db.batch`で確定し、401`INVALID_CREDENTIALS`。存在しない・無効・誤りで応答は同一
8. 成功：`issueSession`が新しいトークンを毎回発行し（固定化対策）、`createSession`で確定する。応答は`{ user: { id, displayName }, mustChangePassword }`と、`__Host-session`のSet-Cookie
9. `needsRehash`なら、成功の後で`hashPassword`し直して`updatePasswordHashIfUnchanged`で置き換える。失敗はログに残し、ログインは成功のまま（C-148）

### 2段ログインと#122の拡張点

- `verifyFirstFactor`は、社員ID・パスワードを確認して`VerifiedUser`を返すだけで、セッションを作らない。`issueSession`は`VerifiedUser`からセッションを作る。**#122は、この2つの間に、全体管理者に対する第二要素の確認を挿入する**。`login`は2つを続けて呼ぶ入口である
- 第二要素を足しても、失敗の記録・受付枠・時間差対策は第一要素の側で済んでいるため、変更しない

### セッションの作成の競合対策

`createSession`は、**検証したときのパスワードのハッシュと有効状態が、確定の時にも一致する場合だけ**セッションを入れる（`INSERT INTO sessions ... SELECT ... FROM users WHERE id=? AND password_hash=? AND is_active=1`）。同じ`db.batch`に、監査（セッションが入ったときだけ）・社員IDの失敗数のリセット・古いセッションの失効（提示されたCookieのセッション）を入れる。挿入が0件（検証と確定の間にパスワードの変更・無効化があった）なら、401`INVALID_CREDENTIALS`にする。別の端末のセッションは残す（0-2 AC-6）。

## セッション

- Cookie：`__Host-session`。`HttpOnly`・`Secure`・`SameSite=Lax`・`Path=/`・Domainなし・`Max-Age=86400`。`__Host-`は、Domainの指定を禁じ、`Secure`・`Path=/`を必須にするため選んだ（決定D-4）
- 値：32バイトの乱数のbase64url（43文字）。DBには`hashSessionToken`のSHA-256だけを保存する
- 有効期限（`isSessionExpired`。読み取り時に判定）：失効済み（`revoked_at`）、最終操作から30分、ログインから24時間のどれかで切れる。ちょうど30分・24時間で切れる
- 最終操作の更新（`resolveSession`）：前回の更新から1分以上たったときだけ`touchSession`（`last_active_at`が読んだ値のままのときだけ更新）。失敗しても認証の結果は変えず、`warn`を出す。無操作30分の判定が最大1分ずれる（C-149）
- 無効化された利用者（`is_active`が偽）のセッションは使えない
- 使えないCookie（失効・期限切れ・偽物・存在しないトークン）が付いてきたときは、`loadSession`は`principal`を`null`にして先へ進み、保護された経路は401`UNAUTHENTICATED`で拒否する。**`loadSession`はCookieを設定も削除もしない**（どの経路でも）。消す応答が、後からログインした別のセッションのCookieを消しうるため。Cookieを消すのは、失効が確定した後の`POST /api/auth/logout`のハンドラだけ（DBの失敗で500のときは消さない）。使えないCookieはブラウザに残り、`Max-Age=86400`で自然に消えるまで送られ続け、そのたびに拒否される【Issue #383（C-211。[ADR-0037](../adr/0037-keep-cookie-on-invalid-session.md)）で置き換えた。以前は、`loadSession`がCookieを削除していた。元の記述は残す：使えないCookieが付いてきたときは、`loadSession`がCookieを削除する。ただしログアウトでは、失効が確定した後にハンドラが消す】
- `GET /api/auth/session`とログイン成功応答は`SessionInfo`を返す。`user`にはID・表示名・社員IDを含み、`reauthenticatedAt`はログイン直後・未再認証では`null`、再認証済みならUTC ISO 8601時刻になる。未ログインのsession確認は401`UNAUTHENTICATED`。
- `GET /api/auth/session`の`permissions`は、管理メニューの表示の制御に使う権限IDの一覧（`backend/src/routes/auth.ts`）。取引先管理・アカウント管理・部署管理の権限に加えて、**Issue #131で`perm.channel.request.approve.owner`を足した**。全体管理者と、いずれかの部署のオーナーに載る（`authorizer.ts`の`canReviewChannelRequests`。中で`reviewerFactsOf`を使い、`resolvePermissions`と同じ条件にする）。部署のオーナーに載るのはこの権限だけで、取引先管理などの権限は載らない。これは表示の制御であり、認可はサーバーが申請ごとに行う（[channel-requests.md](channel-requests.md)） **Issue #128（128-c）で`perm.workspace.manage`を足した**。いずれかの部署のオーナー（部署の範囲で`perm.workspace.manage`を持つ）に載る（`authorizer.ts`の`canManageAnyDepartment`。候補の部署を本人の部署範囲の割り当てから取り、判定は`resolvePermissions`で行う）。全体管理者は、オーナーに任命された部署があるときだけ載る。用途は、社員一覧（S-20）に、オーナーにだけ「自分の退職処理の申請」のリンクを出す表示の制御だけ。認可は各API（申請の作成は対象の今の部署の範囲で、Serviceが毎回確かめる。[accounts.md](accounts.md)）。権限の一覧（権限ID）は増やしていない（決定記録 C-177） **Issue #156で`perm.audit_log.view`を足した**。全体管理者だけに載る（`audit-log.service.ts`の`canViewAuditLogs`。拒否の記録を出さない`can`を使う）。用途は管理メニュー「監査ログ」と`/audit-logs`の表示の制御だけで、認可は検索のAPIが毎回行う（[audit-logs.md](audit-logs.md)）。あわせて、`SessionPrincipal`（`session.service.ts`の`resolveSession`が返す）に`sessionId`を足した。閲覧の記録を、セッションが今も有効であることの確認と同じ`db.batch`で行うためで、応答・ログには出さない **Issue #143の143-bで、`perm.channel.edit`・`perm.channel.delete`を足した**。どちらも全体管理者と、いずれかの部署のオーナーに載る（`authorizer.ts`の`canManageAnyChannel`。中で`canInAnyScope`を使い、会社の範囲か、本人の部署範囲の割り当てのいずれかの部署で、`resolvePermissions`が権限を持つかを見る。無効・存在しない利用者は載らない）。用途は、管理メニューの「チャンネル管理」（S-39。`perm.channel.edit`）とサイドバーの「アーカイブ」（S-38。`perm.channel.delete`）の表示の制御と、画面のガードだけ。認可は`/api/admin/channels`・`/api/admin/deleted-items`が毎回行う（[channels.md](channels.md)）。既存の応答に必須の項目は足していない（`permissions`の値が増えただけ） **Issue #418で、`perm.channel.folder.manage`を足した**。全体管理者と、いずれかの部署のオーナーに載る（`routes/auth.ts`が、既存の`canManageAnyChannel`に権限IDを渡して判定する。無効・存在しない利用者は載らない）。用途は、管理メニュー「部署」＞「共通フォルダ」（S-32）の入口の出し分けと、S-32 のガードだけ。S-32 は、あわせて`perm.workspace.create`の有無で、全体管理者の画面（会社直属と全部署から選ぶ）とオーナーの画面（本人の部署だけ）を分ける。認可は共通フォルダの API が毎回行う（[channel-folders.md](channel-folders.md)）。`perm.channel.edit`を流用しなかったのは、既存のメニューのテストの期待が変わり、意味も違うため。`frontend/src/features/auth/api/auth-api.ts`の許可リストにも足した。既存の応答に必須の項目は足していない（`permissions`の値が増えただけ）

### ログアウト

- `POST /api/auth/logout`：提示されたCookieのセッションだけを対象に、失効（`revoked_at`）と監査`auth.logout`を**同じ`db.batch`**で確定する。DBの失敗は500のまま伝え、Cookieは消さない。確定後にCookieを消して204
- Cookieなし・偽物・失効済みは、DBを変えずCookieを消して204（べき等）。許可リストに入れてあるため、期限切れでも呼べる

### 失効の関数と呼び出し元

`revokeAllForUserStatement`（その利用者の有効なセッションをすべて失効させる）と`revokeOthersForUserStatement`（現在のセッションを除く）は文を返す。後者は`credential.repository.ts`がパスワード変更の`db.batch`で実行する。前者は再発行（#127）・無効化のIssueで使う。失効の書き込みが失敗したら、成功扱いにせずエラーにする（ADR-0008）。 再発行（#127）では `account.repository.ts` が前者を認証情報の更新や監査と同じ `db.batch` に入れる。

再発行の確定時と失敗後の読み直しでは、`credential.repository.ts` が公開する `sessionCondition` で操作者のセッションを確かめる。確定にはハッシュ計算後の時刻、読み直しにはその時点の時刻を使う。

## 利用者の切り替え（Issue #284。表示の側）

同じ画面を開いたまま利用者が替わる（Aのセッションが切れ、同じタブでBがログインする）と、Bの応答が届くまでの間、Aのデータがキャッシュや画面の状態から表示されえた。これを防ぐ。判断は[ADR-0030](../adr/0030-clear-cache-on-user-switch.md)、決定記録はC-187。

### 処理の流れ

1. `main.tsx`が、401の共通処理の登録の隣で、`installUserSwitchGuard(queryClient)`を1回だけ呼ぶ。登録の時点のセッションのユーザーIDを「前に分かっていたID」として覚える（捨てない）
2. 見張りはクエリのキャッシュの通知のたびに、セッションのユーザーIDを読む。未定義（401の後でセッションを捨てた状態）なら何もせず、覚えたIDも消さない
3. 読んだIDが、前に分かっていたIDと違うときは、先に覚えるIDを新しい値にしてから、セッションのキー以外のクエリをすべて`removeQueries`で捨てる。先に更新するのは、削除の通知で再び呼ばれても何もしないため。覚えたIDが無かった（最初のID）ときは捨てない。捨てたクエリの進行中の取得は取り消され、古い応答は書き戻されない
4. ログインの成功は`useLogin`が`publishSession`で書く。古いセッションの取得（ログイン画面でのセッションの確認など）を取り消してから`setQueryData`するので、遅れて返ったAの応答がBを上書きしない
5. `RequireAuth`は、`useSession`に加えて`useSignedInUserId`（キャッシュの購読で同期に読む）を使う。`useSession`の画面への通知は遅れるため、同期のIDで、成功の後の出力（`mustChangePassword`の分岐を含む）をkey付きで作り直す。同期のIDが無い、またはセッションの内容のIDと一致しない間は、中身を出さず確認中の表示にする。ページ・ダイアログ・入力・サイドバーの開閉・再認証のダイアログなどの画面の状態は、これで作り直される。`?thread=`などURLが持つ状態は残る

### 同じ利用者の再ログインとの関係

利用者のIDが変わらないときは、何も捨てず、作り直しもしない（0-2 AC-8の#120の読み方。期限切れのあとに同じ利用者が戻ると、前の一覧と端末の下書きが残る）。mutationのキャッシュは、どちらの場合も捨てない。キーに利用者のIDを入れている機能（退職処理の申請・監査ログ・案件・チャンネルの管理）は、そのまま残す。

### 範囲外

- 操作の途中で別の人に替わった場合の、前の利用者の操作の応答の書き戻し・途中から始まる通信・ログアウトの後処理：Issue #300
- 同じブラウザの別のタブで別の人がログインした場合：Issue #298。**実装済み**（下の「画面の利用者とセッションの利用者の食い違い」。サーバーが食い違う要求を409で断り、画面が想定の利用者を付けて、別の利用者に替わったらページごと読み込み直す）。【Issue #298（C-209・ADR-0035）による置き換え：この節の「処理の流れ」のうち、別の利用者に替わったときの扱いは、その場の作り直しから、読み込み直しに変わった。見張りのキャッシュの破棄と`RequireAuth`の作り直しは、読み込み直すまでの二重の守りとして残る。元の記述は残す】
- 401の共通処理（`unauthenticated-handler.ts`）、`useLogout`、`usePostMessage`は変えていない

## 画面の利用者とセッションの利用者の食い違い（Issue #298）

Cookie はブラウザ全体で1つのため、別のタブで別の利用者がログインすると、古い画面の通信が別の利用者として扱われる。画面が想定する利用者を要求ヘッダー`X-Expected-User-Id`で伝え、サーバーが食い違いを断る。判断は[ADR-0035](../adr/0035-session-user-mismatch-header.md)、決定記録はC-209。**サーバーの側（PR-1）と画面の側（PR-2b）の両方を、この節に書く**。

### サーバーの側：処理の流れ

1. `loadSession`が、Cookieのトークンから`resolveSession`を呼ぶとき、ヘッダー`X-Expected-User-Id`の値（名前は`shared/session-user-header.ts`の`EXPECTED_USER_ID_HEADER`）を渡す。Cookieが無いときは、ヘッダーを見ない（これまでどおり、未ログインとして次へ進む）
2. `resolveSession`は、セッションを読み、失効・期限切れ・無効化された利用者なら、これまでどおり`null`を返す。**その後**に、ヘッダーの値が渡されていて、セッションの利用者の ID と文字列として完全に一致しなければ、**最終操作の時刻の更新（`touchSession`）より前に**、`SessionUserMismatch`（`{ mismatch: true }`）を返す。一致する・ヘッダーが無いときは、これまでどおり利用者の情報（`SessionPrincipal`）を返す。空の値・形の崩れた値は、一致しないので食い違いになる（500にしない）
3. `loadSession`は、`SessionUserMismatch`を受けたら、`Cache-Control: no-store`を付けて、`AppError`の`SESSION_USER_MISMATCH`（409）を投げる。Cookieを消さず、セッションを失効させない（別の利用者のセッションは有効なまま）。ログアウトの経路でも、ルートの前に断る（ログアウトの失効・Cookieの削除は行われない）
4. 公開の許可リストの経路にも同じに働く（`loadSession`は`/api/*`の全経路で動くため）。`requireAuth`・初回パスワードのゲート・認可・業務・監査・DBの書き込みは、断られた要求では動かない

### サーバーの側：決まり

- ヘッダーは、**断る向きにだけ**使う。認可・利用者の特定には使わない（利用者はCookieのセッションだけで決まる）。値はログにも応答にも出さない
- ヘッダーが無い要求は通す。セッションが無い・使えないときは、ヘッダーがあっても、これまでの結果（401など）のまま
- 食い違いの応答は、ほかの409（`CONFLICT`）と、エラーコードで区別する。形は全体で統一したエラー応答（`code`・`message`）。API仕様書は、全操作に409の共通の応答`SessionUserMismatch`を足してある
- 残る隙間：添付の配信（ヘッダーを付けられない）・古い版の画面・利用者が決まる前の通信（[ADR-0035](../adr/0035-session-user-mismatch-header.md)）

### 画面の側：処理の流れ（PR-2b。コードは書き写さず、ファイル名・関数名で指す）

1. **文書の利用者を覚える**：`main.tsx`が、見張り（`installUserSwitchGuard`）より前に、`installDocumentUser(queryClient)`を呼ぶ。セッションのキャッシュに最初に入った利用者を、その文書（ページ）の利用者として覚え、読み込み直すまで変えない（401・ログアウトでキャッシュが消えても、別の利用者に替わっても）。見張りより前に登録するのは、見張りが別の利用者と判断する前に、最初の利用者を覚えるため
2. **要求にヘッダーを付ける**：`main.tsx`が`setExpectedUserIdProvider(expectedUserIdFor)`を登録する。`api-client.ts`の要求のインターセプターが、要求ごとに`expectedUserIdFor`を呼ぶ。`expectedUserIdFor`は、GET `/auth/session`とPOST `/auth/login`には何も付けず（いまの利用者を知るため・利用者を替えるための要求のため）、ほかの要求には文書の利用者を返す（文書の利用者がまだ無いときは付けない）
3. **別の利用者に替わったと分かったら読み込み直す**：見つける道は2つある。(a) セッションのキャッシュの利用者が、前に分かっていた利用者と別の値になったとき（`installUserSwitchGuard`。キャッシュを捨てる前に`onOtherUser`を呼ぶ）。(b) 409 の後のセッションの取り直しで、文書の利用者と別の利用者が返ったとき（`session-user-mismatch-handler.ts`の`switched`）。どちらも`reportOtherUser`を通るので、文書の間に1回だけ`onOtherUser`が呼ばれる。`main.tsx`は、`onOtherUser`に`requestUserSwitchReload(queryClient)`（`features/access-loss/reload-after-access-loss.ts`）を渡す。最初のログイン（文書の利用者がまだ無い）と、同じ利用者の再ログインでは呼ばれない。`features/auth`は`features/access-loss`を取り込まず、入口は`main.tsx`が関数として渡す（`npm run deps:check`）
4. **入口（`requestUserSwitchReload`）の動き**：詳細は[access-loss.md](access-loss.md)の「利用者の切り替えでの読み込み直し」。#338 の覆い・離脱の確認の抑止・受理済みの操作を最大5秒待つ仕組みを使い、知らせは出さず、保存済みの喪失の知らせを消して、ページごと読み込み直す
5. **409 を受けたとき**：`api-client.ts`の応答のインターセプターが、`isSessionUserMismatchError`（409 かつコードが`SESSION_USER_MISMATCH`）なら、登録された処理（`createSessionUserMismatchHandler`が返す関数）を呼び、エラーはそのまま呼び出し元へ返す。処理は、`confirmSessionUserAfterMismatch`で、セッションを1回取り直す：進行中の取得は取り消してから新しく取る（データが無いとき、TanStack Query は新しい取り直しを既存の取得に合流させるため）。同時の 409 は、進行中の1つに合流する。取り直しの答えは、`lib/refetch-answer.ts`の`refetchAnswerOf`で見分け、結果を4つに分ける
   - `switched`：別の利用者が返った。3 の (b) として入口を呼ぶ
   - `same`：文書の利用者が返った。**続けて3回目で`unknown`にし**、セッションのクエリをエラー状態（`RequireAuth`が「ログイン状態を確認できませんでした」と再試行を出す）にする。数える単位は完了した取り直し。`same`以外の結果・`unknown`を返したとき・最後の`same`から30秒、409 が無かったとき、数を戻す
   - `unauthenticated`：401。`api-client.ts`の既存の401の処理が動く
   - `unknown`：5xx・通信の失敗・取り消し・手での書き換えとの重なりなどで、答えが分からない結果の名前。取得の失敗が Query に書かれたときは中身を隠す（C-209 (5)）。【#355】`session-trust.ts` が、確かめ由来の取得の失敗は一時的でも隠す状態を覚える。処理が終わっても一時停止した取得が残っていれば、その再開後の実際の決着まで追う。`unknown` 自体は Query の状態ではなく、取り消し・答えが無いことだけを理由に、セッションを失敗の状態にはしない
6. **資格の確かめとの関係（#376）**：案件の画面の資格の確かめ（`features/cases/case-access-verification.ts`の`verifyBySummaryRefetch`。【#339で、`useCaseAccessLoss.ts`の`verifyParticipant`から移した。判定は変えない】）は、答えが 409 `SESSION_USER_MISMATCH`のとき、`confirmSessionUserAfterMismatch`の結果を待つ（[cases.md](cases.md)の「資格を失ったときの画面の切り替え（#308）」）。**別の利用者が確かで、切り替えの入口が動いているときだけ**喪失として扱わない（`switched`）。それ以外は確かめられない（`unverified`）として、中身を隠す。キャッシュの不在を、喪失の証拠にしない

### 画面の側：決まり

- 【#339（C-210）】S-17 の外での資格の見張り（`features/cases/case-access-loss-monitor.ts`の`installCaseAccessLossMonitor`）は、`main.tsx`で、利用者の切り替えの見張り（`installUserSwitchGuard`）より**後**に登録する。別の利用者に替わったときは、切り替えの見張りが先にキャッシュを捨て、見張りは、捨てられた Query の遅れて届いた応答を使わない。見張りは、セッションの利用者が別の利用者に替わるたびに「利用者の世代」を進め（A → B → A でも）、画面の外の確かめは、始めたときの利用者・世代を、副作用の直前に照らす。別の利用者に替わったと分かったときの読み込み直し（上の 3・4）と、資格の確かめの 409 の扱い（上の 6）は変えない。詳細は[access-loss.md](access-loss.md)の「S-17 の外での検出」

- 【#342（C-212。[ADR-0038](../adr/0038-bfcache-access-check.md)）】ブラウザの「戻る」で文書が丸ごと戻る場合（bfcache）は、`main.tsx`が実行し直されず、文書の利用者は、凍る前の値のまま固定される。戻ったとき、`features/auth/verify-document-session.ts`の`verifyDocumentSession()`が、セッション（`GET /api/auth/session`）を新しく直接取り（キャッシュ・進行中の取得に合流せず、答えをキャッシュに書き戻さない）、文書の利用者と比べて、`same`・`otherUser`・`unauthenticated`（HTTP の状態 401。エラーのコードによらない）・`unknown`（答えが無い・文書の利用者が決まっていない）を返す。呼ぶのは、`features/access-loss/page-restore-guard.ts`の守りで、`main.tsx`が関数として渡す（`features/auth`は`features/access-loss`を取り込まない）。別の利用者なら、守りが、`reportOtherUser`を通して、切り替えの入口を呼ぶ（上の「処理の流れ」の 3 と同じく、文書の間に1回だけ）。401 なら、守りが自分で、覆ったまま読み込み直す（既存の 401 の処理〔`/login`への移動〕を待たない）。この直接の確かめは、409 の後の取り直しの回数（上の 5）に数えない。概要の取得の 409 は、既存の決まりどおり数える。設計は[access-loss.md](access-loss.md)の「bfcache の復元の守り」【#391（C-213）：直接の確かめの取得は、`fetchSession`ではなく、待たせない専用の`fetchSessionForVerification`を使う。元の記述は残す】
- 【#391（C-213。[ADR-0039](../adr/0039-hold-read-failures-during-page-restore.md)）】復元の覆いの間は、通常の GET の通信の失敗・時間切れ・5xx を、画面に伝えずに待たせ、覆いが外れたら送り直す（方針は`features/access-loss/page-restore-read-policy.ts`。設計は[access-loss.md](access-loss.md)の「覆いの間の通常の読み取りの失敗」）。認証の側の決まり：(a) 401 は待たせない（未認証の共通の処理〔`unauthenticated-handler.ts`〕は、これまでどおりすぐに動く）。(b) 409 `SESSION_USER_MISMATCH`も待たせない。(c) 409 の後のセッションの取り直しの GET は、`isSessionUserConfirmationRequest`で見分けて待たせない。方針が**失敗を受け取った時点**で判定するので、確かめの間に失敗した同じパスの GET は、すべて待たせない（送った時の印では見分けない）。待たせると、確かめが答えを得られず、守りが止まるため。(d) 待たせた GET の送り直しの 401・409 は、送り直しの内側で1回だけ処理する。(e) 409 の後の取り直しの合流・回数・`same`の上限・結果の判定・Query への反映は変えない。既知の限界：覆いの間に概要の確かめが 409 になり、その後の取り直しの GET が通信の失敗だと、取り直しは`unknown`になり、セッションのクエリがエラー状態になって、隠れている認証の枠が「ログイン状態を確認できませんでした」の画面に入れ替わる（上の「処理の流れ」の 5 の`unknown`。C-209 (5)）
- ヘッダーの値は、画面の側の状態（キャッシュ・ログイン状態）が変わっても変えない。古い画面の続きの要求が、始めた利用者のまま送られ、サーバーが食い違いとして断るため。別の利用者に替わったら、読み込み直しで文書ごと替わる
- 画面の既存の 409 の分岐（競合の表示）は、ステータスではなく、コード`CONFLICT`で判定する（`isConflictError`。PR-2a）。食い違いの 409 は、競合の表示にならない
- 取り直しの答えが得られないとき（オフライン・手での書き換えとの重なりなど）の資格の確かめは、`unverified`（中身を隠し、読み込み直しを促す）になる。以前は、キャッシュに残っていた値で判定していた
- 守れない範囲：添付の配信・古い版の画面・文書の利用者が決まる前の通信（ADR-0035）。後追い：#380（不安定なテスト）・#382（取り直しが未ログインだったときの、内部の結果の名前）・#383（別のタブのログインの直後に、古いタブの 401 が、新しい Cookie を消すことがある。以前からの動き）【Issue #383（C-211。ADR-0037）で、古い 401 による削除は解消した（上の「セッション」）。遅れて届いたログアウトの応答が、新しい Cookie を消す場合などは、残る。元の記述は残す】

## セッションの取り直しの失敗の分け方（Issue #355）

決定記録 C-215 と [ADR-0040](../adr/0040-keep-screen-on-transient-session-refetch-failure.md) に従い、取得済みのセッションの通常の取り直しが一時的に失敗しても、認証の枠は子を外さず、失敗を知らせる。失敗は Query の失敗の状態に残す。取得済みのデータを成功として返す処理や、API の層で失敗を受け止める処理は足していない。

### 判定の入口と、認証の枠

`session-trust.ts` に、次の役割をまとめる。セッションのデータそのものは Query だけが持つ。

| 関数 | 入力 | 出力・役割 |
| --- | --- | --- |
| `isTransientSessionFailure` | 種類が分からない失敗 | 形を確かめ、一時的な失敗かを返す。数値の `status` と文字列の `code` を持ち、状態 0・`NETWORK_ERROR`（通信の失敗・時間切れ）、または HTTP 500〜599 だけが対象。429 を含む 4xx、応答の検証の失敗、形の分からない失敗は対象外 |
| `sessionGateOf` | Query の失敗の有無・失敗・取得済みのデータと、見張りの信頼の真偽値 | `checking`・`unauthenticated`・`unconfirmed`・`ready`。`ready` は、渡されたセッションをそのまま返す |
| `installSessionTrust` | 画面と同じ QueryClient | セッションの Query の出来事を購読し、解除の関数を返す。前の登録を解除してから登録する |
| `isSessionTrusted`・`subscribeSessionTrust` | なし／聞き手 | 信頼が `trusted` のときだけ真／購読の解除関数。信頼が実際に変わったときだけ聞き手を呼ぶ |
| `beginSessionConfirmation` | なし | 409 の後の確かめの始まりを受け、終わりを知らせる関数を返す。取得の実際の決着まで追う |

`RequireAuth` は `useSession`・`useSignedInUserId` と、`useSyncExternalStore` で読む信頼から、`sessionGateOf` の結果を次の順に表示する。

| 条件 | 判定と表示 |
| --- | --- |
| 失敗でなく、データが無い | `checking`。「ログイン状態の確認」と「確認中です」 |
| 失敗でなく、データがある | `ready` |
| 失敗のコードが `UNAUTHENTICATED` | データ・信頼によらず `unauthenticated`。`/login` へ置き換えて移る |
| 失敗だが、データがあり、見張りが `trusted` で、一時的な失敗 | `ready`。同じ子・入力要素・値・フォーカスを保ち、知らせを出す |
| そのほかの失敗 | `unconfirmed`。中身を隠し、「ログイン状態を確認できませんでした。」と「再試行」を出す |

`ready` の後も、同期で読んだ利用者の ID が無い・セッションと一致しない間は「確認中です」にする。一致すれば、その ID を key にした `Fragment` の中に、初回パスワード変更の画面、または子を出す。成功時と一時的な失敗で保つ時で、部品の種類・位置・key を変えない。知らせも決まった位置に置き、不要なときは部品の中で何も描画しないため、入力を作り直さない。

`App.tsx` の 7 つのガード（`ClientManageRoute`・`DepartmentManageRoute`・`ChannelApprovalsRoute`・`CaseApprovalsRoute`・`AuditLogsRoute`・`ChannelAdminRoute`・`AccountManageRoute`）は、データがあれば取得済みの権限で表示を続ける。隠すかは外側の `RequireAuth` が決める。表示の制御であり、認可はサーバーが要求ごとに行う。

### 見張りの状態と、確かめの追跡

`session-trust.ts` は、モジュールに次の 2 種類の状態と確かめの印を持つ。Query には書き込まない。`refetch-answer.ts` が取得中の更新の種類で答えを見分けるため、見張りが更新を増やさないことが前提になる。

| 状態 | 値 | 意味 |
| --- | --- | --- |
| 信頼 `trust` | `untracked`・`trusted`・`blocked` | 未登録／通常の一時的な失敗なら表示を保てる／失敗時は隠す。`blocked` の後は、通常の一時的な失敗が続いても信頼を戻さない |
| 確かめの追跡 `confirmation` | `none`・`active`・`draining` | 追跡なし／409 の後の確かめの処理中／処理は終わったが、その時点で取得が `fetching`・`paused` のまま残っている |

`confirmSessionUserAfterMismatch` が、新しい確かめを始めるときに `beginSessionConfirmation` を呼び、`finally` で終わりを知らせる。進行中の確かめへの合流では、始まりを重ねない。終わりの知らせは、`inFlight` の一致によらず呼ぶ。見張りは `inFlight` を読まず、確かめごとの印で古い終わりの知らせを無視する。同じ終わりを繰り返し知らせても、1 回だけ働く。

- 始まりを受けたら `active` にする。未登録なら何もしない。
- 終わりの時点で Query が無い・取得が `idle` なら `none`、取得が残っていれば `draining` にする。確かめの処理が `unknown` で終わっても、一時停止した取得が再開した後の答えまで追う。
- `active` の間は、Query の `idle` だけでは追跡を外さない。確かめの中で、先の取得を取り消してから新しく取るため、取り消しによる戻しの `idle` が先に届くことがある。
- 確かめの取得に合流した取得や、静かな取り消しで置き換えた取得も追う。由来が分からない取得は、確かめ由来として失敗時に隠す側に倒す。
- Query が作り直されても追跡を持ち越す。見張りの解除・再登録では追跡と印を捨て、古い確かめの終わりで新しい追跡を外さない。

`observeSession` は、`isSessionKey` でセッションの出来事だけを選び、次の順で扱う。「現在の Query」は、キャッシュから同じキーで見つかるものと同一の参照を指す。

| 順 | 出来事 | 信頼の移り方 | 追跡の扱い |
| --- | --- | --- | --- |
| 1 | セッションの Query の `removed` | `trusted`。データが無いので、これだけで中身は出ない | `draining` なら `none`。`active` は、作り直した Query での確かめが続くため維持 |
| 2 | 現在の Query と別の参照の `updated` | 変えない | 変えない。古い参照への更新を使わない |
| 3 | 現在の Query の `success`（`publishSession` などの手での書き込みも含む） | `trusted` | 7 を適用 |
| 4 | 現在の Query の取得の `error` で、追跡が `active`・`draining` | 一時的な失敗でも `blocked`（C-209 (5)） | 7 を適用 |
| 5 | 現在の Query の更新後が失敗で、その失敗が一時的でない | `blocked`。`countSame` が書く 409 の印も含む | 7 を適用 |
| 6 | そのほかの、現在の Query の `updated`（通常の一時的な失敗、取得の開始・一時停止・再開、取り消しによる戻しなど） | 変えない | 7 を適用 |
| 7 | 3〜6 の判定の後、追跡が `draining` で、更新後の取得が `idle` | 上の判定を維持 | 成功・失敗・取り消しによる決着として `none` にし、印を捨てる |
| 8 | `added`・観察者の出来事 | 変えない | 変えない |

取り消しで前の状態に戻る場合は、取り消し自体を理由に新たに隠さない。すでに `blocked` なら維持する。失敗を判定してから追跡を外すため、取得が失敗して `idle` になった出来事を、通常の一時的な失敗と見誤らない。

### 登録の順の前提

`main.tsx` は、`installUserSwitchGuard` の後、描画の前に、`QueryClientProvider` と同じ QueryClient で `installSessionTrust` を 1 回だけ同期で呼ぶ。**409 の後の確かめが始まりうる前に登録することが前提**であり、登録の順が前後しても安全とは扱わない。登録は React の描画の外にあるので、StrictMode による描画・効果の繰り返しで重ならない。

登録時は、Query が無い・失敗の状態でなければ `trusted`、すでに失敗なら経緯が分からないため `blocked` にする。取得が `fetching`・`paused` で残っていれば、由来が分からないため `draining` で始め、その決着の失敗は一時的でも隠す。未登録・解除後は `untracked` となり、失敗時に表示を保たない。解除は繰り返し呼べ、古い解除で新しい登録を外さない。

### 失敗の知らせ

`components/SessionCheckFailureNotice.tsx` は、Query が失敗・データあり・一時的な失敗のときだけ、警告の `Alert` に `role="status"` を付けて出す。信頼を判定する部品ではなく、隠すと決まった場合は、`RequireAuth` が子と一緒に外す。

- 文：「ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。」
- ボタン：「確認し直す」。`session.refetch` を呼び、取得中は押せない。フォーカスの移動やスクロールは行わない。
- 置き場所：`AppShell` のヘッダーの直下、`LogoutFailureNotice` の後・`AccessLossNotice` の前。初回パスワード変更は枠の外なので、`RequireAuth` の `PageLayout` 内の `PasswordChangePending` の前にも置く。
- 失敗が続いても知らせは 1 つのまま。取り直しの成功で消える。閉じるための状態・ボタンや、時間による自動の取り直しは足さない。
- **読み上げの既知の限界**：`role="status"` の領域を文と同時に差し込むため、読み上げの道具によっては読み上げないことがある。未検証。既存の知らせの部品と同じ書き方であり、見直すなら共通の知らせを別の Issue で扱う。

### 表示の変化と、残る範囲

| 結果・場面 | 取得済みのデータが無い | 表示中・一時的な失敗で保っている | すでに失敗で隠している |
| --- | --- | --- | --- |
| 同じ利用者で成功 | 中身を出す | 同じ中身を保ち、知らせを消す | 中身を作り直して出す |
| 別の利用者で成功 | 最初に確定した利用者として扱う | 既存の切り替えの経路でキャッシュを捨て、読み込み直す | 同左 |
| 通常の通信の失敗・時間切れ・HTTP 500〜599 | 既存の失敗の表示 | 信頼が `trusted` なら同じ中身と入力を保ち、知らせる | 隠したまま |
| 401 `UNAUTHENTICATED` | `/login` へ | `/login` へ | `/login` へ |
| 一時的でない失敗（403・404・409・429・応答の検証の失敗など） | 既存の失敗の表示 | 隠す | 隠したまま |
| 409 の後の確かめの取得の失敗（一時停止からの再開・合流・置き換えを含む） | 既存の失敗の表示 | 一時的でも隠す。保存していない入力を失う（C-209 (5) は変えない） | 隠したまま |
| 確かめが同じ利用者で 3 回続く | 既存の失敗の表示 | 既存の 409 の印で隠す | 隠したまま |
| 一時停止した取得が残り、確かめの処理だけが `unknown` で終わる | Query の状態で判定 | 失敗はまだ書かれていないため表示を保ち、取得の決着で判定する | 隠したまま |
| 取り消しで前の状態に戻る（失敗を書かない） | 戻った Query の状態で判定 | 取り消しだけでは新たに隠さない | 隠したまま |

変えていないもの：401 の共通の処理、409 の合流・回数・結果の判定、別の利用者の検出と読み込み直し、最初の読み込みの失敗の表示、初回パスワード変更の強制、`fetchSession` の引数・Query の文脈と中断の信号を読まない形、`useSession` の設定（再試行なし）、#391 の覆いの間の待ちと送り直し。覆いが外れた後の通常のセッションの送り直しも、上の一時的な失敗の条件で表示を保つ（C-213 への補足）。

案件の申請の `CaseRequestWorkspace.tsx` は変えない。入力は残るが、取り直しが成功するまで送信を押せない。案件の概要・詳細・TODO・添付などセッション以外の取得の失敗、通常の読み込み直し・タブを閉じる場合も、この変更の対象外。取得が成功するまで、表示名・権限・再認証の時刻などは古い情報のままで、認可はサーバーが要求ごとに行う。自然に起きる失敗の頻度、Safari・iOS は未確認であり、入力喪失をすべて解消したとは扱わない。

## 既定拒否とゲート

`backend/src/app.ts`の`createApp`は、`options.sessions`が渡されたとき、`/api/*`に次の順で適用する：セキュリティヘッダー（全体）→ `originCheck`（送信元の確認）→ `noStoreForProtected` → `loadSession`（画面の想定する利用者との食い違いは、ここで409`SESSION_USER_MISMATCH`にする。Issue #298）→ `requireAuth` → `requirePasswordChanged`。入口の`backend/src/index.ts`は必ず`sessions`を渡す（渡さないアプリは、ルートの組み立てだけを確かめるテスト用）。

### 公開の許可リスト（6件）

`session-middleware.ts`の`PUBLIC_ENDPOINTS`。メソッドとパスの完全一致で、これ以外は未ログインなら401`UNAUTHENTICATED`（存在しないAPIも401にして、どのAPIがあるかを示さない）。

- `GET /api/health`
- `GET /api/setup/status`
- `POST /api/setup`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/session`（ハンドラの中で未ログインを401にする）

新しい公開APIは、ここに足す（足す理由はレビューで確かめる）。許可リスト以外の応答は、成功・失敗とも`Cache-Control: no-store`にする。`/api/sample-users`は保護の対象で、未認証は401。

### 初回パスワードのゲート

`requirePasswordChanged`は、`mustChangePassword`が真の利用者に対してゲート許可リスト（`POST /api/auth/logout`・`GET /api/auth/session`・`PUT /api/me/password`）以外を403`PASSWORD_CHANGE_REQUIRED`（no-store）で拒否する。これは認証必須ゲートの許可であり、公開の`PUBLIC_ENDPOINTS`には追加しない。`POST /api/auth/reauthenticate`は初回変更が済むまで使えない。

## 本人のパスワード変更と再認証（Issue #123）

### APIと処理の流れ

- `PUT /api/me/password`（`meRoutes`→`changePassword`）は`currentPassword`（1〜1024文字）と`newPassword`を受け取り、フォームの確認欄は送らない。`isPasswordAllowed`と現在のパスワードとの一致を先に検証し、明らかな新パスワード規則違反は試行枠を消費しない。`checkPassword`はログインと共通の接続元受付枠・社員IDごとの遅延を適用して現在のパスワードを照合する。誤りは`currentPassword`の422、パスワード規則・禁止判定は共通文言と`newPassword`の422、CAS競合は409。
- パスワード確定は`createCredentialRepository().changePassword`が、現在のpassword hash・有効な利用者・有効な現在セッションを条件に新hashへ更新する。要求ごとに異なるsaltで生成した新hashの存在を成功条件として、他セッション失効・`auth.password_change`監査・社員ID失敗数リセットを同じD1 `batch`に入れる。条件を満たさない場合、後続文はすべて副作用なしとなり、Serviceは409を返す。batch内の監査等が失敗した場合も全体を成功扱いしない。
- 成功応答は更新後の`SessionInfo`を返す。現在のセッショントークンと`reauthenticatedAt`は維持し、他のセッションだけを失効させる。現在のトークン自体が盗まれていた場合は変更後も使われる弱点が残る（ADR-0008）。
- `POST /api/auth/reauthenticate`（`authRoutes`→`reauthenticate`）は`password`（1〜1024文字）を受け取り、同じ`checkPassword`を使って現在のセッションを再認証する。誤りは403`REAUTH_FAILED`。成功時はUTC ISO 8601の`reauthenticatedAt`を返す。ログイン・パスワード変更・再認証で接続元受付枠と社員ID失敗遅延を共有する。
- 再認証の`createCredentialRepository().reauthenticate`は、現在セッションと照合済みpassword hashが有効で、現在の`reauthenticatedAt`が今回の時刻と異なる場合だけ、監査・失敗数リセット・セッション時刻更新を同じbatchの条件に含める。更新件数が1件でなければServiceは409を返す。同時刻に走る要求では先行batchが時刻を記録し、後続batchの条件を不成立にするため、敗者は成功監査や失敗数リセットなどの副作用を残さない。

### 後続業務での再認証

`assertRecentReauth`は有効なUTC ISO 8601時刻が現在より未来でなく、経過時間が5分未満であることを確かめ、失敗時は403`REAUTH_REQUIRED`を返す。各業務Issueでは`useReauth`の`withReauth(title, operation)`で画面側の確認を行い、業務API側でも`assertRecentReauth`を呼び出す。判定が通った場合の業務更新と業務操作監査は同じDB batchで確定する。現在、実業務APIは未実装であり、`backend/src/reauth-business.test.ts`のテスト専用操作がこの接続を検証する。再認証から業務確定までの間に5分境界を越える競合は承認済みの許容範囲（ADR-0008）。

## 試行制限

値は利用者の決定（D-1・D-2。C-159）。実装は`throttle-policy.ts`の定数1か所。

### 接続元単位（ログインは`source`、初回セットアップは`setup_source`）

- 窓15分・**受付30回まで**（成功も数える。成功しても戻さない。他人のIDを試し続ける攻撃を1回の成功で帳消しにされないため。ADR-0008）。31回目でロックに入り、15分間は429と`Retry-After`（解除までの秒数、切り上げ）。手動解除はない
- **受付枠は、ハッシュの計算より前に、UPSERT 1文（`INSERT ... ON CONFLICT DO UPDATE ... RETURNING`）で原子的に確保する**（`acquireSourceSlot`）。受付数を増やす更新と上限の判定が1文のため、並行しても数え落とさず、上限を超えた分は計算に入らない。ロック中も受付数を増やす（ロックに入った受付＝上限+1回目だけを、並行しても1件に特定するため）。窓が過ぎるか、ロックが過ぎると数え直す
- 判定の状態は、`locked_until`が未来（ロック中）／ロックが過ぎた・窓が過ぎた（数え直し）／窓の中、の3つ
- 接続元の特定は`CF-Connecting-IP`だけ（下の「接続元の特定」）

### 社員ID単位

- **ロックしない**（第三者が他人を締め出せないようにするため）。これまでに記録した失敗数に応じて、検証の前に待つ：3回まで0秒・4回1秒・5回2秒・6回以上4秒（要求全体をクライアントの10秒のタイムアウトに収めるため、4秒で頭打ち）。最後の失敗から15分で数え直す。成功すると、その社員IDの行を消す（0に戻す）
- 待ち時間のあいだはCPU時間を使わない（`setTimeout`の待ち）
- 失敗数の加算は`recordLoginFailure`のUPSERT 1文。最後の失敗から15分たっていれば1から数え直す

### 接続元の特定

- `CF-Connecting-IP`だけを使う。`X-Forwarded-For`は利用者が偽れるため使わない
- `normalizeSourceIp`：IPv4はそのまま（先頭が0の数字は不正）。IPv6は展開・小文字化して`/64`（先頭4組）に丸める。IPv4を埋め込んだIPv6（`::ffff:a.b.c.d`）はIPv4として扱う。不正な値は`null`
- キー：`HMAC-SHA256(LOGIN_THROTTLE_KEY, 正規化した値)`の16進（`hmacKey`）。社員IDは小文字にしてからHMAC（`accountBucketKey`。`users.login_id_normalized`と同じ）。生のIP・社員IDはDBにもログにも残さない
- **ヘッダーがない・不正なとき**（`sourceBucketKey`）：本番は503と`logger.error`（接続元ごとの制限を回避させないため。ヘッダーの値・鍵は出さない）。開発・テストは固定の値`local`で数える（決定D-5）
- `LOGIN_THROTTLE_KEY`が未設定・不正なら、ログインと初回セットアップのPOSTは503（アプリ全体は止めない）。鍵を変えると、既存の試行の記録は参照できなくなり、数え直しになる

### 初回セットアップ（`/api/setup`）への適用

`backend/src/routes/setup.ts`の`POST /`が、**トークンの確認より前**に`setup_source`の受付枠を確保する（`admitSource`を使う）。処理の順序は、本文の形→鍵の503→接続元の特定（503）→受付枠（429）→設定の不備503・トークン403→入力の検証422→完了済み409。`setupRoutes`の第2引数（`withThrottle`）が渡されないときは、制限なしで動かさず503にする。`GET /api/setup/status`には制限をかけない。トークンの誤りは従来どおり`logger.audit`にだけ記録する。

### 監査と量の抑え方

- D1の`audit_logs`に残すのは、**ロックに入った1回だけ**（`auth.rate_limited`・`setup.rate_limited`。`detail`は解除の時刻のみ）。ロック中の429は`logger`だけに残す（存在しない社員IDや接続元の連打で`audit_logs`が増えないようにするため）
- ログインの失敗は`auth.login`（失敗）、成功は`auth.login`（成功）、ログアウトは`auth.logout`を、D1に残す。`actor_id`は失敗では`null`。社員ID文字列・パスワード・トークン・IPは`detail`に入れない
- 同時実行：受付枠は原子的に数えるため、30回の上限は守られる。社員IDの遅延の判定（読み取り）と失敗の記録は別の文のため、並行した失敗が同じ段階の待ち時間で入ることがある（許容）

## 時間差対策と既知の限界

- **存在する・しない、有効・無効、パスワードの正誤で、処理時間に差を作らない**。`verifyPasswordConstantCost`は、利用者なし・無効・形式不正・上限を超えるパラメータの場合に、**現行パラメータ（N=2^16, r=8, p=2）のダミーで必ず1回**計算し、`false`を返す。現行のハッシュは本物の検証を1回行う。応答の本文・ステータスも同一（ヘッダー比較は可変の項目を除く）
- **既知の限界**：パラメータを将来変えた**移行期間には、旧パラメータのハッシュを持つアカウントの存在が、時間差で推測されうる**。旧ハッシュは旧パラメータで検証し（現行より軽い）、追加の計算で現行の重さに揃えることはしない（合計が揃わないため）。現時点で保存されるハッシュはすべて現行なので、今は生じない。緩和策は、接続元の受付枠・社員IDの待ち時間・ログイン成功時の再ハッシュで移行期間を短くする運用（ADR-0007・0008）
- テストは、計算の内容（パラメータ）を記録して、現行のハッシュ・存在しない社員ID・形式不正が同一のパラメータで1回になることを確かめる。時間の実測は品質チェックの工程で行う

## ログ

`backend/src/lib/logger/logger.ts`の`redact`は、DBのエラー（Drizzleの`DrizzleQueryError`など。`message`が`Failed query:`で始まる、または`query`と`params`を持つもの）を、**固定の文言**（SQL・パラメータは出力しない）に置き換える。ログインの失敗時のSQLに社員ID・パスワードのパラメータが含まれて漏れないようにするため。原因の調査は、エラーの種類と`traceId`で行う。

## 掃除（Cron）

- `authCleanupJob`（名前`auth-cleanup`）。**毎日UTC 18:17（日本時間03:17）**。`wrangler.jsonc`の`triggers.crons`と同じ式（`17 18 * * *`）。`backend/src/index.ts`が`createScheduledHandler`に登録する。本番への適用は、利用者がデプロイして行う
- `cleanupExpired`が、**500件ずつ**、0件になるか1種類あたり100回の上限（5万件）まで繰り返す（べき等）。上限に達したら`warn`を出し、残りは次の実行で消す。DBの失敗は受け止めずに伝える
- 保持：`sessions`は、失効済み・ログインから24時間・最終操作から30分を過ぎたものを、次の掃除で消す。`login_attempts`は、`locked_until`がnullか過去で、`updated_at`が1日より前の行を消す（成功のみで作られた受付行も消える。ロック中の行は消えない）。決定D-3
- ログ：開始と終了を`info`で出す。終了の項目名は`deletedLoginRows`（セッション）・`deletedAttemptRows`（試行制限）。`session`などの語を含む項目名はロガーの伏せ字に当たるため避けた。実行履歴の表は作らない

## 画面とE2E

- S-02：ユーザーIDとパスワードの入力、パスワードの表示切り替え（`SecretField`）、送信中は押せない。失敗の文言：401は「ユーザーIDまたはパスワードが違います」（どちらが違うかを示さない）、429は「しばらくしてからお試しください」（制限の種類・残り時間を示さない）、422は「入力内容を確かめてください」、通信エラーは「接続できませんでした。もう一度お試しください」
- ログアウトで`queryClient.clear()`を行い、`/login`へ移る（0-2 AC-8の前半）。**端末の下書きの消去は、下書きの機能（1-1）が未実装のため、1-1へ申し送る**（無操作・期限切れの自動ログアウトでは消さない。C-82）【Issue #239で、端末の下書きの消去を実装した：ログアウトのAPIの成功時、`queryClient.clear()`の前に、押した時点の利用者の下書きをすべて消す（`removeUserDrafts`）。APIの失敗・自動ログアウト（401）では消さない。消去に失敗してもログアウトは進め、`/login`への`state`でログイン画面に案内を出す。移動は`replace: true`のまま。詳細は[drafts.md](drafts.md)。元の記述は残す】
- ログイン・ログアウトの遷移は履歴を置き換え、戻る操作でも保護された画面を見られない
- E2E（`e2e/login.spec.ts`）：ログイン→ようこそ→ログアウト→戻る・進む・直接アクセスで`/login`／誤ったパスワード／初回パスワードでS-03が表示され、変更完了まで他画面へ進めないこと／`http://localhost`でも`__Host-session`のCookieが保存され（`HttpOnly`・`Secure`・`SameSite=Lax`・`Path=/`）、次の要求で送られること。未ログインのセッション確認の401は仕様どおりのため、`e2e/session-console.ts`の`allowSessionCheck401`で許す。シードは`e2e/seeds/login.sql`（架空の`e2euser_login_001`・`002`）、後始末は`e2e/seeds/login-cleanup.sql`
- E2E（`e2e/password-change.spec.ts`）：初回変更と通常変更、規則エラー、現在画面への復帰。架空の専用seedとcleanupは`e2e/seeds/password-change.sql`・`password-change-cleanup.sql`

## 既存のテストの移行

`/api/sample-users`を保護したため、次を「認証済みで成功・未認証は401」に移した：`backend/src/routes/sample-users.test.ts`、`e2e/sample-users.spec.ts`（ログインの手順を足した）、`frontend/src/pages/HomePage.test.tsx`。`SecretField.test.tsx`はファイルの移動に伴うimportの場所の変更。

## テストの場所

| 対象 | ファイル |
| --- | --- |
| パスワードの検証・時間差・境界 | `backend/src/lib/password.test.ts`・`password-verify.test.ts`・`password-boundary.test.ts`、workerdでのscrypt：`scrypt-runtime.test.ts` |
| Issue #123の規則・本人変更Service/Repository | `backend/src/lib/password-policy.test.ts`・`password-boundary.test.ts`、`backend/src/services/credentials.service.test.ts`、`backend/src/db/credential.repository.db.test.ts` |
| 本人変更・再認証route/API契約 | `backend/src/routes/me.test.ts`・`backend/src/routes/auth.test.ts`・`backend/src/openapi.test.ts` |
| 再認証と業務処理の接続 | `backend/src/reauth-business.test.ts`（テスト専用業務更新と監査。同Issueでは実業務APIを追加しない） |
| 画面の利用者とセッションの利用者の食い違い（Issue #298） | `backend/src/services/session.service.test.ts`（`resolveSession`の判定の位置・最終操作の時刻を更新しないこと）、`backend/src/lib/session-middleware.mismatch.test.ts`（ミドルウェア。空・長い・任意の値で500にならないこと、公開の経路）、`backend/src/routes/session-user-mismatch.test.ts`（結合。副作用が増えないこと・ログアウト）、`backend/src/openapi.test.ts`（全操作に409と共通の応答） |
| 使えないセッションのCookieを消さないこと（Issue #383。C-211） | `backend/src/lib/session-middleware.cookie.test.ts`（ミドルウェア。失効・期限切れ・存在しない・無効な利用者・形の壊れたトークンで、保護された経路は401、`GET /api/health`は200のまま、どれも`Set-Cookie`を付けない。DBの読み取りの失敗は500。ルートのスタブは、`c.json`・`c.body`で返す）、`backend/src/routes/auth.session-cookie.test.ts`（結合。ログインの失敗・無効なCookieを持ったログインの成功で`Set-Cookie`が新しいセッションの1件だけ、別のタブのログインの後の古いCookieの要求が401でCookieを消さないこと、ログアウトは失効を確定した後にCookieを消すこと〔対照〕）、E2E：`e2e/session-cookie-race.spec.ts`（[e2e.md](../testing/e2e.md)） |
| セッションのトークン・期限 | `backend/src/lib/session-token.test.ts`、期限の境界・1分の間引きは`backend/src/routes/auth.test.ts`、`backend/src/db/session.repository.db.test.ts`・`session.repository.read.db.test.ts` |
| 試行制限の値・接続元のキー | `backend/src/lib/throttle-policy.test.ts`、`source-key.test.ts`・`source-key-boundary.test.ts`、`backend/src/config.throttle.test.ts` |
| ログインのService・Repository | `backend/src/services/auth.service.test.ts`・`auth.service.mutation.test.ts`、`backend/src/db/auth.repository.db.test.ts` |
| ルート・既定拒否・ゲート | `backend/src/routes/auth.test.ts`・`auth.review.test.ts`・`auth.logout-failure.test.ts`・`access-control.test.ts`・`setup-throttle.test.ts` |
| エラー応答（`Retry-After`など） | `backend/src/lib/error-handler.auth.test.ts` |
| 掃除 | `backend/src/auth-cleanup.test.ts` |
| API仕様との一致 | `backend/src/openapi.test.ts` |
| 画面 | `frontend/src/pages/LoginPage.test.tsx`・`HomePage.test.tsx`、`frontend/src/features/auth/`配下の`*.test.ts(x)`、`frontend/src/components/SecretField.test.tsx` |
| Issue #123の画面・再認証 | `frontend/src/pages/PasswordChangePage.test.tsx`、`frontend/src/features/auth/schemas/password-change-form.test.ts`・`hooks/useReauth.test.tsx`・`components/`配下の関連テスト |
| 画面の利用者とセッションの利用者の食い違い・画面の側（Issue #298・#376。PR-2b） | 単体：`frontend/src/features/auth/document-user.test.ts`（文書の利用者・付ける要求と付けない要求）、`session-user-mismatch-handler.test.ts`（結果の4つ・合流・取り消し・手での書き換えとの重なり・`same`の数え方と30秒）、`user-switch-guard.reload.test.ts`（見張りが入口を呼ぶ条件）、`frontend/src/services/api-client.session-user.test.ts`（ヘッダーを付ける・付けない・409 の処理への受け渡し）、`frontend/src/features/access-loss/reload-after-access-loss.user-switch.test.ts`（切り替えの入口。待機の引き継ぎ・交錯・5秒・知らせの消去）。画面：`frontend/src/pages/CaseAccessLoss.userMismatch.test.tsx`、`frontend/src/features/cases/hooks/useCaseAccessLoss.switch.test.tsx`（資格の確かめ）、`frontend/src/user-switch.reload-flows.test.tsx`・`user-switch.reload-overlay.test.tsx`・`user-switch.upload-mismatch.test.tsx`（App 全体：読み込み直しの流れ・覆いと`beforeunload`・アップロードの保留中の切り替え）。枠・世界：`frontend/src/test/user-switch-harness.tsx`（`main.tsx`と同じつなぎ方）、`frontend/src/test/session-mismatch-world.ts`（食い違いを再現する擬似のサーバー）。E2E：`e2e/session-user-mismatch.spec.ts`（[e2e.md](../testing/e2e.md)） |
| 復元の覆いの間の読み取りの失敗との関係（Issue #391。C-213） | `frontend/src/features/auth/api/auth-api.verification.test.ts`（通常の`fetchSession()`と専用の`fetchSessionForVerification()`の分け方。パスはリテラル）、`frontend/src/features/auth/session-user-confirmation-request.test.ts`（409 の後の確かめの見分け）、`frontend/src/features/auth/session-query.signal.test.tsx`（セッションの Query が中断の信号を読まないこと：`useSession`・409 の後の取り直しの`prefetchQuery`・`build`・`refetchQueries`・テストの準備の既定の取得）、`frontend/src/features/auth/verify-document-session.test.ts`（覆いの間でも、直接の確かめが待たされずに答えること）、`frontend/src/services/api-client.restore.test.ts`（送り直しの想定の利用者のヘッダー・401・409 の処理が1回だけ）。画面と E2E は[access-loss.md](access-loss.md)の「テストの場所」 |
| Issue #284の利用者の切り替え | 単体：`frontend/src/features/auth/user-switch-guard.test.ts`（QueryClientだけ）。画面：`frontend/src/user-switch.session-switch.test.tsx`（App全体）。枠：`frontend/src/test/user-switch-harness.tsx`（`main.tsx`と同じ組み立てのデータルーター・離れる前の確認・401の処理・見張りの登録）、`frontend/src/test/render-watch.tsx`（Profilerで描画の確定ごとに、前の利用者の識別の文字列が本文・入力欄の値・`aria-label`にないことを記録する見張り。検出力は`user-switch.session-switch.test.tsx`の見張りの確かめ（誤った見本の部品で記録が1件以上になること）で確かめる）。E2Eは足していない |
| E2E | `e2e/login.spec.ts`、`e2e/sample-users.spec.ts`（架空データ`e2euser_`・`@example.com`） |
| テスト用の部品 | `backend/test/auth-fixtures.ts`、`frontend/src/test/auth-handlers.ts` |
| セッションの取り直しの一時的な失敗と表示の保持（Issue #355。C-215） | 単体：`frontend/src/features/auth/session-trust.test.ts`（失敗の分類・表示の判定・信頼の移り方・確かめ由来の取得の追跡・登録時に残る取得）。枠：`frontend/src/features/auth/components/RequireAuth.refetch-failure.test.tsx`（同じ入力要素・値・フォーカス、隠す条件、初回変更、未登録）。知らせ：`SessionCheckFailureNotice.test.tsx`（表示・確認し直す・取得中の制限。実際の読み上げは未検証）。App：`frontend/src/session-refetch-failure.app.test.tsx`（検索・投稿・再認証の入力）・`admin-routes.session-refetch-failure.test.tsx`（7 つのガード）。登録：`frontend/src/main.session-trust.test.tsx`（画面と同じ QueryClient で 1 回）。共通の準備：`frontend/src/test/session-refetch-harness.ts`（架空の応答の成功・失敗・保留）・`user-switch-harness.tsx`・`page-restore-harness.tsx`（本番と同じ見張りの登録）。#391 との接続：`frontend/src/pages/CaseAccessLossRestore.network.test.tsx`（通常時・方針なし・HTTP 500 の入力保持、覆いの間の待ち、409 後は隠す）。E2E：`e2e/bfcache-access-loss.spec.ts` の `#355 AC-2・AC-6（#391 AC-4 の対照を置き換え）`（[e2e.md](../testing/e2e.md)）。ミューテーションの対象は `session-trust.ts`・`RequireAuth.tsx` と `session-user-mismatch-handler.ts` の変えた行 |
| 変異テスト | `stryker.config.json`の対象に、`password.ts`・`session-middleware.ts`・`source-key.ts`・`throttle-policy.ts`・`session-token.ts`・`auth.repository.ts`・`session.repository.ts`を足した |

## 申し送り

- **#122（TOTP）**：`verifyFirstFactor`と`issueSession`の間に第二要素を挿入する。#122までは全体管理者もパスワードだけでログインできるため、本番に出さない
- **#127（再発行）・無効化のIssue**：`revokeAllForUserStatement`を同じ`db.batch`に入れる（0-3 AC-8、0-1 AC-9）【#127 で実装】同じ batch に対象のセッションの失効を入れた。#122 では同じ batch にログインチャレンジの消費を追加する。
- **1-1（下書き）**：手動ログアウトで、端末の下書きをすべて消す（0-2 AC-8）。今は`queryClient.clear()`のみ【Issue #239で実装した。[drafts.md](drafts.md)。元の記述は残す】
- **#121（共通レイアウト）**：実装済み。`HomePage`の最小の枠は`AppShell`に置き換わった（[app-shell.md](app-shell.md)）
- **運用**：本番の`LOGIN_THROTTLE_KEY`は利用者が`wrangler secret put`で入れる（`docs/secrets.md`）。Cron Triggersは利用者のデプロイ後に有効になる。`wrangler.jsonc`には`limits.cpu_ms`の設定がまだない。scryptの計算（1回約270〜530ミリ秒）がCPU時間の既定に収まるか、Workers Paidでの`cpu_ms`の扱いは、本番のデプロイ前に利用者が確認する（ADR-0007、spike-d1-hash.mdの6章）

## 関係するIssueとADR

- Issue #355（関係 #337・#391。C-215）：通常のセッションの取り直しの一時的な失敗で画面と入力を保つ。[ADR-0040](../adr/0040-keep-screen-on-transient-session-refetch-failure.md)。C-209 (5) は維持し、C-213 の通常時と送り直し後のセッションの表示を補足する

- Issue：#120（親 #108）、#123（本人パスワード変更・再認証）、依存 #119。後続：#121・#122・#127・無効化のIssue・各業務Issue
- ADR：[0003](../adr/0003-auth-cookie-session.md)（Cookieのセッション）、[0007](../adr/0007-password-hash-scrypt.md)（scrypt）、[0008](../adr/0008-session-and-login-throttle.md)（セッションと試行制限・token維持と5分境界競合）、[0009](../adr/0009-admin-mfa-totp.md)（TOTP）、[0012](../adr/0012-zero-trust-principle.md)（ゼロトラスト）、[0013](../adr/0013-initial-setup-auth-and-pii-encryption.md)（初回セットアップ）、[0017](../adr/0017-password-composition-policy.md)（password構成規則）、[0030](../adr/0030-clear-cache-on-user-switch.md)（利用者の切り替えのキャッシュ）、[0035](../adr/0035-session-user-mismatch-header.md)（画面の想定する利用者と食い違う要求を409で断る）、[0037](../adr/0037-keep-cookie-on-invalid-session.md)（使えないセッションの通常の要求では、Cookieを消さない）、[0039](../adr/0039-hold-read-failures-during-page-restore.md)（復元の覆いの間は、通常の読み取りの失敗を待たせる。401・409 と、409 の後の確かめは待たせない）
- Issue #284（利用者の切り替えのキャッシュ。ADR 0030）。後続：#300（進行中の操作）
- Issue #339（S-17 の外での資格の見張り。C-210・ADR 0036）：利用者の切り替えの見張りより後に登録し、利用者の世代で古い確かめを捨てる（上の「画面の側：決まり」）
- Issue #342（「戻る」で文書が丸ごと戻る場合の守り。C-212・ADR 0038）：セッションの直接の確かめ`verifyDocumentSession`を足した（上の「画面の側：決まり」）。守りは、見張りの後・描画の前に登録する
- Issue #391（復元の覆いの間の通常の読み取りの失敗を待たせる。C-213・ADR 0039）：直接の確かめ専用の`fetchSessionForVerification`・パスの定数`SESSION_PATH`・409 の後の確かめの見分け`isSessionUserConfirmationRequest`を足した（上の「画面の側：決まり」）。凍る前の答えへの強い守りは #400（条件つき）
- Issue #298（画面の利用者とセッションの利用者の食い違い。ADR 0035。サーバーの側と画面の側の両方が実装済み）。#376（資格の確かめの取り違え。#298 とまとめて直した）。後追い：#380・#382・#383
- 決定記録：C-187、C-209、C-212、C-213、C-148〜C-150、C-158、C-159〜C-161（`docs/requirements/decision-register.md`）
- 秘密情報の設定：`docs/secrets.md`の`LOGIN_THROTTLE_KEY`
- 関連する設計書：[roles-and-setup.md](roles-and-setup.md)（`/api/setup`、`password.ts`の元の部分）
