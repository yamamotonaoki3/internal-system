# お知らせ専用チャンネルの直接削除（#480）

全体管理者は、お知らせ専用チャンネルの他人の投稿と返信を、理由を入力して再認証した後に削除できる。チャンネルに参加している必要はない。削除後は共通の「このメッセージは削除されました」を表示し、理由の原文は投稿者への通知に表示し、監査ログの `detail` に保存する。監査 API と S-25 の表示は「理由あり」。要件は [7-2](../requirements/07-department.md) と [3-4](../requirements/03-notification.md) を参照。

## 判定の順

1. `routes/messages.ts` の `validateDeleteBody` が、任意の本文の構文と型を確認する。JSON を読めないときは 422 で `fields: []`、理由が文字列でないときは `fields: ["reason"]` を返す。余分な項目などは共通の検証エラーの形に従う。
2. `message.service.ts` の `requireDeletable` が投稿と部屋の可視性を確かめる。本人が理由を送れば 422、理由を送らなければ本人の削除の判定に進む。通常の部屋での他人の削除と、全体管理者以外による他人のお知らせの削除は、403 として対象の投稿と `not_author` を `message.delete` の拒否監査に残す。
3. お知らせ専用で他人の投稿を削除するときは、会社範囲の `perm.announcement.edit_delete`、共有スキーマによる理由の検証（V-48。前後の空白を除いて 1〜500 文字、NUL を含む値は拒否）、未削除、部署の有効性、再認証の順に判定する。理由が不正なら 422、削除済みと読み取り専用は 409、再認証が必要なら 403 を返す。

## 書き込みと通知

- `announcement-moderation.sql.ts` の `announcementDeletionAllowed` は、投稿とチャンネルの状態、投稿者との違い、部署の有効性を確かめる。`globalAdminSql` は、有効な社員の会社範囲の全体管理者の割り当てを確かめる。
- `message-modify.sql.ts` の `deleteByGlobalAdmin` は、最初に `announcement_deletions` へ書き込む。前提が変わっていれば `message_id` の NOT NULL 制約、二重の記録は一意制約により、D1 のバッチ全体を取り消す。
- 同じバッチで添付と投稿に削除の印を付け、投稿者への `announcement.message_deleted` と `announcement.message_delete` の監査を記録する。監査の `detail` は `roomId` と理由。索引を外す文はバッチの末尾に置く。実体の後始末は、確定後に `purgeAttachmentsOf` が一度試す。
- `message.repository.ts` の `translateError` が対象列の NOT NULL と一意の違反を専用エラーに変え、Service が判定をやり直す。どの拒否条件にも当てはまらなければ状態が変わったことを 409 で伝える。
- 削除の記録は一投稿につき一行で、物理削除の経路を設けない。通知の `target_id` が記録を指す。`notification.repository.ts` の `archiveStatesFor` が、本人宛ての一覧と一件の既読の応答に理由を付ける。通知からチャンネルに移動できる。

## 画面の状態とセッション

`channel.service.ts` はチャンネルの詳細に、表示用の `moderation` を返す。`ChannelDetailView` はお知らせ専用の有効なチャンネルで、全体管理者に直接削除を表示する。`AnnouncementModerationProvider` は `ThreadLayout` の外から操作を渡し、部屋の一覧、スレッドの親と返信の `MessageItem` が読む。本人 ID の取得前と本人の投稿には、他人向けの削除操作を出さない。

削除を扱う場合にだけ、部屋と利用者 ID の組を React のキーにする。部屋や利用者が替わると、`DirectDeleteDialog` と `AnnouncementActionNotice` の対象と表示を捨てる。通常チャンネルで本人 ID の取得時にも参加者の行とプロフィールカードを保てる。

`useDirectDeleteMessage` は送信を始めた時点のセッションを写し、再認証を待ち終えた直後の送信前にも照らし合わせる。成功したら `announcement-cache.ts` が部屋の一覧、スレッドの親、返信のうち、対象の行に削除を反映する。親の直接削除では既存の返信を表示したまま、返信欄を閉じる。キャッシュの書き込みは取得の中断を待った後に、その更新関数の中でセッションを確認する。案内を更新する直前にも確認する。取得済みの一覧に再取得のエラーが残っている間も、エラーを保って対象行を更新する。反映先に対象がなければ、対象の現在の状態の確認へ進む。スレッドが開いている間は、スマートフォンでも案内と再試行を操作できるようペインの見出しの下に出す。

## 失敗と結果の確認

| 応答 | 画面の扱い |
| --- | --- |
| 未送信 | 入力を保つ |
| 理由の 422 | 理由の入力欄にエラーを表示する |
| 403・404 | サーバーの文を表示する |
| 401・`SESSION_USER_MISMATCH` | 認証の共通処理に任せる |
| `CONFLICT` | サーバーの文を表示し、対象の今の状態を確かめる |
| 通信の失敗・5xx | 対象の今の状態を確かめる |

`refetch-target-message.ts` は親ならスレッドの親の応答で、返信なら最新から最大 20 ページまで探して対象行と照合する。開いている古い返信ページを保持する。見つからないか取得に失敗した場合は、画面を読み込み直す案内と「もう一度確かめる」を表示する。セッションが替わった場合は取得と反映を取りやめる。

## 関連

- 編集と本人の削除の経路は [メッセージの編集・削除](message-edit-markdown.md) を参照。
- 直接削除のレート上限の決定は [ADR-0047](../adr/0047-hold-rate-limit-for-announcement-moderation-api.md) を参照。
- 依頼は #481、緊急削除は #482、他の利用者が開いている画面への即時反映は #117 で扱う。
