# メッセージ入力欄の下書きの一時保存と、離脱の確認（Issue #239）

コードは書き写さず、ファイル名・関数名で指す。決定は決定記録C-170（[decision-register.md](../requirements/decision-register.md)）。要件は1-1 AC-4、0-2 AC-8（[01-messaging.md](../requirements/01-messaging.md)・[00-foundation.md](../requirements/00-foundation.md)）、C-82・C-117。

## 目的

メッセージ入力欄（チャンネル・DM）の書きかけの本文を、端末のブラウザ（`localStorage`）に下書きとして一時保存し、その部屋に戻ると復元する（1-1 AC-4）。サーバーには送らない。あわせて、入力内容が失われる操作（画面の移動・ログアウト・再読み込み・タブを閉じる）の前に確認を出す。

## 範囲

| 区分 | 内容 |
| --- | --- |
| このIssueで作ったもの | チャンネル・DMの入力欄の下書き（保存・復元・期限・消去）／離脱の確認（画面の移動・ブラウザの戻る・再読み込み・タブを閉じる）／手動ログアウトの前の確認／ログアウトの成功時の下書きの消去／ログアウトの失敗の案内（共通レイアウト）／下書きを消せなかったときのログイン画面の案内 |
| #245に分けたもの | メッセージ入力欄以外の入力画面（個人情報の入力画面など）の離脱の確認。この設計の`LeaveGuardProvider`・`useLeaveGuard`を使い回す 【#245で実装した。下の「ほかの入力画面の離脱の確認」を参照】 |
| 各Issueに残したもの | スレッド返信・案件の申請（S-18）の下書き。キーの`scope`を足すだけで保存できる（#239の時点では`room:<部屋ID>`だけ。スレッド返信は#137、案件の申請は#146で足した。下の各節） |
| 作らないもの | 端末をまたぐ継続、保存内容の暗号化、複数タブへの反映（`storage`イベントは購読しない。1-1 AC-4・C-117）、フロントエンドの共通ロガーへの記録（#234） |

## ファイルと役割

依存の向きは、`auth → drafts・leave-guard`、`messages → auth・drafts・leave-guard`、`pages（ログイン画面）→ auth`、`app-shell → auth`。`drafts`と`leave-guard`は`auth`に依存しない（`npm run deps:check`で循環しないことを確かめる）。

### `frontend/src/features/drafts/`（下書きの保存）

| ファイル | 役割 |
| --- | --- |
| `draft-policy.ts` | 規則の定義元。`DRAFT_TTL_MS`（7日）・`DRAFT_CLOCK_SKEW_MS`（5分）・`DRAFT_KEY_PREFIX`・`roomDraftScope`・`threadDraftScope`・`roomThreadDraftScopePrefix`（#340。その部屋のスレッドの返信の scope の接頭辞。部屋の ID の前方一致で別の部屋を巻き込まないよう、区切りまで含める。`threadDraftScope`もこれを使う）・`caseRequestDraftScope`・`draftKey`・`userDraftKeyPrefix`・`isBlankDraft`・`isDraftExpired`。「空」（空白・改行だけ）の判定は下書き一般の規則としてここに持つ。`shared/message-rules.ts`の`messageBodySchema`（送信の可否）とは意味が違う定義（保存の要否）なので統合せず、`shared/`は変えない |
| `draft-storage.ts` | 保存先（`Storage`）と現在時刻を引数で受ける関数。`openDraftStorage`・`readDraft`・`writeDraft`・`removeDraft`・`removeUserDrafts`・`removeRoomDrafts`（#340。その利用者の、その部屋の下書きだけを消す）・`purgeExpiredDrafts`・`purgeExpiredDraftsOnStartup`・`DraftStorageUnavailableError`（`removeRoomDrafts`と`DraftStorageUnavailableError`は、#340で`index.ts`から公開した。呼び出し側が、消せなかったことを受け止めるため）。値はZodで検証する |
| `hooks/useDraft.ts` | 入力欄用。マウントで復元し、入力のたびに保存する。戻り値は`initialBody`・`unavailable`・`save`・`discard` |
| `index.ts` | 公開部分。ほかの機能はここだけを通して使う |

### `frontend/src/features/leave-guard/`（離脱の確認）

| ファイル | 役割 |
| --- | --- |
| `LeaveGuardProvider.tsx` | 離脱の確認の提供元。`useBlocker`を1つだけ持ち、登録された見張りが1つでもあれば遷移を止める。確認の待ちとダイアログも1つだけ持つ |
| `leave-guard-context.ts` | Context。`register`・`hasChanges`・`confirmLeave`。提供元がないときは`null` |
| `hooks/useLeaveGuard.ts` | 入力欄が「変更あり」の間だけ見張りを登録し、`beforeunload`を購読する。`beforeunload`は提供元がなくても働く |
| `hooks/useLeaveConfirmation.ts` | ログアウトなど、画面の移動以外の「離れる操作」の前に確認を出すための入口。提供元がなければ`null`（確認なしで進む） |
| `components/LeaveConfirmDialog.tsx` | 確認ダイアログ（`<dialog>`・共通の`Button`）。初めのフォーカスは「編集を続ける」、Escも「編集を続ける」と同じ |
| `index.ts` | 公開部分 |

### 変更したファイル

| ファイル | 変更の要点 |
| --- | --- |
| `frontend/src/main.tsx` | 画面の振り分け（`App`）を`LeaveGuardProvider`で包む。描画の前に`purgeExpiredDraftsOnStartup`を呼ぶ |
| `frontend/src/features/messages/components/MessageComposer.tsx` | `useDraft`で復元と保存、`useLeaveGuard`で変更ありの見張り。送信の成功で`reset({ body: "" })`と`discard`。案内（保存できない環境）は入力欄の下 |
| `frontend/src/features/messages/components/RoomMessages.tsx` | `useSignedInUserId`で利用者IDを取り、`MessageComposer`の`key`を`<利用者ID>:<部屋ID>`にする（利用者IDがなければ`anonymous:<部屋ID>`） |
| `frontend/src/features/auth/hooks/useSignedInUserId.ts` | セッションのキャッシュから利用者IDを返す（下の「利用者IDの取り方」） |
| `frontend/src/features/auth/hooks/useLogout.ts` | `mutationKey`（`authKeys.logout`）を付け、押した時点の利用者IDを`onMutate`で確定し、`onSuccess`で下書きを消す |
| `frontend/src/features/auth/components/LogoutButton.tsx` | 変更があるときは、`mutate`の前に`confirmLeave`で確認する |
| `frontend/src/features/auth/components/LogoutFailureNotice.tsx`・`logout-failure-focus.ts`・`logout-failed-message.ts` | ログアウトの失敗の案内（共通レイアウトの、ヘッダーの直下）、フォーカスを移すかの判定、文言の定義元 |
| `frontend/src/features/auth/components/DraftCleanupNotice.tsx` | ログイン画面の「下書きを消せなかった」案内 |
| `frontend/src/features/auth/api/query-keys.ts` | `authKeys.logout`（mutationのキー）を追加 |
| `frontend/src/features/app-shell/AppShell.tsx` | `LogoutFailureNotice`をヘッダーの直下に置く |
| `frontend/src/pages/LoginPage.tsx` | `DraftCleanupNotice`を置くだけ（C-06） |
| `frontend/src/test/setup.ts` | `afterEach`で`localStorage`・`sessionStorage`を空にする（テストの間で下書きを持ち越さない） |
| `stryker.config.json` | `features/drafts`・`features/leave-guard`・`useLogout.ts`・`useSignedInUserId.ts`・`LogoutButton.tsx`・`LogoutFailureNotice.tsx`・`DraftCleanupNotice.tsx`・`logout-failure-focus.ts`を対象に足した（認証・個人情報に近いため検出力を確かめる） |

バックエンド・API・DB・`shared/`・`unauthenticated-handler.ts`・`RequireAuth.tsx`は変えていない。

## キーと値

- キー：`internal-system:draft:v1:<利用者ID>:<scope>`。`scope`は、部屋の入力欄が`room:<部屋ID>`（チャンネル・DM・案件の部屋は部屋のIDで一意）、スレッドの返信が`thread:<部屋ID>:<親ID>`（#137）、案件の申請の説明欄が`case-request:new`（#146）。値の形を変えるときは版（`v1`）を上げる。利用者の分の削除は、利用者IDの後ろの区切りまで含めた接頭辞で絞る（別の利用者のIDの前方一致に巻き込まない）。部屋の分の削除（#340）は、`room:<部屋ID>`の完全一致の1件と、`thread:<部屋ID>:`の接頭辞（区切りまで含める）で絞る（部屋のIDの前方一致に巻き込まない）
- 値：`{ body, mentions?, updatedAt }`のJSON。`mentions`は、本文でメンションした相手（任意。`shared/message-rules.ts`の`mentionSchema`で検証する）。`updatedAt`は最終編集の時刻（ミリ秒）。読むときにZodで検証し、JSONでない・形の違う値・小数・負の数は壊れた値として、そのキーを消して「下書きなし」にする
- 保存するのはキー（利用者ID・部屋ID）・本文・メンションした相手・更新日時だけ。トークンなどの秘密情報は置かない。名前・パスワード・メールなどの個人情報の欄と再認証の入力は保存しない（1-1 AC-4、0-1 AC-21）。保存するのはメッセージ入力欄だけ

## 期限と消す時点

- 期限：`isDraftExpired`。`now - updatedAt >= DRAFT_TTL_MS`（7日ちょうどで期限切れ）、または`updatedAt > now + DRAFT_CLOCK_SKEW_MS`（未来の日時は5分の余裕を超えたら壊れた値）。端末の時計で判定する。ちょうど`now + 5分`は残り、`+5分+1ms`で消える
- 消す時点：

| 時点 | 消すもの |
| --- | --- |
| アプリを開いたとき（`main.tsx`の`purgeExpiredDraftsOnStartup`） | 全利用者の、期限切れ・壊れた値の下書き。期限内と、接頭辞の違うキーには触れない |
| 読むとき（`readDraft`） | そのキーが期限切れ・壊れた値なら消して`null` |
| 送信の成功（`MessageComposer`） | その部屋の下書き。本文は復元値に戻さず空にする。送信の失敗（422・500）では残す【C-250により追記（#556 の先のPR）：その欄が最後に書いた値が今も端末にある時だけ消す（別のタブが後から保存した書きかけは残す）。応答を待つ間に本文か宛先を変えていたら、空にせず消さない。下の「別のタブの書きかけを消さない」。元の記述は残す】 |
| 利用者が破棄したとき（離脱の確認の「破棄して離れる」） | 見張りの`onDiscard`（`useDraft`の`discard`）【C-250により追記（#556 の先のPR）：その欄が最後に書いた値が今も端末にある時だけ消す。元の記述は残す】 |
| 手動ログアウトのAPIの成功（`useLogout`） | その利用者の下書きすべて（`removeUserDrafts`）。APIの失敗では消さない |
| 案件の資格を失ったと確定したとき・案件から本人が退出したとき（#340・C-207。`useCaseAccessLoss`・`useRemoveCaseParticipant`） | **その案件の部屋の下書きだけ**（部屋への投稿の1件と、その部屋のスレッドの返信すべて。`removeRoomDrafts`）。持ち主は、確定を始めた時点の利用者。ほかの部屋・申請・ほかの利用者の下書きは消さない。確かめられない（5xx・通信の失敗）まま読み込み直す場合、この画面で参加者だったことを見ていない非参加、参加者のままの403、退出の失敗では消さない。呼ぶ場所と条件は[cases.md](cases.md)、消せなかったときの知らせは[access-loss.md](access-loss.md)。【#339（C-210）：「この画面で参加者だったことを見ていない非参加では消さない」の「見た」に、案件の部屋・スレッドの取得の実績を含める。実績がある初回の非参加・404 は、取得で届いた新しい概要の答えで確定したとき、消す。S-17 の外（スレッド一覧・返信・部屋の拒否）で確定した場合も消す。元の記述は残す】 |
| 入力が空・空白だけになったとき（`writeDraft`） | そのキー【C-250により追記（#556 の先のPR）：入力欄（`useDraft`の`save`）からは、その欄が最後に書いた値が今も端末にある時だけ消す。1文字ずつ消す途中は今どおり上書きする。元の記述は残す】 |

- 掃除は、先にキーを配列に集めてから消す（消しながら番号で数えると取りこぼすため）
- **自動ログアウトでは消さない**（無操作30分・ログインから1日・パスワードの再発行・アカウントの無効化・他の端末の失効などの401。C-170）。同じ端末の別の社員には、キーが利用者ごとに分かれているため画面上で見えない（論理的な分離）

【Issue #500・C-244】アーカイブで読むだけになっても下書きは消さない。参加者本人が開き直すと、読み取り専用の欄「書きかけの文」に出る（`MessageComposer.tsx` の `locked`）。閲覧できないとき（詳細・一覧の拒否）と利用者の切り替えでは出さない。

## 保存の失敗の扱い

- 受け止める例外は、保存先が使えないことを表す`SecurityError`と`QuotaExceededError`（`DOMException`の名前）だけ。`draft-storage.ts`の各関数が`DraftStorageUnavailableError`に変えて投げ、それ以外の例外は変えずに投げ直す（AGENTS.mdの「エラーの扱い」：成功に見える値を返さない）
- `openDraftStorage`は、`window.localStorage`の参照そのものが`SecurityError`のとき（Cookieの拒否など）だけ`null`（保存先なし）を返す
- `useDraft`は`DraftStorageUnavailableError`だけを受け止め、以後の**書き込み**を止めて`unavailable`を真にする。入力欄の下に「この環境では下書きを一時保存できません。」（`Alert`の`info`・`role="status"`）を必ず出す。送信と離脱の確認はそのまま働く。保存できなくなった後も、消す操作（空の本文・送信後の削除）は止めない
- 利用者IDがない（匿名の）ときは読み書きせず、案内も出さない（離脱の確認の見張りは働く）
- アプリを開いたときの掃除（`purgeExpiredDraftsOnStartup`）は`DraftStorageUnavailableError`だけを受け止めて起動を続ける。理由：保存先が使えないなら、入力欄の読み書きでも同じ例外になって案内が出る。期限切れは読むときにも消す。それ以外の例外は投げ直す
- ログアウトの消去の失敗は「ログアウトの流れ」に書く

## 利用者IDの取り方（`useSignedInUserId`）

- セッションのキャッシュ（`authKeys.session`）の`user.id`を返す。取得の通信はしない。キャッシュがなければ`undefined`（読み書きしない側に倒す）
- `useQuery`の`enabled: false`ではなく、`useSyncExternalStore`でクエリのキャッシュを購読する。理由：`useQuery`の通知は次のタスクまで遅れ、遅れる間にログアウト・401の直後でも前の利用者のキーへ書く窓ができる。この購読ならキャッシュの変化に同期して反映できる
- **利用者IDが変わったときだけ通知する**。理由：キャッシュの通知を無条件に受けると、別の部品の描画中に起きたクエリの追加にも反応して再描画を予約し、「描画中に別のコンポーネントを更新した」という警告が出る（E2Eで見つかった）
- 描画したまま利用者が替わっても前の利用者の本文を新しい利用者のキーに書かないよう、二重に守る：①`MessageComposer`の`key`に利用者IDを含めて作り直す ②`useDraft`はマウント時の利用者IDを持ち、今と違えば書き込まない

## 離脱の確認の流れ

- **変更あり**：`MessageComposer`が、本文が空白だけでなく、かつ復元した値（なければ空）と違うときに真とする。復元したまま離れたときは確認を出さず、下書きも残す（C-170）。値はフォームの`useWatch`から導き、State にしない
- **確認の待ちは1つ**：`LeaveGuardProvider`は確認の待ちを `none`／ブロッカーが止めた遷移／ログアウトの確認 のどれか1つだけ持ち、ダイアログも1つだけ描く。ルーター1つにつきブロッカーは1つなので、**#245でほかの入力画面が離脱の確認を使うときも、この`LeaveGuardProvider`と`useLeaveGuard`を使い回す**
- **止める遷移**：変更中の見張りが1つでもあり、移動先の `pathname` が現在と違うとき。ブラウザの戻る・部屋の切り替え（`/channels/A`→`/channels/B`）も止める。同じパスでの `thread` の変更は、該当する返信欄に変更があるときに止める（#245）。認証状態の変化による `/login` への遷移と送信中の遷移は、下の「送信の間に離脱を待たせる」に従う
- **ダイアログ**：「入力した内容は失われます」。「編集を続ける」・Escで留まり、本文は残る。「破棄して離れる」は、見張りの`onDiscard`（下書きの削除）を呼んでから遷移を進める
- **再読み込み・タブを閉じる**：`useLeaveGuard`が、変更ありの間だけ`beforeunload`を購読し、`preventDefault`と`returnValue = ""`を設定する。下書きは消さない。【#338：資格を失って読み込み直す間は、`before-unload-suppression.ts`の印（`suppressBeforeUnload`で立て、`restoreBeforeUnload`で外す。立てる・外すのは`features/access-loss`の入口だけ）が立っていれば、この処理は何もしない（確認を出さずに読み込み直す）。[access-loss.md](access-loss.md)】
- **ログアウトの前の確認**：`LogoutButton`は、変更があるとき（`hasChanges`）だけ`confirmLeave()`（`Promise<boolean>`）を呼び、真が返ったときに`mutate`する。変更がないとき・提供元がないときは、`confirmLeave`を経由せず同期のまま`mutate`を呼ぶ（連打で1回の動きを保つ）。「編集を続ける」ならAPIを呼ばない。「破棄して離れる」は見張りの`onDiscard`を呼ばない（消去はログアウトの成功時の`removeUserDrafts`だけ。APIが失敗したら下書きも本文も残る）
- **競合の扱い**（`LeaveGuardProvider`）：
  - ログアウトの確認の待ち中に場所（`location.key`）が変わった（401の自動ログアウトを含む）ら、待ちを`false`で終える。この判定は「見張りがなくなった」より先に行う。さらに`LogoutButton`は、真を受け取った時点で自分が外れている・セッションのキャッシュがなければ`mutate`しない
  - ログアウトの確認の待ち中に見張りがなくなったら、失う下書きがもうないので`true`で終えてログアウトを進める
  - ログアウトの確認の待ち中にブロッカーが遷移を止めたら（戻る等）、`blocker.reset()`して重ねない（ログアウトの確認を優先する）
  - ブロッカーの確認を表示している間に`confirmLeave()`が呼ばれたら、すぐ`false`を返す。待ち中の連打（2回目以降）も、すぐ`false`を返す
  - ブロッカーの確認の表示中に見張りがなくなったら、確認を閉じて遷移を進める
  - 【後から変更】確認を閉じて遷移を進める処理（`proceed()`）と、ログアウトの確認の待ち中にブロッカーが止めたときの取り消し（`reset()`）は、effect の中で直接呼ばず、次のタスク（`setTimeout` 0）に遅らせる。理由：描画の後に別の遷移（401の`/login`）が済んでブロッカーが`unblocked`に戻っていることがあり、`unblocked`のブロッカーに`proceed()`・`reset()`を呼ぶと React Router が`Invalid blocker state transition`を投げるため（品質チェックで検出）
  - 【後から変更】`proceed()`・`reset()`は`settleBlocker`に集約し、呼ぶ前に ①最新の描画のブロッカーが`blocked` ②処理中でない ③`window.history.state.key`が描画中の`location.key`と同じ、を確かめる。理由：React Router 8.5.1 は状態の更新を`startTransition`で反映するため、ルーターの本当の状態と描画がずれることがあり、ブラウザの履歴はルーターの状態より先に更新される（POPでは`history.go(-delta)`が非同期で、止めている間の履歴は描画中の場所に戻る）。memory router（jsdom）には履歴のキーがないため ①②だけで判断する（実ブラウザの分岐はE2Eで確かめる）
  - 【後から変更】「破棄して離れる」の素早い2回押しは、1回目で処理中の印を立て、2回目は何もしない
- **フォーカスの戻し先**：確認を閉じたら、遷移を始めた要素（`shouldBlock`の時点の`document.activeElement`）へ戻す。その要素が文書から外れた・見えない（スマホ幅のドロワーが閉じたなど。`checkVisibility`）ときは、入力欄へ戻す（入力欄がなければ`body`に落ちるのを避けるため、見張りの`focus`）。ログアウトの確認を閉じたときは入力欄へ戻す。`confirmLeave()`が`false`を受けた呼び出し側は、フォーカスを戻さない（戻すのはProviderがダイアログを閉じたときだけ）【後から変更】戻し先は、遷移を始めた要素が文書にあり表示されていればそこ。そうでなければ（`checkVisibility`が偽、文書から外れた、`HTMLElement`でない＝SVGなど）入力欄
- **提供元がないとき**（既存のテストの`MemoryRouter`・ルーターなし）は、アプリ内の離脱の確認とログアウトの確認だけが働かない。`beforeunload`は働く
- スマホ幅のドロワーのリンクから移ったときは、ドロワーが閉じて確認ダイアログだけが出て、フォーカスは「編集を続ける」に移る
- `showModal()`は、開いている`popover="auto"`（アバターメニュー）を閉じる。そのためログアウトの確認の後に出る「ログアウト中」と失敗の表示は、メニューの中では隠れる。これに対処するのが、下の`LogoutFailureNotice`

### 送信の間に離脱を待たせる（#464、C-232）

一度だけの結果を返す送信では、`useLeaveGuard` に `busy` の関数を渡せる。関数は入力の変更の有無にかかわらず登録する。ルーターとログアウトの入口が同期して読むので、送信イベントの直後から待たせられる。破棄の確認には、変更のある見張りだけを使う。文書の再読み込みとタブを閉じる操作には、変更中または送信中にブラウザの警告を使う。

`LeaveGuardProvider` は止めた理由を遷移ごとのブロッカーに結び付け、確認の描画・自動の処理・ダイアログの操作で同じ理由を使う。一つ前の停止が描画されたまま次の停止を受け取った場合も、送信中に止めた遷移は確認を表示せず `reset()` する。あとから見張りが外れても再開しない。自動の処理とダイアログの操作は、処理の対象がルーターでいま止まっている遷移かを確かめる。`confirmLeave()` は、送信中の見張りがあればすぐに `false` を返す。

認証の失効を扱う処理と、ログアウトの完了を扱う処理は、認証状態の変化による移動であることを `authLoginState` で伝える。この印を付けた `/login` への遷移は確認を経ずに通す。利用者が起こす遷移には通常の離脱確認が働き、送信中なら待たせる。履歴を移動した場合は履歴項目の印を判定に使わない。初回セットアップと再有効化のダイアログも、送信中の `busy` とこの判定を使う（#469、C-234）。

## ログアウトの流れ（0-2 AC-8）

1. `LogoutButton`：変更があれば確認。真なら`useLogout`の`mutate`
2. `useLogout`の`onMutate`：押した時点のセッションから利用者IDを確定する（応答を待つ間にキャッシュが替わっても、消す対象は変わらない）。セッションのキャッシュがなければ消す対象を決められないので消去を飛ばす（ログアウトは進める）
3. APIが成功：`onSuccess`で`removeDraftsOf`が下書きを消す（保存先が開けない端末には、このアプリが保存したものもないので成功扱い）。その後`queryClient.clear()`、`authLoginState` を付けて `/login` に置き換え遷移する。`replace`は消去の失敗のときも保つ（0-2 AC-8を退行させない）
4. APIが失敗：何も消さず、画面に留まる。失敗はアバターメニューの中（`LogoutButton`）と、`LogoutFailureNotice`の両方に出る
5. **消去に失敗したとき**（想定外の例外を含む）：投げ直さず、ログアウトは進める（`clear()`で`mutationCache`も消え、ボタンも外れるため、エラーを見せる場所がない。失敗を投げ直すと「ログアウトできませんでした」という事実と違う表示になる）。`navigate`の`state`に`draftCleanupFailed: true`を付け、ログイン画面（S-02）の`DraftCleanupNotice`が「この端末の下書きを消せませんでした。共用の端末では、ブラウザのサイトデータを削除してください。」を出す。`DraftCleanupNotice`は`location.state`を`unknown`で受け、Zodで判定する
   - **ログに残せない理由**：後始末の失敗なので、本来は主の処理の結果を変えずにログへ残す（AGENTS.mdの例外）。しかしフロントエンドに共通のロガーがなく（#234）、`console.*`は禁止のため残せない。代わりに画面の案内で知らせる。#234に「下書きの消去の失敗もログに残す」と追記する

### `LogoutFailureNotice`（ログアウトの失敗の案内）

- `useMutationState`（`mutationKey`が`authKeys.logout`）の**直近**の状態が`error`のときだけ、共通レイアウトのヘッダーの直下に`role="alert"`の`Alert`を出す。次のログアウトを始めると消える（実行中・成功・初期では出さない）
- 新しく`error`になったとき（直近の`submittedAt`が前回処理したものと違うとき）だけ、案内へフォーカスを移す（再マウントでは移さない）。ただし、利用者が見えている要素を触っているときは奪わない：`shouldFocusLogoutFailure`が、`document.activeElement`が`body`・`null`、または`checkVisibility`が偽の要素の中（閉じた`popover`・`dialog`）のときだけ移す。`checkVisibility`がない環境（jsdom）では、失敗を見えなくしない側に倒して移す。移さないときも`scrollIntoView({ block: "nearest" })`で表示域に入れる
- 案内は、直近が`error`の間、別の画面へ移っても再読み込みか次のログアウトまで出続ける（共用の端末での安全の点で問題がないため、そのままにしている）

## 既知の限界

- **開発者ツールで読める**：`localStorage`の下書きは、同じ端末で開発者ツールを使えば読める。暗号化はしない（C-170）。同じ端末の別の社員には画面上で見えない（論理的な分離）
- **別のタブのログアウト後の書き戻し**：タブ1でログアウトしても、タブ2はセッションのキャッシュが残り、次の401までは入力のたびに元の利用者のキーへ書き込む。`BroadcastChannel`は入れない。次のポーリングの401で入力欄が閉じ、書かれた下書きは7日で消え、次のログアウトでも消える。【#341（C-208）の範囲の注記：この「入れない」は、ログアウト・利用者の切り替え（#298）を、別のタブへ伝えることについての決定で、そのまま。資格の喪失の「確かめのきっかけ」にだけは、`BroadcastChannel`を使う（`frontend/src/features/access-loss/access-loss-broadcast.ts`。利用者の決定の Q1。[access-loss.md](access-loss.md)・[ADR-0034](../adr/0034-cross-tab-access-loss-hint.md)）。下書きの`storage`イベントを購読しないこと（C-117）も、変えない。元の記述は残す】
- **ログイン画面の案内が残る**：「下書きを消せなかった」案内は履歴の`state`に残るため、ログイン画面を再読み込みするとまた出る
- **失敗の案内が出続ける**：上の`LogoutFailureNotice`の項のとおり
- **読み上げの重複**：確認を出さない経路でログアウトが失敗したとき、アバターメニューが開いていれば、メニューの中と`LogoutFailureNotice`の両方に同じ文言が出うる（読み上げが重なる）。E2Eは、隠れた要素を除く`getByRole("alert")`か、案内の領域に絞ったlocatorを使う
- **DMの相手が無効になったとき**：入力欄が閉じ、下書きは7日かログアウトまで端末に残る（画面には出ない）
- **資格を失った案件の部屋の下書き（#340・C-207）の限界**：
  - 別のタブで、同じ利用者が同じ部屋の入力欄を開いていると、その入力のたびに下書きが書き戻されうる（`storage`イベントは購読しない。C-117）。【#341（C-208）で、隙間を縮めたが、塞いではいない】合図を受けたタブは、下書きを**消さない**（確かめの応答を返した利用者が、画面の利用者と同じとは限らず〔#298・#376〕、消すと戻らないため）。受けたタブが、確かめで非参加・404 と分かって入口に進んだ場合だけ、入口が待機に入ると入力欄が隠れ、書き戻しが止まる（合図を受けてから待機に入るまでの間の入力は、書き戻されうる）。**入口に進む処理がなく、入力欄が操作できる状態**（確かめが 5xx・通信の失敗・参加者のまま、合図を捨てた〔利用者が違う・参加者の概要がない・確かめ中・入口が`idle`でない〕、`BroadcastChannel`が使えない環境）では、これまでどおり書き戻しが続く。残った下書きは、保存から7日・ログアウトで消える。塞ぐのは、#298（画面の利用者と通信の利用者の食い違いの、根本の対応。方式は未決定）の後。#376 は、喪失を確定する前に、セッションの API で利用者を確かめる、画面だけの変更で直す**方針**（利用者に確認中）で、応答と利用者を結び付けるものではないため、別のタブの書き戻しは塞がない。【#298・#376（C-209。[ADR-0035](../adr/0035-session-user-mismatch-header.md)）で、画面の利用者と通信の利用者の食い違いは、画面が想定の利用者を要求ヘッダーで伝え、サーバーが断る方式になった（画面だけの確かめ直しの方針は取り下げた）。別の利用者に替わったと分かったタブは、ページごと読み込み直す（受理済みの操作を最大5秒待つ。入力欄は覆いで隠れる）。ただし、この決定の「受けたタブは下書きを消さない」（ADR-0034）は変えていないので、別のタブの書き戻しの限界は、これまでどおり。元の記述は残す】
  - ブラウザの「戻る」で、前の文書がそのまま復元されると（bfcache）、復元された入力欄から入力して、消した下書きを、前の文書の利用者・部屋のキーへ保存し直せる。#342で扱う【#342 の 342-A（C-212）で扱った：離れるとき、案件の中身を持つ文書の入力欄は隠れ、操作できない（`inert`）。戻ったときは、資格を確かめるまで出ない。資格が残っていれば、入力を保ったまま外れる。外されていれば（非参加・404）、既存の確定と同じ順で、その案件の部屋の下書きを消し（C-207）、覆ったまま読み込み直す（保存していない入力は消える）。概要の 403 では、下書きは消さず、保存していない入力を失う。実際の復元の確かめは、2026-11-28 に、開発用のサーバーと Chrome（DevTools の MCP）で行った。M1・M2 は合格、M3 は守りの動きは合格で、入力の保持は既知の限界（C-212）。結果は Issue #342 のコメント。[access-loss.md](access-loss.md)の「bfcache の復元の守り」。元の記述は残す】
  - **確かめられないまま読み込み直した場合は消さない**（利用者の決定。2026-11-22 の Q2）。概要の取り直しが5xx・通信の失敗のとき、参加者のままかもしれないので消さない。本当に外されていた場合は、読み込み直した後は部屋のIDが分からず（概要の部屋のIDは非参加者には入らない）、消し直せない。その部屋の下書きは、保存から7日が過ぎた後の、次の起動（`purgeExpiredDraftsOnStartup`）か読み取りのとき、または、ログアウトの成功（`removeUserDrafts`）のときまで、端末に残る（7日後に動くタイマーはない。画面には出ない）
  - **消せなかった場合**（保存先を開けない・削除が使えない例外）は、書きかけが残っている可能性を、読み込み直した後の知らせで伝える（[access-loss.md](access-loss.md)）。ログには残さない（画面の側のログの仕組みは#372）。知らせの保存も失敗したときは、利用者に伝わらない
  - 部屋のIDを一度も受け取っていない（詳細も、参加者の概要の部屋のIDもない）まま確定した場合は、消さない（その描画で入力欄は描かれず、書かれた下書きもない）。以前の文書で保存した下書きが残ることがある
  - 【#551（2026-12-28。本人の決定 C-251）】案件のアーカイブ・資格の喪失での消し方は、いまの版（根拠を得始めた時刻までに書かれた分だけを、参加の期間ごとに1回消す）のまま仕上げる。まれに main より多く消え得る順番と、逆に端末に残る場面は [access-loss.md](access-loss.md) の「既知の限界」の #551 の段。アーカイブの確認の画面では、入力中の参加者の書きかけが消えることを前もって案内する（[cases.md](cases.md) の 151-b）

## 主な入出力

| 関数 | 入力 | 出力・副作用 |
| --- | --- | --- |
| `readDraft(storage, userId, scope, now)` | 保存先・利用者ID・scope・現在時刻 | 本文または`null`。期限切れ・壊れた値はキーを消して`null` |
| `writeDraft(storage, userId, scope, body, now)` | 同上＋本文 | 空白だけなら消す。そうでなければ`{ body, updatedAt: now }`を保存 |
| `removeDraft(storage, userId, scope)`・`removeUserDrafts(storage, userId)` | 保存先・利用者ID（・scope） | 1件／その利用者の全件を消す |
| `removeRoomDrafts(storage, userId, roomId)`（#340） | 保存先・利用者ID・部屋ID | その利用者の、`room:<部屋ID>`の1件と、`thread:<部屋ID>:`で始まる全件を消す。先にキーを集めてから消す。保存先が使えない例外は`DraftStorageUnavailableError`にして投げ、ほかは変えずに投げる |
| `removeRoomDrafts(storage, userId, roomId, writtenUpTo)`・`hasRoomDraftsWrittenAfter(storage, userId, roomId, time)`（#151 再レビュー 重大2） | 上＋時刻 | `writtenUpTo`より後に書かれた（`updatedAt`が大きい）下書きは残し、残した数を返す（省くとすべて消す。壊れた値は消す）。キーごとに読んでから消す。`hasRoomDraftsWrittenAfter`は読むだけで、その時刻より後の下書きがあるかを返す |
| `purgeExpiredDrafts(storage, now)` | 保存先・現在時刻 | 全利用者の期限切れ・壊れた値を消す |
| `purgeExpiredDraftsOnStartup(storage \| null, now)` | 保存先（なければ何もしない）・現在時刻 | 保存先が使えない例外だけ受け止める |
| `useDraft(userId, scope)` | 利用者ID（なければ読み書きしない）・scope | `initialBody`・`unavailable`・`save(body)`・`discard()` |
| `useLeaveGuard({ isDirty, onDiscard, focus })` | 変更の有無・破棄時の処理・フォーカスを戻す処理 | 見張りの登録と`beforeunload`の購読 |
| `confirmLeave()` | なし | 離れてよいか（`Promise<boolean>`） |

## テストの場所

- 単体：`frontend/src/features/drafts/draft-storage.test.ts`（保存・復元・空白・7日−1ms／ちょうど・未来の日時の境界・壊れた値・他の利用者・掃除の連続・fast-check・保存できない環境。#340：`removeRoomDrafts`が、その部屋の投稿・スレッドの返信だけを消し、ほかの部屋〔前方一致する別の部屋を含む〕・申請・ほかの利用者を残すこと、保存先が使えない例外の扱い）
- 資格の喪失での消去（#340）：`frontend/src/features/cases/hooks/useCaseWrites.room-drafts.test.ts`（`forgetCaseRoomDrafts`の`removed`・`failed`・想定外の例外）、`useCaseAccessLoss.drafts.test.tsx`（きっかけごとに、消す・消さない。読み込み直しの入口が先に呼ばれること、部屋のIDを覚えること）、`useParticipantWrites.leave.test.tsx`（本人の退出）、`frontend/src/pages/CaseAccessLoss.drafts.test.tsx`（画面の実際の入力欄で書いた下書きが、実際のキーで消えること）、`CaseAccessLossReload.drafts.test.tsx`（読み込み直しを待つ間・消せなかったときの知らせの種類）。[cases.md](cases.md)・[access-loss.md](access-loss.md)
- 離脱の確認：`frontend/src/features/leave-guard/leave-guard.test.tsx`（`createMemoryRouter`。ダイアログ・戻る・`/login`・確認の待ちの競合・`beforeunload`）
- 入力欄：`frontend/src/features/messages/messages.drafts.test.tsx`（復元・送信での消去・利用者の分離・複数のタブ・保存できない環境）
- 追加のテスト：`frontend/src/features/drafts/hooks/useDraft.test.ts`、`frontend/src/features/leave-guard/LeaveGuardProvider.test.tsx`、`frontend/src/features/leave-guard/components/LeaveConfirmDialog.test.tsx`。`leave-guard.test.tsx`は全テストで`console.error`に`Invalid blocker state transition`がないことも確かめる
- ログアウト：`frontend/src/features/auth/hooks/useLogout.drafts.test.tsx`、`auth/components/LogoutFailureNotice.test.tsx`（既存の`LogoutButton.test.tsx`は変えず、連打で1回の動きを保つ）、`auth/hooks/useSignedInUserId.test.tsx`、`auth/unauthenticated-handler.drafts.test.ts`（401では残る）、`frontend/src/features/app-shell/AppShell.logout-failure.test.tsx`、`frontend/src/pages/LoginPage.drafts.test.tsx`
- 保存しない画面：`frontend/src/drafts.no-pii.test.tsx`（ログイン・パスワード変更・再認証・プロフィール・チャンネルの作成申請・取引先・部署の入力で`localStorage`が空のまま）
- E2E：`e2e/message-drafts.spec.ts`（13件。「離脱の確認の表示中に401」「ブラウザの戻る（POP）」を追加。[e2e.md](../testing/e2e.md)）。シードは`e2e/seeds/message-drafts.sql`・`message-drafts-cleanup.sql`
- ミューテーション：[mutation.md](../testing/mutation.md)
- テストの期待値は`DRAFT_TTL_MS`などの本番の定義を読まず、`7 * 24 * 60 * 60 * 1000`・`5 * 60 * 1000`を独立に書く

## スレッドの返信の下書き（Issue #137）

元の記述は残し、#137で変わった点だけをここに書く。詳細は[threads.md](threads.md)。

- 上の「各Issueに残したもの」のうち、**スレッド返信の下書きは#137で実装した**。`draft-policy.ts`の`threadDraftScope`が、scopeを`thread:<部屋ID>:<親ID>`にする（#239で予約した形）。キーと値・期限・消す時点・離脱の確認は、部屋の入力欄と同じ【C-250により追記（#556 の先のPR）：別のタブの書きかけを消さない決まりも同じ。返信先を切り替えた後に前の返信の応答が届いた時は、前の返信欄の最後の値で比べ、書き足していれば前の返信の下書きを、その応答では消さない。ここで消さないのは、切り替えの時に破棄しなかった場合に限る。実際の画面では、返信欄を変えたまま別のスレッドを選ぶと離れる前の確認が出て（#245）、「破棄」を選べばその返信の下書きは消える。前の応答が勝手に消さないこととは別の動き。元の記述は残す】
- `MessageComposer`は`parentMessageId`を受け取ると返信の入力欄になる。同じ部屋の別のスレッドへ切り替えても前の本文が混ざらないよう、利用者IDとscopeを`key`にして入力欄を作り直す
- S-07を閉じる・S-35で別のスレッドへ切り替えるときは、URLのパスが変わらないため、画面の移動の確認が効かない（#245で扱う）。別の画面へ移るとき・ログアウトのときの確認は効く 【#245で解消。返信欄の変更を確認し、破棄の対象は該当する返信の下書き。】

## 案件の作成の申請の説明欄の下書き（Issue #146の146-A）

元の記述は残し、#146で変わった点だけをここに書く。詳細は[case-requests.md](case-requests.md)。

- 上の「各Issueに残したもの」のうち、**案件の申請（S-18）の下書きは#146（146-A）で実装した**。`draft-policy.ts`に`caseRequestDraftScope`（固定の値。申請の画面は1つのため）を足し、`index.ts`から公開した。部屋・スレッドのscopeと重ならない
- 保存するのは**説明欄だけ**。件名・取引先・担当部署・候補・納期は保存しない（C-82・C-117）。`CaseRequestWorkspace`が`useDraft(userId, caseRequestDraftScope())`を1つだけ開き、フォームに渡す。送信が成功したら`discard`で消し、失敗したら残す。保存先が使えないとき（`unavailable`）も入力と送信はできる【C-250により追記（#556 の先のPR）：送信の成功で消すのは、説明が送った時のままの時だけ。応答を待つ間に説明を変えていたら、ほかの欄だけを空に戻し、説明は「変更あり」で残す。`discard`は、この欄が最後に書いた値が今も端末にある時だけ消す。元の記述は残す】
- 「修正して再申請」でフォームに値を入れたときは、元の申請の説明を入れ、それも下書きとして保存する【C-250により追記（#556 の先のPR）：`startResubmit`は変えていない。空白でない元の説明は今どおり無条件に上書きする（後のPRで扱う）。元の説明が空のときは、空の保存が控えとの照合を通るため、開いた後に別のタブが保存した説明は残る。元の記述は残す】
- 離脱の確認（S-18から離れるときの確認）は、この子では作らない（#245） 【#245で実装。復元した値を基準にし、変更を破棄したときは説明の下書きも消す。】

## ほかの入力画面の離脱の確認（Issue #245）

対象は、文字を入力するフォームとダイアログ、およびメッセージのその場の編集。画面の移動、ブラウザの戻る、手動ログアウトではアプリの確認を出し、再読み込みとタブを閉じる操作ではブラウザ標準の警告を出す。モーダルをキャンセル・Esc で閉じる操作も確認の対象にする。画面内の入力欄をキャンセル・Esc で閉じる操作はその場で閉じる。新たに確認を付けたフォームでは入力を開いた値と完全に比べ、成功後の状態を新しい基準にする。スレッドの返信欄は、空白以外の本文が復元した値から変わったときに確認する（C-170）。

| 対象 | 部品 |
| --- | --- |
| プロフィール・申請・登録 | `ProfileForm`、`ChannelRequestForm`、`CaseRequestForm`、`DepartmentCreateForm`、`AccountForm`、`PasswordChangeForm`、`SetupForm` |
| モーダル | `AccountInfoDialog`、`FolderNameDialog`、`PersonalFolderNameDialog`、`CaseTodoEditDialog`、チャンネル・案件の `RejectReasonDialog`、退職処理の `RejectDialog` |
| 画面内の入力欄 | `CaseTodoAddForm`、`ClientForm`、`DepartmentRenameForm`、`MessageEditForm` |
| スレッドの返信 | `MessageComposer`（返信欄）、`ThreadPane` |

- `useLeaveGuard` の `release()` は、その入力欄の登録と `beforeunload` の購読を同期で解除する。保存直後に遷移する部署作成・パスワード変更で使う。同じ入力欄では、変更なしに戻ってから再編集すると見張りを付け直す。
- モーダルの `useGuardedClose` は送信中の閉じる操作を抑え、入力に変更があれば `confirmLeave({ focus })` を呼ぶ。「編集を続ける」を選ぶとモーダルの入力欄へ戻る。引数を省略する手動ログアウトでは登録順の最初の入力欄へ戻す。
- `LeaveGuardProvider` はパスが変わる遷移ではすべての見張りを対象にする。同じパスでクエリの値が変わるときは、対応する `searchParam` を登録した見張りだけを対象にする。スレッドの返信欄と投稿済みの返信の編集欄は `thread` を登録する。「破棄して離れる」は対象の入力を破棄し、下書きの削除は該当する返信だけに行う。確認中にその遷移の対象がすべてなくなれば、ほかに入力が残っていても自動で移動を進める。破棄でも自動の再開でも、同じパスでクエリが変わる場合は、移動先へ起点の要素を一度だけ渡し、移動先の初期フォーカスを保つ。手動ログアウトでは全体の登録数で判定する。
- 案件の作成申請では、復元した説明を基準にする。変更してから破棄すると説明の下書きを消す。【C-250により追記（#556 の先のPR）：消すのは、この欄が最後に書いた値が今も端末にある時だけ。送信の応答を待つ間に書き足した説明が残った後は、空の新規の申請を基準にする】社員情報・パスワード・再認証とその場のメッセージ編集の入力は端末に保存しない。
- 単体テストは `features/leave-guard/leave-guard.forms.test.tsx`、`hooks/useGuardedClose.test.tsx` と各機能の `*.leave-guard.test.tsx`。E2E は `e2e/leave-guard-forms.spec.ts`。

## 資格を失った案件の部屋の下書きを消す（Issue #340）

元の記述は残し、#340（C-207）で変わった点だけをここに書く。上の「期限と消す時点」の表の末尾の行と、「既知の限界」の#340の項が、この節の要点である。

- 目的：資格を失った人の端末に、案件の中身（自分の書きかけ・メンションした参加者の名前）を残さない。C-190の(6)「下書きは消さない」を、**資格を失った案件の部屋のメッセージの下書きに限って**改めた。ほかの部屋・申請の下書きは、これまでどおり消さない
- 消す対象：確定を始めた時点の利用者の、その案件の部屋の下書き（`room:<部屋ID>`の1件と、`thread:<部屋ID>:`で始まるスレッドの返信すべて）。`removeRoomDrafts`が、`roomDraftScope`と`roomThreadDraftScopePrefix`で絞る
- 呼ぶ側：`frontend/src/features/cases/hooks/useCaseWrites.ts`の`forgetCaseRoomDrafts`（結果を`removed`か`failed`で返す）と`forgetCaseRoomDraftsAfterLoss`（`failed`のときだけ、`features/access-loss`の`noteDraftsRemain`を呼ぶ）。**確定していない片付け（`forgetCaseContent`）には入れない**（取り直せるキャッシュと違い、下書きは消すと戻らないため）。流れと条件は[cases.md](cases.md)の「資格を失ったときの画面の切り替え（#308）」の9
- 保存先を開けない（`openDraftStorage`が`null`）・`DraftStorageUnavailableError`は`failed`（保存した後に使えなくなった可能性があるため、成功とは扱わない）。ほかの例外は受け止めず、呼び出し元へ伝える。読み込み直しの要求は、消去より先に済んでいる

### S-17 の外での確定（Issue #339。C-210）

元の記述は残し、#339 で変わった点だけをここに書く。

- 消す場合に、**画面の外の確定**を加えた：取得済みの返信・部屋の 403・404、スレッド一覧の行の消失からの確かめが、非参加（`lost`）・404（`notFound`）と確定したとき（見張りの`settleOutside`。[access-loss.md](access-loss.md)の「S-17 の外での検出」）。実績がある初回の非参加・404 も、取得で届いた新しい概要の答えで確定したとき（`confirmFirstOutsider`）。確かめられない（`unverified`）・参加者・利用者の切り替え（`switched`）・実績のない初回の非参加・404 では、これまでどおり消さない
- **処理の印**：下書きの処理は、利用者・案件ごと、**参加の期間ごとに1回**（見張りの`forgetCaseRoomDraftsOnce`。S-17 も同じ印を使う）。消去は、呼んだ時点の保存の内容を消すので、1回目の後に、同じ持ち主が書いた新しい下書きを、同じ喪失の2回目の確定・遅れて届いた古い確定で、消さないため。`unverified`のときは、処理済みにしない（その後に確定した場合に、消せるように）。期間は、参加者に戻ったと分かったときに進める（再参加の後の、本当の再びの喪失では、また消す）
- **ログインし直しとの見分け**【#151 質問48（2026-12-17。利用者の回答 A）。元の記述は残す】：消す直前に、喪失の根拠を得る前のログインの世代を照らす（見張りの`confirmCaseAccessLossOnce`。印は上と同じ）。別のタブでログインし直したと見分けたら、いまのログインで確かめ直して喪失が確定したときだけ消す。見分けられないときは消さず、読み込み直した後の知らせで、残っている可能性を本文なしで伝える（`lostDraftsRemain`）。詳しくは [access-loss.md](./access-loss.md) の「ログインの世代」の項
- **同じログインの証拠にしないもの**【#151 静的レビュー（2026-12-17）。元の記述は残す】：世代の読み出しの一時的な拒否（控えた時といまの両方を含む）は、見分けられないときと同じに扱う（消さない）。前の世代を消せなかったログインは、そのタブが次に下書きを書く直前（`writeDraft`の前に`setBeforeDraftWrite`で渡した確かめ）に世代を書き直す【#551 に main（#556 の後）を取り込んだ時に補う：#556 で入力欄（`useDraft`）が`writeDraftRaw`を直接呼ぶようになったため、確かめは`writeDraftRaw`の中、書く直前で行う。`writeDraft`もここを通る】。下書きの保存そのものは止めない。確かめ直しで参加者と分かったときは、その案件の喪失の知らせを出さない（質問50 A）
- **部屋の ID の取得元**：返信の親の部屋・スレッド一覧の行の部屋・実績の判定に使った部屋（`caseRoomEvidence`が、判定と同じ読み方で返す）・概要と詳細の`channelId`・チャンネルの詳細の対応。片付けの前に得る。得られなければ消さない（ID を求める追加の通信・保存のキーの推測はしない）
- 範囲（消す下書き）・持ち主・失敗の扱い（消せなかったときの知らせ）は、#340 のまま。別のタブの書き戻し・bfcache の限界も変わらない
- **根拠より後の下書き**【#151 再レビュー（2026-12-17。41134512 の重大2）。元の記述は残す】：喪失の根拠を得始めた時刻（確かめの取得の開始）より後に書かれた下書きは、その根拠では消さない。あれば、消す前にいまのログインで確かめ直し、非参加・404 のときだけ、控え直した時刻までの下書きを消す。照らした後・消す前に書かれた下書きは残し、`forgetCaseRoomDrafts`が`kept`を返して「残っている」の知らせにする（呼ぶ側の`removed`・`failed`に`kept`が加わった。`forgetCaseRoomDraftsAfterLoss`は変えていない）。保存の形式は変えない（既存の`updatedAt`を使う）。詳細は[access-loss.md](access-loss.md)

## 別のタブの書きかけを消さない（Issue #556 の先のPR。C-250）

元の記述は残し、変わった点だけを書く。同じ欄を2つのタブで開いた時に、片方の送信の成功（添付だけ・説明なしを含む）・1回で空にする・「破棄して離れる」で、もう片方が後から保存した書きかけを端末から消さない。対象は投稿・返信（チャンネル・DM・案件）と申請の説明。読み取り専用の欄（`LockedDraft`）と「修正して再申請」の置き換えは対象外。

**決まり1（`useDraft`・`draft-storage.ts`）**
- `useDraft`は「控え」（この欄が最後に書いた生の値。JSON の文字列そのもの）を`useRef`に持つ。開いた時に`readDraftEntry`で読んだ生の値で始め、無ければ`null`。送信の応答の後など、古い描画の関数からも最新の控えを見るため、状態ではなく参照にした
- 控えを替えるのは、`writeDraftRaw`の`setItem`が成功して生の値を返した時だけ。容量不足などの失敗と、書き込みを止めた後の早い戻りでは替えない。書く処理は今どおり無条件に上書きする（交互に書くと後の方が残る。C-117・C-170）
- 消す操作（空白だけの`save`・`discard`）は`removeDraftIfUnchanged`を通す。消す直前に今の値を読み、控えと同じ時だけ`removeItem`を呼ぶ。無い同士も同じとみなす。消した後も、違う値で消さなかった後も、控えは`null`にする
- `removeDraftIfUnchanged(storage, userId, scope, expectedRaw)`は、利用者と scope からキーを組む薄い関数。中の`removeKeyIfUnchanged(storage, key, expectedRaw)`は完全なキーを受け、照合と消去をこの1か所に置く。今は`removeDraftIfUnchanged`から呼ぶだけで、`draft-storage.ts`の内部だけで使い、公開の入口`index.ts`は変えていない。#551 の書きかけの消し方に使うことは前提にしない（#551 は本人の決定で、その計画のいまの版のまま仕上げる）
- 消す直前の読み取りが保存先の例外（`SecurityError`・`QuotaExceededError`）なら、消さずに`DraftStorageUnavailableError`を投げ、`useDraft`が「この環境では下書きを一時保存できません」の状態にする。以後は開き直すまで、その欄の空白でない本文を保存しない。想定外の例外は投げ直す
- `readDraftContent`・`writeDraft`の戻り値の形と、保存の形（キー・値）は変えていない。利用者が替わった後の古い関数は、閉じ込めた前の利用者のキーにしか触れない

**決まり2（`MessageComposer`・`CaseRequestForm`）**
- 送信を押した時（`onSubmit`の最初）に、メッセージは本文と宛先（利用者ID・始まり・終わりの組）、申請は説明を写す。成功の時に、その欄の最後の値と比べる。最後の値の持ち方は2つで違う。メッセージ（投稿・返信）は、入力のたびに最後の本文と宛先を参照（`useRef`）に写す。申請は写さず、成功の時に、送ったフォームの`getValues("description")`を読む。どちらも、入力欄が作り直された後（返信先の切り替え・「修正して再申請」）に前の応答が届いても、送った欄の最後の値で比べる
- 送った時のままなら、今どおり空にして決まり1で消す。変えていたら（宛先だけ替えた時も含む）消さない。メッセージは本文と宛先を残し、添付は片付け、`onPosted`は1回呼ぶ。申請はほかの欄・候補・再申請の印を空に戻し（`reset(blankValues(""))`）、説明だけを`setValue`の`shouldDirty`で「変更あり」に入れ直す
- メッセージの離脱の確認は、比べる相手を「復元した本文」から「基準」に替えた。基準は最初は復元した本文で、送信に成功した後は空。成功で何も残らなければ見張りは外れ、待っているログアウトの確認はそのまま進む。残れば確認が続く
- 失敗・取り消し・中止は今どおり、何も消さない

**残る限界**（本人に伝えるもの。#556 の計画 第3版 第4節・第9節）
- 別のタブの新しい入力が残り、送った文や破棄した文を含むことがある（送信・空にする・破棄の後に、別のタブの値が出る）
- 送信の応答を待つ間に書き足した時は、送った部分も入力欄に残る。もう一度送らないよう自分で消す
- 書き足しの保存に失敗していた時、端末には古い値が残り、次に開くとそれが出る
- 消す直前の読み取りだけが失敗すると、送った文・破棄した文が端末に残る。「破棄して離れる」ではすぐ移るため、案内は見えない
- 消す直前の読み取りと`removeItem`の間に別のタブが書いた分と、別のタブが同じ値を同じミリ秒に書いた分は区別できない
- 「修正して再申請」の置き換え（応答の前の再申請で、新しいフォームの説明が端末から消える場合を含む）は後のPRまで残る
- 復元した本文をそのまま送り、成功の前に宛先だけ替えて離れる時は、本文が基準（復元した本文）と同じなので確認が出ない（今のまま）。空欄から新しく書いて送った時は、本文が基準と違うので、成功の前から確認が出る。成功の後は基準が空になるので、宛先だけ替えて本文が残った時も確認が出る

## 関係するIssue・ADR

- Issue #239：本Issue。親は#133（メッセージ）。#234（フロントエンドの共通ロガー。消去の失敗を記録する）、#245（ほかの入力画面の離脱の確認。この設計の提供元を使い回す）
- Issue #146（146-A）：案件の作成の申請の説明欄の下書き（scope `case-request:new`）を足した（上の節）
- 決定：C-170（C-82・C-117を具体化）。ADR-0020 (c)（ルーティングの枠・認証・テスト基盤の変更）に当たるため、ミューテーションとE2Eを全体で実行する
- 関連：[messages.md](messages.md)（入力欄）、[auth-session.md](auth-session.md)（ログアウト・401）、[app-shell.md](app-shell.md)（共通レイアウト）、[dms.md](dms.md)
- Issue #556（先のPR）：送信・空にする・破棄で、別のタブの書きかけと、応答を待つ間の書き足しを消さない。決定記録C-250。試験は`draft-storage.test.ts`・`useDraft.test.ts`・`messages.drafts.test.tsx`・`threads.drafts.test.tsx`・`CaseRequestPage.drafts.test.tsx`の「#556」と、`e2e/message-drafts.spec.ts`の2件
- Issue #137：スレッド返信の下書き（scope `thread:`）を足した。詳細は[threads.md](threads.md)。決定記録C-172
- Issue #339（親 #323）：S-17 の外での確定でも、同じ下書きを消す（処理は参加の期間ごとに1回）。決定記録C-210、[ADR-0036](../adr/0036-case-access-loss-outside-view.md)
- Issue #340（親 #323）：資格を失った案件の部屋のメッセージの下書きを消す。決定記録C-207、[ADR-0033](../adr/0033-reload-page-after-access-loss.md)。別のタブは#341（C-208・[ADR-0034](../adr/0034-cross-tab-access-loss-hint.md)。書き戻しの隙間は縮めただけ）、bfcacheは#342、画面の側のログは#372
