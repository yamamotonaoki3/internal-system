# 設計書：管理・決裁の画面の資格喪失の共通の守り（Issue #506 の 506-a・506-b）

管理の画面を開いている間に資格を失ったら、中身とキャッシュを捨てて、理由を知らせて、見られる画面へ移す（C-240 の 5）。#154 で部署の画面に作った形を、共通の部品にした。API・DB は変えない（フロントエンドだけ）。表示の制御であり、認可はサーバーが要求ごとに行う。

## 目的と範囲

- 506-a の範囲：S-24・S-08（部署。移し替えだけで動きと文は変えない）、S-32（共通フォルダ）、S-39（チャンネル管理）
- 506-b の範囲：S-11（チャンネル作成の申請の承認）、S-29（案件作成の申請の承認）
- 範囲の外：S-22・S-23・S-36・退職の審査（506-c）、送信の直前の資格の確かめ（#536）

## 喪失の 3 つの段

| 段 | 確定する条件 | 画面の動き |
| --- | --- | --- |
| 画面全体（共通） | 同じ利用者のセッションに権限 ID が無い | 中身を外し、ホームへ置き換えで移り、理由を一度だけ出す |
| 画面全体（S-39・部署・S-11・S-29） | 一覧・1件の取得が `403 FORBIDDEN`（取得の失敗が届いた時点で確定する。描画を待たない） | 同上 |
| 範囲（S-32 だけ） | 権限 ID は残るが、開いている範囲を管理できない（自部署が替わった、全体管理者の資格だけが無くなった）。一覧の `403` だけでは確定せず、先にセッションと自部署を確かめる。`403` が無くても、セッション・プロフィールの更新で分かれば同じ扱い | 管理できない範囲の管理のキャッシュと書き込みを捨て、管理できる範囲へ切り替える |
| 対象（S-39） | 1件の取得（EP-2-43）が `404` | その対象のダイアログと入力だけを閉じ、名前の無い文を出す。取り直した一覧が届くまで古い行を出さず、送信中だった操作の完了の文も出さない |
| 対象（S-11・S-29） | 決裁の送信が `404` | その申請のダイアログ・理由・候補と一覧の中身を捨て、名前の無い文（`reviewTargetLostText`）を出して画面に残り、一覧を取り直す。状態の切り替え中の仮の一覧にも、その申請の行を出さない。決裁を送った後に画面を離れて開き直した場合は、いま開いている画面に伝える（`lost-target.ts`）。閉じるのはその申請の確認だけで、別の申請の確認は残す。ログアウトして入り直した後に届く、前のセッションの決裁の応答は使わない |

権限も範囲も対象も残る拒否は、今までどおり文を出して入力を保つ（C-220）。`403 REAUTH_REQUIRED`・500・通信の失敗は喪失ではない。403 と REAUTH_REQUIRED は応答の `code` で分ける。

S-11・S-29 は範囲を持たない。決裁の `403` でセッションに権限が残る場合（自分の申請など）は、個別の拒否として文を出し、理由・追加の候補を保つ（確認のダイアログは閉じず、中に文を出す）。決裁を送った画面を離れた後に `403` が届いた場合は、いま開いている画面の守りでセッションを確かめ直す（権限が無ければ画面全体の喪失）。

S-11・S-29 の決裁の応答は、送ったときと同じセッションの場合だけ扱う（`captureSession`・`isSameSession`。同じ利用者の入り直しも別のセッションとする）。

S-11・S-29 の決裁の応答の本文は画面で使わないため、`mutationFn` は本文を返さない（応答の検証は API の層で行う）。喪失の後に届く成功の応答が、却下の理由などを MutationCache に持ち込まないようにする。

書き込みの拒否の後の確かめの順は、セッション → （S-32）自部署 → （S-39）1件の取得。確かめの取得が失敗したら、今の表示と文のままにする。

## ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `frontend/src/features/management-access/ManagementAccessGuard.tsx` | 守りの本体。`useManagementAccess`・`reportForbiddenRead`（取得の `403` を守りへ伝える） |
| `frontend/src/features/management-access/ManagementAccessLostNotice.tsx` | ホームの知らせ（履歴の印を一度だけ読む） |
| `frontend/src/features/management-access/access-kinds.ts` | 画面の種類と文の定義元 |
| `frontend/src/features/management-access/discard-mutations.ts` | 書き込みの変数を MutationCache から除く（送信中は終わってから） |
| `frontend/src/features/management-access/link-abort.ts` | 守りの中止の合図に、ダイアログの中止をつなぐ |
| `frontend/src/features/management-access/lost-target.ts` | 決裁の拒否（`404`・`403`）を、いま開いている審査の画面へ伝える（`announceDenial`・`useDenialListener`）。操作ごとの合図を守りと画面の寿命につなぎ、対象を失ったら止める（`useOperationStop`） |
| `frontend/src/features/management-access/send-when-online.ts` | 書き込みの通信の復帰待ちを、合図で取り消せるようにする（`sendWhenOnline`） |
| `frontend/src/features/auth/session-snapshot.ts` | 待ちや通信の前後で、同じセッションのままかを確かめる |
| `features/departments/DepartmentsManager.tsx` の `DepartmentManagementGuard` | 部署の守り（共通の守りの包み） |
| `features/channel-folders/components/ChannelFolderAccessGuard.tsx` | S-32 の守り（捨てるのは管理の一覧と書き込みだけ） |
| `features/channels/components/ChannelAdminAccessGuard.tsx` | S-39 の守り（捨てるのは管理の一覧・確かめの取得と、この画面から送った書き込みだけ） |
| `features/channels/hooks/useAdminChannelCheck.ts` | S-39 の対象の確かめと、一覧から行が消えたときの見張り |
| `features/channels/hooks/useChannelManageTargets.ts` | S-39 の操作の対象・完了の文と、対象を失ったときの片付け |
| `features/channel-folders/hooks/useManageRange.ts` | S-32 の管理できる範囲の見張りと、範囲を失ったときの片付け |
| `features/channel-folders/hooks/checked-range.ts` | S-32 の専用の確かめの結果（所属だけ）を、必要な間だけキャッシュに持つ |
| `features/channel-requests/components/ChannelRequestAccessGuard.tsx` | S-11 の守り（捨てるのは審査一覧と、この画面から送った決裁だけ） |
| `features/case-requests/components/CaseRequestAccessGuard.tsx` | S-29 の守り（捨てるのは審査一覧と、この画面から送った決裁だけ。社員の検索の結果は残す） |
| `useDecideChannelRequest`・`useDecideCaseRequest` | 決裁の送信。中止の合図と通信の復帰待ち、`403` の確かめ、`404` の対象の喪失の片付け |

## 画面全体の喪失の片付けの順

1. 守りの中止の合図を同期的に中止する（再認証の待ちが、移動より先に届いた応答で送らないようにする）
2. 拒否の印を置き、その画面の取得を取り消し（通信も止まる。取得は `signal` を `apiClient` まで渡す）、書き込みを捨てる
3. 中身を外してから取得のキャッシュを消し、`/` へ置き換えで移る（戻るで管理の中身が出ない）
4. 同じ利用者のセッションを取り直して、資格を確かめ直す。確かめられるまで、入り直しても中身を出さない

拒否の印は、管理のデータではない独立のキーに `setQueryData` で置く。取得が失敗したときや、キーに値が無い最初の拒否でも、片付けより先に同期的に拒否を有効にするためで、管理のデータのクエリには書き戻さない（#431）。

## 書き込みを止める合図

書き込みは、再認証・通信の復帰・前の操作・次のページの取得を待つことがある。待つ間に喪失が確定したら、描画を待たずに合図で止め、送らない。

| 画面 | 合図 |
| --- | --- |
| S-24・S-08 | 操作ごとの合図を、守りの合図に `linkAbort` でつなぐ |
| S-32 | 操作を始めた時点の、守りの合図と範囲の合図（`useManageRange` の `scopeSignal`）。送信の関数の開始時にも確かめる |
| S-39 | 対象ごとの合図（`useChannelManageTargets` の `signalFor`。守りの合図につなぐ）。対象の喪失の確定で止め、次に開く操作には新しい合図を作る |
| S-11 | 操作ごとの合図（`useOperationStop`）を、守りの合図につなぐ。画面の終了でも、その申請を失ったときも止める（再認証の待ちと通信の復帰待ち） |
| S-29 | S-11 と同じ（再認証は無い） |

S-11・S-29 の合図が止めるのは、まだ送っていない操作だけ。送った決裁の `404` は、合図が止まった後（画面を離れた後）でも処理する。

506-a・506-b の書き込みの通信の復帰待ちは、TanStack Query の待ちではなく、`networkMode: "always"` の `mutationFn` の中の `sendWhenOnline` が持つ。TanStack Query の待ちは外から終わらせられず、MutationCache から除いても決着せず、変数（名前・説明・理由）を持ったまま残るため。合図が止まると取り消しとして決着し、`discardMutations` が除く。待つ間にセッションが替わった（ログアウトを含む）ときも送らない。S-05・S-38 から送る書き込みは、今までどおり TanStack Query の待ちのまま。

S-39 の対象の確かめ（`useAdminChannelCheck` の `inspect`）は、キャッシュに読めるかだけを持ち、名前・説明は入れない。対象を失ったら、待っている確かめも取り消す。

S-39 の対象を失ったら、その利用者の管理の一覧は、すべての絞り込みのキャッシュから対象の行を除く（先に取得中のものは取り消し、失敗中のものは丸ごと捨てる）。その対象への書き込みの変数は、印（`meta` の `channelId`）で選んで MutationCache から除く。

## 範囲の確かめの取得（S-32）

自部署の確かめは、通常のプロフィールの取得と分けて読み、画面の離脱・利用者の切り替え・画面全体の喪失で中止する。応答を使うのは、確かめの間に通常のプロフィールが新しく確定しておらず、全体管理者にもなっていないときだけ。共有のキャッシュ（`profileKeys.me`）へは、通常の取得を取り消してから `setQueryDataUnlessBlocked` で書く（失敗中のキャッシュは成功に変えない。#431）。書くのは、切り替えた後の範囲の選択を、確かめた所属とそろえるため。

通常のプロフィールの取得が失敗していて書けないときは、`useManageRange` が確かめた所属を利用者ごとのキャッシュ（`channelFolderKeys.checkedRange`）に持ち、後で通常の取得が成功するまで、オーナーの画面は（開き直した後も）その所属で描く。入れるのは所属と通常の取得の世代だけで、氏名・メールは入れない。通常の取得が新しく確定したとき、またはセッションから共通フォルダの管理の権限が無くなったときは、画面を離れた後でも中身を捨てる（`checked-range.ts` の `keepCheckedRange`）。画面全体の喪失では守りもこのキーを消す。ログアウトでも消える。どちらが後かは時刻ではなく、通常の取得の世代（`dataUpdateCount`）で比べる。失った範囲の画面・ダイアログは残さない。`scopeSignal` は、管理できないと分かった範囲には止まった合図を返す。全体管理者になったら、この絞り込みを解く。

## 全部署の一覧（全体管理者だけが読める）

S-32 と部署の管理の画面が使う全部署の一覧（オーナー・人数など）は、セッションが全体管理者でないと分かったら、描画を待たずに（キャッシュの更新の通知の中で）その利用者の分を取り消して捨てる。守りの画面を開いていなくても残さないため、ログイン後の枠（`AppShell`）で `useForgetAllDepartmentsOnRoleLoss` を使う。

## 捨てるものの境目

左のメニューが使う共通フォルダの通常の一覧、S-05・S-38 から送ったアーカイブ・復元の書き込みは残す。S-39 から送る書き込みだけに印（`meta`）を付けて見分ける。S-05 の「アーカイブ中」の表示が使う `archiveChannelMutationKey` は変えない。

S-11・S-29 で捨てるのは、審査一覧のキャッシュ（全状態）と、この画面から送った決裁の書き込み（却下の理由・追加の候補を持つ）。本人の申請の一覧（S-10・S-18）と社員の検索の結果は残す。審査一覧と決裁の書き込みは `gcTime: 0` で、画面を離れた後に残さない。

## テストの場所

- 単体：`frontend/src/features/management-access/*.test.ts(x)`、部署の既存のテスト（期待を変えずに通す）
- 画面：`frontend/src/channel-folders.access-loss.test.tsx`・`frontend/src/channel-manage.access-loss.test.tsx`・`frontend/src/channel-manage.target-signal.test.tsx`
- 範囲の確かめ：`features/channel-folders/hooks/useManageRange.test.tsx`
- 境目：`frontend/src/management-access.boundaries.test.tsx`、`features/channels/hooks/useAdminChannelCheck.test.tsx`、`features/channels/components/ChannelManageDialogs.test.tsx`、`features/channel-folders/ChannelFolderManager.behavior.test.tsx`、`frontend/src/departments.access-loss.test.tsx`
- S-11・S-29：`frontend/src/pages/ChannelApprovalsPage.access-loss.test.tsx`・`CaseApprovalsPage.access-loss.test.tsx`（共通の準備は `frontend/src/test/approval-access-loss.ts`）
- E2E：`e2e/management-access-loss.spec.ts`

## 既知の限界

- 喪失の検出は、セッションの取り直しと、画面の取得・書き込みの拒否だけ。何も操作しないと、次の取り直しまで中身が出たままになる（次の要求はサーバーが断る）
- 通信の復帰を待ったまま画面を離れると、S-32 の書き込みと S-39 の編集は中止しない（S-24・S-08 は離脱で止める）。復帰の後に送られ、資格を失っていればサーバーが断る。506-a の守りが扱うのは、画面を開いている間（#544）
- 所属の変更が描画に反映されるまでの間の S-32 の書き込みと、S-39 の行内の編集（対象の確かめに入らない）は、待っていた 1 回が送られうる。サーバーが断る（#544）