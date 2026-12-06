# ミューテーションテストの手順書

テストが、業務ロジックの誤りを見つけられるかを確かめる（対象：`stryker.config.json` の `mutate` に挙げた重要処理。`backend/src/services/**/*.ts` に加え、認証・認可・個人情報・重要な業務ルールに関わる `backend/src/lib/`・`backend/src/db/`・`backend/src/routes/`・`shared/`・`frontend/src/features/` の一部のファイル）。

## Issue #258で承認された変更（実装済み、実測・受け入れ確認中）

変更した重要処理とその直接・間接の影響先を選び、対象と除外の理由をIssueに記録する。変更範囲を確実に絞れない場合は全体を実行する。`stryker.config.json` の `mutate` への対象追加だけでは全体実行を必須にせず、追加対象と影響先を含める。対象削除や基準の変更は「対象追加だけ」と扱わない。

合格基準はファイル別80%で、同値変異体の既承認例外は[ADR-0023](../adr/0023-mutation-equivalent-mutants-exception.md)に従う。現行の `thresholds.break: 80` は実行範囲全体の集計値なので、ファイル別の判定を代替しない。runnerはファイル別スコアを算出し、80%未満を`review_required`として扱う。同値変異体の例外を自動適用・合格扱いにはしない。

2026-11-16時点で、`scripts/mutation-scope.mjs`・`scripts/mutation-run.mjs`と対象Node単体テストは実装済み。対象テストの成功結果は実行時にIssueへ記録する。件数はテスト追加で変わるため、文書には固定値を記載しない。`mutation-scope.mjs --base <revision> --head WORKTREE`は差分と依存解析から対象・理由をJSON出力する。runnerは既定でdry-runし、実際にStrykerを起動するには`--execute`が必要。`--diagnostic-target`は診断専用で、合格判定には使えない。

`--base`には作業ブランチを作った時点の分岐点コミットを指定する。最新の`main`をそのまま渡すと、分岐後に`main`へ入った無関係な差分まで選定に混ざり、対象が過大になる場合がある。これは安全側の選定だが、変更との影響関係を正しく示さない。実Issueでの具体的な実行手順は初回測定で確認する。

長時間の比較実測はIssue #258中には行わず、初めてこの手順を使う実Issueで測定する方針である。実際のStryker実行による対象範囲・対象追加の確認と所要時間の測定はまだない。元#258のこの実測条件は後続#259のAC-1へ移管済みである。現行#258 AC-2は対象追加だけと他の変更を区別する小さな事例・既存手順の確認であり、実Strykerの実行を確認済みとは扱わない。

`--mode incremental-reuse`は現状、cache識別・採用条件が未完成のため、incrementalを実行せず全体のclean実行へ戻る。`--compare-clean`と`--compare-incremental`は既存レポートの変異体単位比較を行うが、cacheを採用しない。初回incremental・再利用・cache無効化の実測比較は未実施であり、後続#259のAC-2・3で検証する。現行#258 AC-4は再利用条件・無効化条件・通常実行への復帰の文書化で、実比較の達成を意味しない。incrementalは通常運用で未採用のままとし、未実施を成功扱いしない（[Issue #258](https://github.com/yamamotonaoki3/internal-system/issues/258)、[Issue #259](https://github.com/yamamotonaoki3/internal-system/issues/259)）。

PR時の通常テスト・型・Lint・セキュリティ検査等の全体確認と、リリース前（#160）および#189最終確認前の重要処理全体のミューテーション・E2E全件を維持する。週次実行の追加と `.tsx` の除外は今回保留。初回実Issueでの測定結果が出るまでは、補助ツールの実運用や効率改善を確認済みと扱わない（[ADR0020](../adr/0020-test-scope-mutation-e2e.md)）。

## Issue #462 の部署管理の診断

ADR-0028 に従い、マージ前の診断では部署の Repository・Service・ルートを対象にした。手元の一時 Vitest 設定で部署の Repository・ルート・Service、案件の自動参加、OpenAPI の5ファイルに試験を限定した。読み込み時に評価される変異も含む。2026-12-06 の結果は643変異、検出563、生き残り58、未カバー20、実行エラー2。3ファイルとも80%以上だった。

| 対象 | 検出 | 生き残り | 未カバー | 実行エラー | スコア |
| --- | ---: | ---: | ---: | ---: | ---: |
| `backend/src/db/department.repository.ts` | 384 | 48 | 17 | 0 | 85.52% |
| `backend/src/services/department.service.ts` | 118 | 4 | 0 | 0 | 96.72% |
| `backend/src/routes/departments.ts` | 61 | 6 | 3 | 2 | 87.14% |

変更箇所では、空の検索語に部分一致の条件を足す変異、HTTPの検証応答には現れない内部の文言を置き換える変異、ルートで拒否される片方だけの照合値をServiceが受け取る場合の変異が生き残った。実行エラーの2件はルートを組み立てる関数の本体が空になる変異で、スコアの計算から除かれる。

runnerの選定は分岐点の `51ed9d7` を `--base`、`WORKTREE` を `--head` に指定し、実行なしで確認した。E2Eの差分が選定の対象外のため、「共通基盤または設定の変更」で全体実行に切り替わる。runner の全体実行はリリース前の#160で行う。

## 1. 必要なもの

| もの | 版 | 入れ方 |
| --- | --- | --- |
| Node.js | `.node-version` の版 | PC に直接入れる |
| Stryker | `docs/tech-stack.md` の版 | `npm install` |

## 2. 構築の手順

1. `npm install`
1. 単体テストの手順書の構築を済ませる（`npm test` が通る状態にする）

## 3. 確認の方法

- `npm test` が通る

## 4. テストの実行方法

`npm run mutation`（時間がかかるため、`npm run check` には含めない。影響の大きい処理を変えたときに実行する）

- 開発中は、変更した重要処理と、その参照元の重要処理に絞って80%以上を確かめる。全体（`stryker.config.json` の対象すべて）は、リリース前の検証（#160）と#189の最終確認の前、および範囲を広げる条件に当たる変更で実行する（[ADR0020](../adr/0020-test-scope-mutation-e2e.md)）
- 所要時間の目安（2026-11-10の実測）：全体（約3,900変異体）で約34分、絞った実行（約220〜1,000変異体）で4〜10分
- 対象の追加（Issue #239）：`frontend/src/features/drafts/`・`features/leave-guard/`、`features/auth/hooks/useLogout.ts`・`useSignedInUserId.ts`、`features/auth/components/LogoutButton.tsx`・`LogoutFailureNotice.tsx`・`DraftCleanupNotice.tsx`・`logout-failure-focus.ts`を足した。理由：書きかけの本文（個人情報や業務の内容を含みうる）の保存・期限切れ・ユーザーごとの分離・ログアウトでの消去は、取りこぼすと情報漏えいにつながるため、検出力（80%以上）を確かめる。ADR-0020 (c)（ルーティングの枠・認証・テスト基盤の変更）に当たるため、全体のミューテーションとE2Eの全件を実行する。**等価な変異体の受け入れ**：`LeaveConfirmDialog.tsx`は変異体8件のうち3件が等価（effect の中の`?.`を外す2件、依存配列を定数の配列にする1件）で、テストで届く上限が62.5%。80%に届かないが、等価として受け入れた（統括の判断）
- 対象の追加（Issue #134）：`backend/src/db/message-modify.sql.ts`、`frontend/src/features/messages/markdown/*.ts`・`*.tsx`を足した。理由：前者は編集・削除してよい条件（本人・未削除・参加中・部署が有効・DMの当事者）を持つ認可の中心、後者は許可リスト・URLのスキーム・許可しない記法を原文に戻す処理で、XSS対策の中心になるため。依存の追加と`stryker.config.json`の変更はADR-0020(c)に当たるため、重要処理の全体のミューテーションとE2Eの全件を実行する
- 対象の追加（Issue #137）：`backend/src/db/reply-insert.sql.ts`・`thread-list.sql.ts`・`thread-unread-counts.sql.ts`・`thread-read-advance.sql.ts`・`thread.repository.ts`、`backend/src/routes/threads.ts`・`thread-read-positions.ts`、`frontend/src/features/threads/**/*.ts`・`*.tsx`を足した。理由：`reply-insert.sql.ts`は返信してよい条件（参加・部署が有効・親が未削除でC-59・同じ部屋の通常の投稿）を持つ認可の中心、`thread-list.sql.ts`は他の部屋の本文を返すスレッド一覧の「見える範囲」（参加中の部屋・DMの権限・自分が関わるスレッド）の絞り込みで、取りこぼすと情報漏えいに直結するため。`thread-unread-counts.sql.ts`・`thread-read-advance.sql.ts`・`thread.repository.ts`は未読の数え方と既読の後戻りの防止、ルート2つは入力の形の確認（余分な項目は422）、`features/threads/`は一覧の先頭からの取り直しと上限・開閉の構造を持つ。共通の定義（`shared/message-rules.ts`）・共通レイアウト（`navigation.ts`）・ルーティングの枠（`App.tsx`）・`stryker.config.json`の変更はADR-0020(c)に当たるため、重要処理の全体のミューテーションとE2Eの全件を実行する
- 対象の追加（Issue #135）：`backend/src/db/channel-invite.sql.ts`と`backend/src/services/channel.service.ts`を`stryker.config.json`の`mutate`に足した（`channel-rules.ts`・`channel.repository.ts`・`shared/notification-kinds.ts`は既存の対象）。理由：前者は招待してよい条件（招待者の参加の行・有効・部署が有効・相手が有効で未参加）を3文に共通で持つ認可の最後の防衛。後者は判定の順と、0行の後の読み直し（招待者が無効なら401、存在の非開示）を持つ。`routes/channels.ts`・画面の部品・`audit-actions.ts`は、判定を持たないため対象外。共有定義（`shared/`）の変更・`e2e/`の追加・`stryker.config.json`の変更はADR-0020(c)に当たるため、E2Eは全件を実行した。ミューテーションは、2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、マージを止めない。認可に関わる`channel-rules.ts`・`channel.service.ts`・`channel-invite.sql.ts`・`channel.repository.ts`だけ、変えた行に絞ってマージの前に診断する。全体の実行はリリース前の検証（#160）で行う。選定の結果と実行の結果はIssue #135に記録する
- 対象の追加（Issue #138）：`shared/reaction-rules.ts`、`backend/src/db/message-reactions.sql.ts`、`frontend/src/features/messages/reaction-label.ts`を足す。理由：`reaction-rules.ts`は受け付ける値の許可リストと上限（20種類・50人）で、サーバーの検査の中心。`message-reactions.sql.ts`は付け外ししてよい部屋の条件（`reactable`。参加・未アーカイブ・部署が有効・DMの当事者と相手が有効・未削除）と、上限・重複・集計（付けた人・退職者）をSQLで持つ認可の中心で、取りこぼすと参加していない部屋への書き込みや他人の行の削除につながる。`reaction-label.ts`は付けた人・退職者・「ほか n 人」の表示。新しい`hooks/replace-message-reactions.ts`・`useToggleReaction.ts`・`components/Reaction*.tsx`・`EmojiGrid.tsx`・`StampList.tsx`・`ReactorsDialog.tsx`は、既存の`frontend/src/features/messages/hooks/*.ts`・`components/*.tsx`の対象に含まれる。共有定義（`shared/`）の追加・`backend/db/`と`e2e/`の変更・`stryker.config.json`の変更はADR-0020(c)に当たるため、重要処理の全体のミューテーションとE2Eの全件を実行する。選定の結果と実行の結果はIssue #138に記録する
- 対象の確認（Issue #128の128-a）：`stryker.config.json`の`mutate`は変えていない。`backend/src/services/**/*.ts`（`account.service.ts`の判定・読み直し）、`backend/src/db/account.repository.ts`（先頭の前提の確認とbatch）、`backend/src/routes/accounts.ts`は、既存の対象に含まれる。認可に関わるため、2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、ミューテーションはマージを止めない。認可に関わるこれらのファイルだけ、変えた行に絞ってマージの前に診断する。全体の実行はリリース前の検証（#160）で行う（全体のミューテーションを実行するとは扱わない）。選定の結果と実行の結果はIssue #128に記録する
- 対象の確認（Issue #128の128-b）：`stryker.config.json`の`mutate`は変えていない。128-aと同じ`account.service.ts`（`decideTransfer`・`transfer`）・`account.repository.ts`（`findTransferState`・`transfer`の先頭の前提の確認とbatch）・`routes/accounts.ts`が、既存の対象に含まれる。2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、ミューテーションはマージを止めない。認可に関わるこれらのファイルだけ、変えた行に絞ってマージの前に診断する。全体の実行はリリース前の検証（#160）で行う。選定の結果と実行の結果はIssue #128に記録する
- 対象の追加（Issue #128の128-c）：`backend/src/db/retirement-request.repository.ts`・`backend/src/routes/retirement-requests.ts`・`frontend/src/features/retirement-requests/**/*.ts`・`**/*.tsx`を`stryker.config.json`の`mutate`に足した（`backend/src/services/**/*.ts`の`retirement-request.service.ts`・`authorizer.ts`、`account.repository.ts`の追加の文、`shared/notification-kinds.ts`は既存の対象に含まれる）。理由：`retirement-request.repository.ts`は先頭の前提の確認（操作者の権限・対象の状態・宛先の顔ぶれ）と部分一意索引の違反の変換を持つ書き込みの中心で、`retirement-request.service.ts`は判定の順と存在の非開示（403・404の分け方）を持つ。`routes/retirement-requests.ts`は入力の形の確認と応答。画面の部品は、申請の出し分け・再認証を挟む送信・理由の長さの確認を持つ。2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、ミューテーションはマージを止めない。認可に関わる`retirement-request.service.ts`・`retirement-request.repository.ts`・`routes/retirement-requests.ts`・`authorizer.ts`・`account.repository.ts`の追加の文だけ、変えた行に絞ってマージの前に診断する。全体の実行はリリース前の検証（#160）で行う。選定の結果と実行の結果はIssue #128に記録する
- 絞った診断の結果（Issue #128の128-c。2026-11-17）：対象は8ファイル（新規3ファイルは全体、既存5ファイルは変えた行）、約36分。スコアは、`retirement-request.repository.ts` 75.8%・`routes/retirement-requests.ts` 76.1%・`authorizer.ts`（変えた行）66.7%・`retirement-request.service.ts` 85.7%・`profile.repository.ts` 80.0%・`profile.service.ts` 95.0%・`account.repository.ts` 100%・`routes/auth.ts` 100%。80%未満の3ファイルに、生き残りを検出するテストを足した（足した後の再診断は行っていない。全体は#160）。到達しない防御（ルートの`principal === null`）と、`user_role_assignments`のCHECKで作れない行の分岐は、等価・到達しないものとして、テストを足さなかった
- 対象の追加（Issue #140）：`backend/src/db/attachment-visibility.sql.ts`・`attachment.repository.ts`、`backend/src/routes/attachments.ts`、`backend/src/lib/attachment-inspection.ts`・`ooxml-check.ts`・`content-types-xml.ts`・`content-disposition.ts`・`exif-strip.ts`を`stryker.config.json`の`mutate`に足した（`backend/src/services/**/*.ts`の`attachment.service.ts`・`message.service.ts`、`db/message.repository.ts`・`reply-insert.sql.ts`は既存の対象）。理由：`attachment-visibility.sql.ts`は添付を見てよい部屋と投稿の条件（一覧と同じ規則）で、取りこぼすと見えない部屋の添付を返す情報漏えいにつながる。`attachment.repository.ts`は結び付けの条件（本人・部屋・文脈・未使用）、`routes/attachments.ts`は配信のヘッダーとRangeの応答、`attachment-inspection.ts`・`ooxml-check.ts`・`content-types-xml.ts`は形式の中身の判定とzipの上限・`[Content_Types].xml`の形の判定、`content-disposition.ts`はヘッダーの注入の防止、`exif-strip.ts`は位置情報（個人情報）を含みうるメタデータの除去。`byte-range.ts`・`shared/attachment-rules.ts`・画面の部品は、今回は対象に足していない（リリース前の検証（#160）で扱う）。ミューテーションは、2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、マージを止めない。認可・個人情報に関わるファイル（上の`attachment-visibility.sql.ts`・`attachment.repository.ts`・`routes/attachments.ts`・`attachment.service.ts`・`message.service.ts`・`message.repository.ts`・`reply-insert.sql.ts`・`exif-strip.ts`と、安全性の`attachment-inspection.ts`・`ooxml-check.ts`・`content-types-xml.ts`・`content-disposition.ts`）だけ、変えた行に絞ってマージの前に診断する。全体の実行はリリース前の検証（#160）で行う。選定の結果と実行の結果はIssue #140に記録する
- 対象の追加（Issue #146の146-A）：`shared/case-rules.ts`、`backend/src/lib/case-request-rules.ts`、`backend/src/db/case-request.repository.ts`、`backend/src/routes/case-requests.ts`、`frontend/src/features/case-requests/`の`api/case-request-api.ts`・`schemas/case-request-form.ts`・`hooks/*.ts`・`components/*.tsx`を`stryker.config.json`の`mutate`に足した（`backend/src/services/**/*.ts`の`case-request.service.ts`は既存の対象に含まれる）。理由：`case-request.repository.ts`は本人だけの範囲・書き込みの前提の確認（申請者の資格・宛先・取引先・部署・候補・再申請の元）、`case-request.service.ts`は所属の判定と判定の順、`case-request-rules.ts`は通知の宛先で、取りこぼすと他人の申請を扱う・宛先を誤る原因になる。`case-rules.ts`（整形・長さ・納期）・route・画面の部品は、今回は対象に足すだけで診断しない。2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、ミューテーションはマージを止めない。認可・個人情報に関わるファイル（`case-request.repository.ts`・`case-request.service.ts`・`case-request-rules.ts`）だけ、変えた行に絞ってマージの前に診断する。そのほかと全体の実行はリリース前の検証（#160）で行う。選定の結果と実行の結果はIssue #146に記録する
- 対象の確認（Issue #146の146-B）：`stryker.config.json`の`mutate`は変えていない。146-Aで足した`case-request-rules.ts`・`case-request.repository.ts`・`routes/case-requests.ts`・フロントの`api`・`hooks`・`components`（146-Bで足した`CaseRequestReviewList.tsx`・`RejectReasonDialog.tsx`、`useReviewCaseRequests`・`useDecideCaseRequest`を含む）と、既存の`backend/src/services/**/*.ts`（`case-request.service.ts`）、`backend/src/db/channel.repository.ts`が、そのまま146-Bの変更を含む。認可・個人情報に関わるもの（変えた行に絞ってマージの前に診断する）：`case-request-rules.ts`（審査者の判定`isCaseRequestReviewable`・`canDecideCaseRequest`）、`case-request.repository.ts`（審査の範囲`reviewScopeSql`・決裁者の資格の確認`reviewerGuard`・承認のbatchの順と前提の確認）、`case-request.service.ts`（審査者の門・404と403の判定の順）、`channel.repository.ts`（案件専用チャンネルを一覧から除く条件）。`services/authorizer.ts`は146-Bで変えていないため対象にしない。そのほかと全体の実行はリリース前の検証（#160）で行う。結果はIssue #146に記録する
- 絞った診断の結果（Issue #146の146-B。2026-11-17）：対象は`case-request-rules.ts`（全体）と、`case-request.repository.ts`・`case-request.service.ts`・`routes/case-requests.ts`・`routes/auth.ts`・`channel.repository.ts`の変えた行。約23分。全体は85.11%（killed 280・生き残り 32・未カバー 17）。ファイルごとは`routes/auth.ts`100%・`channel.repository.ts`100%・`case-request-rules.ts`92.86%・`case-request.repository.ts`91.76%・`routes/case-requests.ts`91.30%・`case-request.service.ts`67.39%。採番に関わる生き残りはなし。`case-request.service.ts`の、審査者の資格がbatchの時点で失われた場合の分岐（未カバー12）・足す候補の有効性の確認・存在の非開示などに、テストを足した（3ファイル・54件。足した後の再診断は行っていない。全体は#160）。到達しないとして足さなかったもの：集計の行が返らない場合、batchの後に案件を読めない場合。等価に近いもの：`countActiveUsers`の空の配列の早期return
- 対象（Issue #156。監査ログの閲覧）：`backend/src/services/audit-log.service.ts`（認可・0行の読み直しの順・`toAuditLogItem`）は`backend/src/services/**/*.ts`、`backend/src/db/audit-log.repository.ts`（閲覧の資格の条件`viewerStillAllowed`・選ぶ列）は既存の対象に含まれており、`stryker.config.json`は変えていない。`backend/src/routes/audit-logs.ts`（認可のミドルウェアが入力の検証より先であること）は、`mutate`に足していない。理由：全体管理者以外に閲覧の記録を回避した閲覧をさせない・本名やメールを返さない、という認可・個人情報の要件に直結する。2026-11-16の決定（`docs/project-rules.md`の#267の節）に従い、ミューテーションはマージを止めず、認可・個人情報に関わるファイルだけ、変えた行に絞ってマージの前に診断する。そのほかと全体の実行はリリース前の検証（#160）で行う。**絞った診断の結果（2026-11-17）**：対象は`audit-log.service.ts`・`routes/audit-logs.ts`（全体）と、`audit-log.repository.ts`・`routes/auth.ts`などの変えた行。変異体311・約21分。全体83.55%（killed 259・生き残り47・未カバー4・エラー1）。`routes/auth.ts` 100%、`audit-log.repository.ts` 92.45%、`audit-log.service.ts` 84.55%、`routes/audit-logs.ts` 71.43%。認可の範囲の指定・利用者の行がない場合・`detail`の整理・日付の検証（暦にない日付、前後の余分な文字）・対象の種類とIDの組に、テストを足した（足した後の再診断は行っていない。全体は#160）。到達しない・観測できないとして足さなかったもの：ルートの`principal === null`の防御（認証を一括で適用しているため）、応答に出ない検証の文言（`validate()`が固定の文に置き換える）、月だけ・日だけが食い違う日付の分岐（そういう入力が作れない）。`stryker.config.json`の`mutate`に`routes/audit-logs.ts`は足していない（絞った実行は`--mutate`で指定する。全体の対象の見直しは#160）
- 対象（Issue #143の143-a。チャンネルの名前・説明の変更、アーカイブ・復元）：認可に関わる`backend/src/lib/channel-rules.ts`（`channelManageActions`・`channelScopeOf`）、`backend/src/services/channel-manage.service.ts`（判定の順・0行の後の読み直し・宛先のやり直し。`backend/src/services/**/*.ts`に含まれる）、`backend/src/db/channel.repository.ts`、`backend/src/db/notification.repository.ts`（`onlyWhen`・`archiveStatesFor`）、`shared/notification-kinds.ts`は既存の対象で、`stryker.config.json`は変えていない。**`backend/src/db/channel-manage.sql.ts`（管理できる人の条件`channelManagerSql`・前提の確認・書き込みの文）は、現在の`mutate`に入っていない**。認可の最後の防衛なので、マージの前の絞った診断では`--mutate`に足して実行し、`mutate`に常設するかは別に決める。マージを止めない方針（2026-11-16の決定。`docs/project-rules.md`の#267の節）に従い、変えた行に絞ってマージの前に診断する。**絞った診断の結果**（コードレビューの修正の前のコミットに対して実施）：対象は`channel-manage.sql.ts`・`channel-manage.service.ts`（全体）と、6ファイルの変えた行。変異392個・検出332個、全体84.95%。`channel-rules.ts`100%、`routes/channels.ts`95.56%、`channel-manage.sql.ts`88.37%、`notification.repository.ts`88.24%、`channel-manage.service.ts`86.62%、`notification.service.ts`77.78%、`channel.repository.ts`（変えた行）76.67%、`channel.service.ts`（変えた行）62.86%。生き残りのうち、詳細の`manage`を誰に返すか（種類×立場の全組）・案件専用チャンネルを変更できない前提・未指定の項目を更新しないこと・宛先が0人の復元・DBエラーをそのまま伝えること・通知の状態が読めないときに成功にしないこと、にテストを足した（4ファイル。足した後の再診断は行っていない。全体はIssue #160）。観測できない・対象がないとして足さなかったもの：DMとアーカイブ中のチャンネルの`manage`（詳細が404）、すべて偽の人に権限を問い合わせない早期のreturn。`stryker.config.json`の常設の対象に`channel-manage.sql.ts`を足すかはIssue #160で決める。E2Eは全件（`shared/`を変えるため。ADR-0020）
- 対象（Issue #147の147-A。案件の一覧・概要・詳細）：認可・個人情報に関わるもので、マージの前に、変えた行に絞って診断する（2026-11-16の決定に従い、マージは止めない）。対象は、`backend/src/db/case.repository.ts`（見える範囲の SQL：`joined`の範囲・参加者数と`canManage`を返す相手・詳細の項目と資格を同じ時点で読むこと）、`backend/src/services/case.service.ts`（有効な参加者の判定・判定の順・存在の非開示）、`backend/src/routes/cases.ts`（入力の形）、`backend/src/db/channel-member.sql.ts`（`activeChannelMember`）、`frontend/src/features/cases/hooks/useCases.ts`（利用者ごとのキーと`enabled`）。理由：取りこぼすと、非参加者に説明・参加者を見せる、無効な社員を参加者として扱う、一般の非参加者に参加者数を見せる、別の利用者の案件のキャッシュを見せる、といった情報漏えいにつながる。`stryker.config.json`の`mutate`は 147-A では変えていない。`case.service.ts`は既存の`backend/src/services/**/*.ts`に含まれる。残りのファイルが`mutate`に入っているかは、診断の前に確かめる。結果は次の行
- 絞った診断の結果（Issue #147の147-A。2026-11-18）：対象は`case.repository.ts`・`channel-member.sql.ts`・`case.service.ts`・`routes/cases.ts`（全体）。約14分。全体は84.57%（生き残り21・未カバー4・タイムアウト1）。ファイルごとは`channel-member.sql.ts`100%・`case.repository.ts`94.94%・`routes/cases.ts`81.48%・`case.service.ts`70.37%。**見える範囲を決める SQL の生き残りは0件**。Service の、権限の確認の中身（どの権限を、会社の範囲で確かめているか）・非参加者のときに詳細の読み取りを呼ばないこと・業務の拒否の記録の理由に、テストを足した（`backend/src/services/case.service.test.ts` 10件。足した後の再診断は行っていない。全体は#160）。到達しない・等価として足さなかったもの：ルートの`principal === null`の防御（認証を一括で適用）、DB から読んだ案件の ID の形の防御、0行の早期の return、カーソルの向きの文字列、`.get("/")`
- 対象（Issue #143の143-b。チャンネル管理の一覧・アーカイブの一覧・入口の権限）：認可・見える範囲に関わる、`backend&src&db&channel-admin.repository.ts`（範囲・状態・名前の検索・カーソルの条件）、`backend&src&services&channel-admin.service.ts`（判定の順・0件の読み直し・`manage`の組み立て）・`backend&src&services&authorizer.ts`（`canInAnyScope`・`canManageAnyChannel`。どちらも`backend&src&services&**&*.ts`に含まれる）、`backend&src&routes&admin-channels.ts`・`admin-deleted-items.ts`（認可のミドルウェアが入力の検証より先であること）、`backend&src&routes&auth.ts`（セッションの`permissions`の変えた行）。`stryker.config.json`の`mutate`に入っていないもの（リポジトリ・2つのルート・`auth.ts`）は、マージの前の絞った診断で`--mutate`に足して、変えた行に絞って実行する（マージを止めない方針〔2026-11-16の決定。`docs&project-rules.md`の#267の節〕に従う）。画面の部品・ページは表示だけなので対象にしない。**絞った診断の結果**（コードレビューの修正の前のコミットに対して実施。バックエンドは、その後変わっていない）：対象は`channel-admin.repository.ts`・`channel-admin.service.ts`・`admin-channels.ts`・`admin-deleted-items.ts`（全体）と、`authorizer.ts`・`routes&auth.ts`の変えた行。全体は84.15%（検出223・生き残り34・未カバー8・エラー2）。ファイルごとは`routes&auth.ts`100%・`channel-admin.repository.ts`92.77%・`admin-channels.ts`82.22%・`admin-deleted-items.ts`78.57%・`channel-admin.service.ts`78.41%・`authorizer.ts`（変えた行）77.78%。`canInAnyScope`の範囲の条件・0件のときだけ資格を読み直すこと・応答の整形（部署・アーカイブした人が欠けている場合）に、テストを足した（2ファイル。足した後の再診断は行っていない。全体はIssue #160）。到達しない・等価として足さなかったもの：ルートの`principal === null`の防御、DBから読んだ行から次のカーソルを作るときの守り、検索語の変換前と整形後が同じときに条件を1つにまとめる最適化、値がundefinedのキーを渡すだけの変異、会社の範囲の割り当ての`departmentId`（制約でnullに決まる）。全体はIssue #160
- 対象（Issue #147の147-C-1。チャンネルの読み書きの資格を「有効な参加者」に変える）：認可・非公開の内容の閲覧・書き込みに関わるもので、マージの前に、変えた行に絞って診断する。対象は`backend/src/db/channel-member.sql.ts`（`activeChannelMember`・`activeMembershipJoin`）・`backend/src/db/room-visibility.sql.ts`（`roomViewableBy`）と、変えた SQL の行（`message.repository.ts`の中身の読み取り5つ、`channel.repository.ts`の`countMembers`・`listMembers`を含む）：書き込みは`message.repository.ts`（`insertIfOrdered`の`postable`）・`reply-insert.sql.ts`・`message-modify.sql.ts`・`message-reactions.sql.ts`・`read-position-advance.sql.ts`・`thread-read-advance.sql.ts`、読み取りは`channel.repository.ts`（`list`・`findForViewer`・`findForManage`の結合）・`thread-list.sql.ts`・`attachment-visibility.sql.ts`・`unread-targets.sql.ts`・`notification.repository.ts`（`viewableRoom`）。理由：取りこぼすと、参加の行が残った無効な利用者が、書き込みや非公開の内容の取得に進める。診断の前に、これらのファイルが`stryker.config.json`の`mutate`に入っているかを確かめる。結果は次の行（統括が足す）
- 絞った診断の結果（Issue #147の147-C-1。2026-11-18）：対象は`channel-member.sql.ts`・`room-visibility.sql.ts`（全体）と、変えた SQL・Service のファイルの変えた行。約7分。全体は90.91%（33個のうち、検出30・生き残り3）。資格の条件を入れた SQL のファイル（`channel-member.sql.ts`・`room-visibility.sql.ts`・`message.repository.ts`・`channel.repository.ts`・`message-modify.sql.ts`・`message-reactions.sql.ts`・`read-position-advance.sql.ts`・`reply-insert.sql.ts`・`thread-list.sql.ts`・`thread-read-advance.sql.ts`）と`message.service.ts`は100%。`profile.repository.ts`は75%、`channel.service.ts`は50%。`attachment-visibility.sql.ts`・`unread-targets.sql.ts`・`notification.repository.ts`の変えた行からは、変異が作られなかった（SQL のテンプレートの中の文字列のため。DB の層のテストで確かめている）。生き残りのうち、チャンネルの詳細の「参加者数が0なら、見つからない扱いにする」分岐（2件）に、テストを足した（`backend/src/services/channel.service.member-count-race.test.ts`）。`listDirectory`の`onlyWhen`を省略したときの分岐（1件）は等価（`and`が`undefined`を無視する）。足した後の再診断は行っていない。全体は#160
- 対象（Issue #147の147-C-2。無効化・オーナー交代と案件の参加）：`backend/src/db/account.repository.ts`・`backend/src/db/department.repository.ts`の変えた行、`backend/src/services/account.service.ts`の`decideDeactivation`。マージの前に、変えた行に絞って診断する方針は 147-B と同じ。結果は、実施した時に追記する
- 対象（Issue #147の147-B。案件の参加者の追加・削除・退出と、納期の変更）：認可・書き込みの前提・外せない人の判定に関わるもので、マージの前に、変えた行に絞って診断する（マージは止めない方針に従う）。対象は、`backend/src/lib/case-participant-rules.ts`（自動参加の人と外せるかの判定）、`backend/src/db/case.repository.ts`の書き込みの条件（前提・不変条件・`findWriteFacts`・`canEditDueDate`）、`backend/src/services/case.service.ts`（判定の順・読み直し）、`backend/src/routes/cases.ts`の変えた行。理由：取りこぼすと、外せない人を外せる、無効な操作者・資格を失った操作者が書き込める、終了中の案件を変えられる、といった認可・整合性の不具合につながる。`stryker.config.json`の`mutate`は 147-B では変えていない。`case.service.ts`は既存の`backend/src/services/**/*.ts`に含まれ、`case-participant-rules.ts`・`case.repository.ts`・`routes/cases.ts`は含まれていないため、診断の前に`--mutate`に足して、変えた行に絞って実行する。結果は次の行（統括が足す）
- 対象（Issue #148の148-A。案件のやり取り）：認可・書き込みの資格・存在の非開示に関わるもので、マージの前に、変えた行に絞って診断する。対象は、`backend/src/services/message.service.ts`（案件の権限・終了中の 409・判定の順）、`backend/src/db/case-room.sql.ts`（新規。`caseRoomOpen`・`caseRoomListable`）、`message.repository.ts`（`postable`）・`reply-insert.sql.ts`・`message-modify.sql.ts`・`message-reactions.sql.ts`（書き込みの資格の SQL。DB のテストで殺す）、`attachment.repository.ts`（`insertPending`の条件つきの登録・`isCase`）と`attachment.service.ts`（0 行の後始末と読み直し・配信の権限）、`channel.service.ts`（`caseId`を参加者にだけ返す・`perm.case.view`）、`channel.repository.ts`（`findForViewer`）、`thread-list.sql.ts`・`unread-targets.sql.ts`・`unread.service.ts`・`thread.service.ts`の`includeCase`、`shared/message-rules.ts`の`caseClosed`の変えた行。`stryker.config.json`の`mutate`は 148-A では変えていない。`case-room.sql.ts`は新規で`mutate`に含まれていないため、診断の前に`--mutate`に足して実行する。`shared/`を変えたため、ADR-0020 により範囲を絞れない場合がある（全体の実行が要るかは品質チェックで判断する）。画面（`CaseConversation.tsx`ほか）は #160。結果は次の行（統括が足す）
- 対象（Issue #149の149-A。案件の TODO の一覧・進捗・追加・完了・完了の取り消し）：認可・存在の非開示・書き込みの前提・ID の確定の順に関わるもので、マージの前に、変えた行に絞って診断する（マージは止めない方針に従う）。対象は、`backend/src/services/case-todo.service.ts`（判定の順・読み直し・ID の作り直しと上限）、`backend/src/db/case-todo.repository.ts`（資格・前提・`changes()`の件数の確認の SQL。DB のテストで殺す）、`backend/src/routes/case-todos.ts`、`backend/src/db/case.repository.ts`の`progress`の変えた行、`shared/case-todo-rules.ts`。`stryker.config.json`の`mutate`に入っていないものは、診断の前に`--mutate`に足して実行する。`shared/`を変えたため、ADR-0020 により範囲を絞れない場合がある。画面（`CaseTodoSection.tsx`ほか）は #160。結果は、実施した時に追記する
- 対象（Issue #150の150-A。案件の終了・再開）：認可・書き込みの前提・競合の検知・通知の宛先に関わるもので、マージの前に、変えた行に絞って診断する。対象は、`backend/src/db/case.repository.ts`（`closeCase`・`reopenCase`の前提の条件・通知の宛先・`listCaseNotifyRecipients`・`findWriteFacts`の`version`）、`backend/src/services/case.service.ts`（`decideClose`・`decideReopen`・判定の順・版の不一致の 409 `stale`・宛先の再試行と 409 `retry`）、`backend/src/db/channel-member.sql.ts`（`channel-manage.sql.ts`から移した`recipientsUnchanged`）の変えた行。DB のテスト（`case-close.repository.db.test.ts`）と割り込みのテスト（`case-close.interleave.test.ts`）で殺す。`stryker.config.json`の`mutate`は 150-A では変えていない。それ以外（画面・文言・OpenAPI）は #160。結果は次の行（統括が足す）
- 対象（Issue #148の148-B-1。案件の添付の一覧）：認可・存在の非開示・中身を読む SQL の資格に関わるもので、マージの前に、変えた行に絞って診断する。対象は、`backend/src/db/case-attachment.repository.ts`（新規。資格の条件`visibleTo`・一覧の範囲〔投稿済み・削除されていない・同じ部屋〕・並びとカーソル・`findAttachmentListFacts`。ファイル全体）、`backend/src/services/case-attachment.service.ts`（新規。判定の順・拒否の記録。`backend/src/services/**/*.ts`に含まれる）。DB のテスト（`case-attachment.repository.db.test.ts`・実行計画の`case-attachment.explain.db.test.ts`）、Service・割り込みのテスト（`case-attachment.service.test.ts`・`case-attachment.interleave.test.ts`）、結合のテスト（`cases.attachments.test.ts`）で殺す。`stryker.config.json`の`mutate`は 148-B-1 では変えていない。それ以外（画面・文言・OpenAPI）は #160。結果は次の行（統括が足す）
- 対象（Issue #148の148-C。案件の一覧・概要の最終更新・部屋の ID）：認可（有効な参加者にだけ返す資格。管理の資格の条件を写していないこと）・中身を読む SQL に関わるもので、マージの前に、変えた行に絞って診断する。対象は、`backend/src/db/case.repository.ts`の`selectRows`で足した項目（`lastActivityAt`の副問い合わせ〔削除済みを除く・最新の 1 行・外側の案件の行を指す部屋の条件〕と、`lastActivityAt`・`channelId`の資格の CASE 式）と、`list`・`findSummary`の応答へ写す行。DB のテスト（`case.repository.activity.db.test.ts`・`case.repository.db.test.ts`・実行計画の`case-activity.explain.db.test.ts`）と結合のテスト（`cases.activity.test.ts`）で殺す。`stryker.config.json`の`mutate`は 148-C では変えていない。それ以外（画面・文言・OpenAPI）は #160。結果は次の行（統括が足す）
- 対象（Issue #270 の1つ目。添付の削除）：認可・見える範囲・個人情報（添付）・取り消せない実体の削除に関わるもので、マージの前に、変えた行に絞って診断した（マージは止めない方針に従う）。`stryker.config.json`の`mutate`は変えていない。バックエンドは、`backend/src/db/attachment-delete.sql.ts`・`services/attachment-purge.ts`（新規。ファイル全体）、`services/attachment.service.ts`・`services/message.service.ts`・`db/message-modify.sql.ts`・`db/attachment.repository.ts`・`db/search-index.sql.ts`・`routes/attachments.ts`の変えた行。画面は、`DeleteAttachmentDialog.tsx`・`MessageAttachments.tsx`・`hooks/useDeleteAttachment.ts`。`attachment-visibility.sql.ts`・`case-attachment.repository.ts`・`search.repository.ts`は、変えた行が SQL のテンプレートの中だけのため、変異が作られなかった
- 絞った診断の結果（Issue #270 の1つ目。2026-11-22。対象のコミットは`0ba54a5`。`--concurrency 4 --ignoreStatic`）：
  - **バックエンド**：1回目は変異 209 個・全体 13分10秒・スコア 81.95%（検出 168〔検出 167・タイムアウト 1〕・生き残り 30・未カバー 7・無視 4。無視はスコアに数えない）。ファイルごとは、`attachment-delete.sql.ts` 90.32%・`attachment.repository.ts` 100%・`routes/attachments.ts` 100%・`message.service.ts` 85.71%・`message-modify.sql.ts` 71.43%・`attachment.service.ts` 76.54%・`attachment-purge.ts` 72.22%。2回目は、1回目の範囲に入らなかった1行だけの8か所（`--mutate`に`N-N`と書いた）で、変異 2 個・2個とも検出・全体 12分。2回を合わせると、変異 211 個・スコア 82.13%（`message.service.ts` は 85.96%）。結果の JSON を数え直して確かめた
  - **画面**：変異 71 個・全体 13分34秒・スコア 76.06%（検出 54・生き残り 11・未カバー 6）。ファイルごとは、`MessageAttachments.tsx` 93.10%・`useDeleteAttachment.ts` 80.00%・`DeleteAttachmentDialog.tsx` 41.18%
  - 80%に届かないファイルの中身（足した後も再実行していない。下の「再実行」）：
    - `attachment.service.ts`・`attachment-purge.ts`・`message-modify.sql.ts`・`message.service.ts`の生き残りは、多くが**ログ・エラーの文言と引数**（後始末の失敗の error ログ、`createLogger`の引数、`AppError`の文言）と、**到達しない守り**（batch の結果が読めないときの例外。`updateAt`の位置の結果は、必ずある）。これらは、ログ・文言の内容を検証していないために生き残った（キー・名前をログに出さないことは別のテストで確かめている）。ファイル別80%の基準に届かないが、本番のコードをスコアのために変えていない。同値であると証明したものではないため、ADR-0023 の例外としては記録していない（足すテストを増やすか、例外として承認を求めるかは、利用者の判断）
    - 定期の処理の進め方（`attachment.service.ts`の`attachmentPurgeJob`）の生き残りのうち、ページの大きさ・上限・失敗した行の続きの作り方に当たるものは、テストを足した（下）。足さなかったのは、`phase: "failed"`の値を空にする変異と、`Math.min`をページの大きさだけにする変異（同じ動きになると確かめた）
    - 画面の`DeleteAttachmentDialog.tsx`は、送信中に Esc で閉じない動き（`onCancel`）が未カバー、ダイアログの開閉の呼び出し（`showModal`・`close`）が生き残りだった。前者はテストを足した。後者（`dialog?.`の`?.`・閉じる呼び出し・依存配列）は、テストを足していない（足すかは未判断）
- SQL の条件の対照（Issue #270 の1つ目）：SQL のテンプレートの中は、Stryker が変異を作らない（上の147-C-1の記録）ため、条件を1つずつ外した版で、対応するテストが落ちるかを、手で確かめた。外した場所は23か所で、**落ちた（検出）15**・**落ちなかった（見逃し）8**。検出した15か所の個別の一覧は、この記録には残していない（統括の報告は件数だけ）。見逃した8か所と、その扱いは次のとおり：

| 外した条件 | 結果 | 扱い |
| --- | --- | --- |
| `deletable`の`uploader_id = 本人` | 見逃し | テストを足した（他人の添付を指定すると偽になること）。条件を一時的に外して落ちること、戻して通ることを確かめた |
| `markPurgeFailed`の`deleted_at IS NOT NULL` | 見逃し | テストを足した（印のない行を更新しないこと）。同上の確かめ |
| `deletePurgedRow`の`deleted_at IS NOT NULL` | 見逃し | テストを足した（印のない行を消さないこと）。同上 |
| `listPurgeTargets`のカーソルの条件（2か所） | 見逃し 2 | テストを足した（カーソルの2か所と、次のページのカーソルの作り方・ページの大きさ・上限）。同上 |
| 補完のSQLの`m.deleted_at IS NOT NULL` | 見逃し | テストを足した（変更された行の数で確かめる）。同上 |
| `deletable`の`message_id IS NOT NULL` | 見逃し | **足さなかった**。メッセージとの内部結合で、`message_id`が NULL の行は必ず落ちるため、同じ動きになる。未投稿の添付が偽になることは、既存のテストが確かめている |
| 補完のSQLの`message_id IS NOT NULL` | 見逃し | **足さなかった**。同じ文の`EXISTS`が、`message_id`が NULL のとき偽になるため、同じ動きになる |

  - 見逃しを埋めたテストには、ほかに、他人の添付の削除の拒否の監査（対象・理由`not_author`・行為者）と、画面（送信中の Esc・送信の前と後の失敗の表示・削除を押すまでダイアログを出さない）がある。いずれも、実装を写さず、受け入れ条件・設計書から期待を決めた
  - **再実行**：テストを足した後（`e66ccdd`）に、ミューテーションの再実行はしていない。上のスコアは、足す前の値で、足した後のスコアではない。足した後は、backend 392 ファイル・7463 件、frontend 270 ファイル・2947 件のテストと、型・Lint・整形が成功している。全体の実行は#160
  - 本番のコードの不具合は、見つかっていない。`attachment-visibility.sql.ts`・`case-attachment.repository.ts`・`search.repository.ts`の`deleted_at IS NULL`は、変異が作られないため、`docs/design/attachments.md`の「削除済みを出さない7か所」の事例表（DB のテスト）で確かめている
- 対象の追加（Issue #270 の2つ目。添付だけの投稿）：`backend/src/db/message-body.ts`（本文なしの目印の変換と、投稿・返信の守り。書き込み・見える範囲の判定の入口）を`stryker.config.json`の`mutate`に足した。`shared/message-rules.ts`・`message.service.ts`・`attachment.service.ts`は既に対象。SQL のテンプレートの中の条件（`leavesMessageNonEmpty`・`hasVisibleAttachment`・検索の索引の条件）は変異が作られないため、条件を外した版でテストが落ちることを手で確かめて記録する（上の147-C-1・#270 の1つ目と同じ）。結果の記録は、次の行以降
- 絞った診断の結果（Issue #270 の2つ目。2026-11-22。対象のコミットは`6568960`。`--concurrency 4 --ignoreStatic`）：結果の JSON を数え直して確かめた（数は報告と一致した）。
  - **バックエンド**：変異 213 個（無視 11 を除く 202 個）・全体 84.16%（検出 170・生き残り 27・未カバー 5・タイムアウト 0）。約29分30秒（初期のテスト実行が24分18秒。別の worktree のテストと同時に動いていたため、遅い）。ファイルごとは、`db/message-body.ts` 94.44%・`routes/messages.ts` 90.91%・`services/message.service.ts` 92.00%・`db/attachment-delete.sql.ts` 89.29%・`shared/message-rules.ts` 80.25%・`db/message-modify.sql.ts` 77.27%・`services/attachment.service.ts` 63.64%・`db/message.repository.ts`・`reply-insert.sql.ts`・`attachment.repository.ts`・`search-index.sql.ts` 100%。`db/search.repository.ts` は変異が作られなかった
  - **画面**：変異 57 個（無視 3 を除く 54 個）・全体 98.2%（検出 52・生き残り 2）。約18分。`MessageItem.tsx` 92.86%、ほか7ファイルは 100%。`message-form.ts`・`MessageSearchResults.tsx` は、`mutate`に入っていないため、`--mutate`の指定で、変えた範囲だけを足して実行した
  - 80%に届かないファイルの中身（足した後の再実行はしていない。下の「再実行」）：
    - `attachment.service.ts`（63.64%）：生き残りは、⑤の読み取りが null のときの読み直し（2件。**テストを足して埋めた**。下）と、409 の文言
    - `message-modify.sql.ts`（77.27%）：到達しない守り（batch の結果が、必ず1行返る）と、文言。本番のコードをスコアのために変えていない。同値であると証明したものではないため、ADR-0023 の例外としては記録していない（足すテストを増やすか、例外として承認を求めるかは、全体の実行〔#160〕で決める）
    - `shared/message-rules.ts` の生き残り 16 件のうち 14 件は、指名の範囲が、サロゲートペアの途中を切るかの判定。`main` にもある判定で、今回は関数に移しただけ（新しい見逃しではない）。テストは、後追いの Issue にする（`#369`）
    - 画面は、全ファイルが80%以上。`MessageItem.tsx` の生き残り 2 件を踏まえて、削除の表示の条件のテストを足した（下）
- SQL の条件の対照（Issue #270 の2つ目）：SQL のテンプレートの中は、Stryker が変異を作らないため、条件・変換を1つずつ外した版で、対応するテストが落ちるかを、手で確かめた。外した場所は22か所で、**22か所すべて、検出（落ちるテストがある）**。対象は次のとおり：
  - `deletable` の `leavesMessageNonEmpty`
  - ⑤の読み取りの「最後の添付か」（常に最後でない・常に最後、の2通り）と `deletableExceptLast`
  - `leavesMessageNonEmpty` の `deleted_at IS NULL`・「いま消す添付を除く」
  - `updateBodyIfModifiable` の `hasVisibleAttachment`（全体・互換の経路）
  - `hasVisibleAttachment` の `deleted_at IS NULL`
  - `visibleAttachmentCountIfModifiable` の `modifiable`・件数の `deleted_at IS NULL`
  - `search-index.sql.ts` の `hasBody`（2か所）
  - `fromStoredBody`（`toItem`・検索の抜粋・編集の応答）
  - `assertBodyOrAttachments` の呼び出し（2か所）
  - `storedBodyIsEmpty`・`isStoredEmptyBody`（それぞれ、常に偽・常に真）
  - 補足で、落ちなかった3つ（本番の動きは変わらない）：batch の経路の `hasVisibleAttachment` は、`CASE WHEN` と最後の UPDATE の2か所に入っている二重の守りで、片方だけ外しても、もう片方が守る（両方を外すと、8件が落ちる）。`visibleAttachmentCountIfModifiable` の、件数の側の `allowed` は、同じ batch の確かめが先に決めるので、同じ動きになる
- 見逃しを埋めたテスト（Issue #270 の2つ目。ミューテーションの後に追加。条件を一時的に変えて落ちること、戻して通ることを確かめた）：
  - `backend/src/services/attachment-only.interleave.test.ts`：⑤の読み取りが null のとき（メッセージの削除・アーカイブ → 404、参加の解除 → 403）、①〜④の読み直しの理由で断り、再認証へ進まない（3件）。既存のテストで検出できなかった理由は、再認証済みのセッションで要求していたので、読み直しを飛ばしても、最後の応答が同じだったため
  - `frontend/src/features/messages/messages.attachment-only.test.tsx`：削除の表示は、`deleted` か、`body` が null のときだけ。空文字（添付だけの投稿）では出さない（3件）。既存のテストは、`deleted: true` と `body: null` を、同時に与えていた
  - **再実行**：テストを足した後に、ミューテーションの再実行はしていない。上のスコアは、足す前の値で、足した後のスコアではない。足した後は、backend 401 ファイル・7,640 件、frontend 271 ファイル・2,966 件のテストと、型・Lint・整形が成功している。全体の実行は#160
  - 本番のコードの不具合は、見つかっていない
- 対象（Issue #340。資格を失った案件の部屋の下書きを消す）：個人情報（端末に残る書きかけ・メンションした参加者の名前）と、誤って消すと戻らないデータに関わるもので、マージの前に、変えた行に絞って診断した（マージは止めない方針に従う）。`stryker.config.json`の`mutate`は変えていない。対象は、`frontend/src/features/drafts/draft-policy.ts`・`draft-storage.ts`、`features/cases/hooks/useCaseAccessLoss.ts`・`useCaseWrites.ts`、`features/cases/components/CaseDetailView.tsx`、`features/access-loss/reload-after-access-loss.ts`・`access-loss-notice.ts`・`components/AccessLossNotice.tsx`。バックエンド・`shared/`は変えていないので、対象に含めない
- 絞った診断の結果（Issue #340。2026-11-22。対象のコミットは`2790c0e`。画面の側だけ。`--concurrency 2 --ignoreStatic`）：結果の JSON を数え直して確かめた（数は報告と一致した）。`--concurrency 2`にしたのは、PC のメモリのため（ふだんは 4）。
  - 変異 72 個（無視 3 を除く 69 個）・約20分40秒・全体 95.65%（検出 66・生き残り 3・タイムアウト 0）。無視 3 は`AccessLossNotice.tsx`の変異のすべて（文言の定数）で、このファイルには、数える変異がない
  - ファイルごと：`drafts/draft-policy.ts`・`draft-storage.ts`・`cases/hooks/useCaseAccessLoss.ts`・`access-loss/reload-after-access-loss.ts`・`access-loss-notice.ts`は 100%、`cases/hooks/useCaseWrites.ts`は 91.30%（検出 21・生き残り 2）、`cases/components/CaseDetailView.tsx`は 66.67%（検出 2・生き残り 1）
  - 80%に届かないファイルの中身（足した後の再実行はしていない。下の「再実行」）：
    - `CaseDetailView.tsx`：変異が3個だけで、1個の生き残りで 66.67% になる。生き残りは、`participantRoomIdOf`の`summary.data?.channelId`の`?.`。直前の`isParticipantOf`が、`summary.data`が存在する場合（概要の取得が成功している場合）だけ真になるので、`?.`を外しても同じ動きになる変異と判断した。**同値であることの確かめは、コードを読んだだけ**（証明ではない）。ADR-0023 の例外としては記録していない
    - `useCaseWrites.ts`（80%以上）の生き残り 2 個：`forgetCaseRoomDrafts`の`roomId === null`の戻りの条件と、その戻り値。下の「見逃しを埋めたテスト」で埋めた
- 条件の対照（Issue #340）：Stryker が変異を作りにくい、条件・呼ぶ順を、1つずつ外した版で、対応するテストが落ちるかを、手で確かめた。外した場所は 28 通りで、**26 通りで検出し、2 通りが見逃し**だった。
  - 検出した 26 通りの対象：スレッドの前方一致の区切り／部屋の下書きを消す行／スレッドの下書きを消す処理／利用者の ID をキーに含めること（2か所）／`failed`と`removed`の区別（2か所）／`noteDraftsRemain`を呼ぶ条件（2通り）／(b) で、参加者として見ていたことの条件／`unverified`で消さない条件（2か所）／(a) の消去の呼び出し（4か所）／部屋の ID の覚え方（2通り）／(b) と退出の、「入口 → 消去」の順／退出の消去の呼び出しと、自分を外したときだけ、の条件／`noteDraftsRemain`の、持ち主・待機中の確かめ／読み込み直す直前の、知らせの種類の変更
  - 見逃し 2：①`forgetCaseRoomDrafts`の、`roomId === null`のときの戻り、②(a) 表示中で`lost`のときの、「入口 → 消去」の順。どちらも、テストを足して埋めた（下）
- 見逃しを埋めたテスト（Issue #340。ミューテーションの後に追加。条件を一時的に変えて落ちること、戻して通ることを確かめた）：
  - 部屋の ID が null のとき、保存先を開けない・削除が`SecurityError`でも、`removed`を返し、保存先に触れず、`noteDraftsRemain`を呼ばない（`useCaseWrites.room-drafts.test.ts` 2件・`useCaseAccessLoss.drafts.test.tsx` 1件・`useParticipantWrites.leave.test.tsx` 1件）
  - (a) の4つの場合 × 2つの失敗で、入口が先に呼ばれ、その後に`noteDraftsRemain`が、持ち主の ID で呼ばれる（`useCaseAccessLoss.drafts.test.tsx` 8件）
  - 合わせて 12 件（`it`の宣言は 5 個。`it.each`の展開後の件数）
  - **再実行**：テストを足した後に、ミューテーションの再実行はしていない。上のスコアは、足す前の値で、足した後のスコアではない。足した後は、frontend 284 ファイル・3,165 件のテストと、型・Lint・整形が成功している。後追いは Issue #374
  - 本番のコードの不具合は、見つかっていない
- 対象（Issue #341。別のタブへの、資格の喪失の合図）：資格を失った人の端末に残る中身と、消すと戻らない下書きに関わるもので、マージの前に、変えた行に絞って診断した（マージは止めない方針に従う）。対象は、`frontend/src/features/access-loss/access-loss-broadcast.ts`（新規）・`frontend/src/features/cases/case-access-loss-relay.ts`（新規）・`frontend/src/features/cases/hooks/useCaseAccessLoss.ts`・`useCaseWrites.ts`・`frontend/src/main.tsx`。バックエンド・`shared/`は変えていないので、対象に含めない
- `stryker.config.json`の`mutate`（Issue #341）：新しい2ファイルと`useCaseAccessLoss.ts`は、既存のグロブ（`features/access-loss`・`features/cases`の指定）に含まれていなかったので、**3ファイルを、ファイル名で足した**（既存の並び・書き方に合わせて、`leave-guard`の指定の後ろに。ほかは変えていない）。`useCaseWrites.ts`・`main.tsx`は、今回の絞った診断では指定したが、`mutate`には足していない（#340 のときも、これらは足していない）
- 絞った診断の結果（Issue #341。2026-11-23。対象のコミットは`3c92913`。画面の側だけ。`--concurrency 2 --ignoreStatic`）：結果の JSON を数え直して確かめた（数は報告と一致した）。約17分
  - 変異 128 個：検出 115・生き残り 8・未カバー 4・エラー 1。全体 90.55%（検出 ÷ 〔検出 + 生き残り + 未カバー〕。エラーは分母に入れない）。カバーした分だけでは 93.50%
  - ファイルごと：`access-loss-broadcast.ts` 95.24%（検出 40・生き残り 2・エラー 1）・`case-access-loss-relay.ts` 92.31%（検出 48・生き残り 4）・`useCaseAccessLoss.ts` 92.86%（検出 26・生き残り 2）・`useCaseWrites.ts` 100%（検出 1）・`main.tsx` 0%（変異 4 個が、4 個とも未カバー）
  - `main.tsx`の未カバー 4 個：起動のときの、中継の登録と、登録が失敗したときの`reportError`の配線で、既存のテストに起動を通すものがなかった。**テストを足して、埋めた**（下）
  - 生き残りの中身：
    - 同じ動きになる変異（同値）と判断したもの 2 個：`case-access-loss-relay.ts`の`judgeHintedSummary`の、`"participant"`と`"unknown"`の文字列（24・27 行目）。呼び出し側が、`"outsider"`かどうかだけを比べるので、この 2 つを別の文字列にしても、動きが変わらない。**同値であることの確かめは、コードを読んだだけ**（証明ではない）。ADR-0023 の例外としては記録していない
    - 残りの 6 個（下の「見逃しを埋めたテスト」の対象と同じ場所。足した後の再実行はしていないので、これで検出できたかは、未確認）：`access-loss-broadcast.ts`の`isSecurityError`の`&&`と、その条件（2 個）／`case-access-loss-relay.ts`の、セッションのキャッシュがないときと、概要がキャッシュにないときの、静かな破棄（`?.`。2 個）／`useCaseAccessLoss.ts`の、`lossAnnounced`の初期値と、(a) の`notFound`の合図の呼び出し（2 個）
    - エラー 1 個：`access-loss-broadcast.ts`の、検証を外すと、実行時エラーになる変異（検出として数えない。分母に入れない）
- 条件の対照（Issue #341）：Stryker が変異を作りにくい、条件・呼ぶ順を、1つずつ外した版で、対応するテストが落ちるかを、手で確かめた。外した場所は 54 通りで、**43 通りで検出し、11 通りが見逃し**だった
  - 見逃し 11：`lossAnnounced`の初期値／表示中の`notFound`の合図／画面を離れた後の`notFound`の合図／画面を離れた後の`unverified`で、合図を送らないこと／(b) の「入口 → 合図 → 下書きの消去」の順と、画面を離れた後の順（合わせて 4 通り）／`isSecurityError`の`&&`／セッションのキャッシュがないときの静かな破棄／概要がキャッシュにないときの静かな破棄
- 見逃しを埋めたテスト（Issue #341。ミューテーションの後に追加。条件を一時的に変えて落ちること、戻して通ることを確かめた）：
  - 最初から参加者として描いたタブの、経路ごとの合図と順序（`frontend/src/pages/CaseAccessLossReload.test.tsx`。表示中の`lost`・`notFound`・(b)・画面を離れた後の`lost`・`notFound`・`unverified`で送らないこと）
  - 受ける側が、`reportError`を呼ばずに、静かに捨てること（`frontend/src/features/cases/case-access-loss-relay.test.ts`。既存の7つのテストに、期待を足した）
  - `SecurityError`でない例外を、もみ消さないこと（`frontend/src/features/access-loss/access-loss-broadcast.test.ts`。`it.each`で 3 件）
  - 起動のときの、中継の登録と、登録が失敗しても描画が続くこと（新規`frontend/src/main.test.tsx`。2 件）
  - **足さなかったものは、ない**
  - **再実行**：テストを足した後に、ミューテーションの再実行はしていない。上のスコアは、足す前の値で、足した後のスコアではない。足した後は、frontend 289 ファイル・3,244 件のテストと、型・Lint・整形が成功している。後追いは Issue #377
  - 本番のコードの不具合は、見つかっていない

### 対象の確認（Issue #463）

`stryker.config.json` の対象定義を維持し、`account.repository.ts` の一覧条件とカーソル、`routes/accounts.ts` の一覧スキーマと部署の変換、`account.service.ts` の一覧の認可、`shared/account-rules.ts` の状態と所属なしの定義を対象にした。画面と共通メニューは表示を制御し、認可はサーバーで行うため、画面の動作は画面テストと E2E で確かめる。

## 5. 後始末

作業用のフォルダ（`.stryker-tmp`）と結果（`reports/`）は Git に入らない。不要なら消す。途中で止まった実行が残す `.stryker-tmp/sandbox-*` は gitignore 済みで、eslint の対象からも外している。手動で削除してよい。

## 6. よくある失敗と対処

| 失敗 | 確かめ方・対処 |
| --- | --- |
| 時間がかかりすぎる | `stryker.config.json` の対象を、変えたファイルに絞る |
| 初期のテスト実行（dry run）が5分を超えてタイムアウトする（対象が大きいとき。全体実行で4分38秒の実績） | `npm run mutation -- --dryRunTimeoutMinutes 40` のように上限を延ばす。恒久的に延ばす場合は `stryker.config.json` の `dryRunTimeoutMinutes` を使う |
| 開発中に範囲を絞りたい | ADR0020の範囲（変更した重要処理と参照元）に、上の方法で絞る。絞った設定はコミットせず、元の対象に戻す。`--mutate` は検証済みで、絞った実行に使う（[ADR0020](../adr/0020-test-scope-mutation-e2e.md)の「`--mutate` の検証結果（2026-11-11）」）。`--incremental` は未検証のため、検証が済むまで使わない。絞った結果を全体の合格として扱わない |
| 絞った実行（ADR0020）のコマンド | `npx stryker run --mutate "<ファイル>" --reporters clear-text,json --dryRunTimeoutMinutes 40` を直接使う（`json` は生存した変異体の一覧をレビュー用に作るため。既定は clear-text,html。`scripts/run-local.ts` は stryker を起動できない） |
| `--mutate`で、ファイルの1行だけを指定したい（例：`message.service.ts`の148行目） | `file:148` だけでは一致しなかった。**`file:148-148`のように`N-N`で書く**（#270 の2回目の実行で確かめた）。複数の範囲は、カンマでつなぐ |
| 振る舞いのテストで殺せない変異体（同値変異体）が残り、ファイル別80%に届かない | 本番コードをスコアのために変えない。Strykerの除外設定も足さない。同値であることをコードの根拠つきで証明し、ADRに例外として記録して利用者の承認を得る（[ADR-0023](../adr/0023-mutation-equivalent-mutants-exception.md)） |
