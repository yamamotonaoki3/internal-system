# アバター画像

Issue #141、決定 C-225、要件 0-4 AC-1・AC-2・AC-2a。[決定記録](../requirements/decision-register.md) [API 仕様](../api/openapi.json)

本人はプロフィール設定（S-19）で画像を設定、変更、削除できる。設定中の画像は S-19、有効な社員のプロフィールカード（S-27）、パソコン幅のヘッダーに表示する。画像が未設定なら表示名の頭文字を表示する。

## ファイルと役割

| ファイル | 役割 |
| --- | --- |
| `shared/profile-rules.ts` | 許可する画像形式と 2,000,000 バイトの上限。画面の選択直後に形式とサイズを確かめる |
| `backend/src/routes/me.ts`、`backend/src/routes/users.ts` | 要求の受け取りと応答。配信時のセキュリティヘッダー |
| `backend/src/services/avatar.service.ts` | 本人・配信の認可、読み取り前の長さ検査、形式検査、R2 の操作、再認証、削除の再試行 |
| `backend/src/db/avatar.repository.ts` | 参照先の読み取り、条件付き更新と監査、再試行の表 |
| `backend/src/lib/avatar-key.ts` | 保存キーを作り、プロフィール応答用の版を取り出す |
| `frontend/src/features/profile/AvatarSettings.tsx`、`UserAvatar.tsx` | 画像の選択と削除、通信状態の案内、画像または頭文字の表示 |

## 設定・変更

`PUT /api/me/avatar` はセッションの本人に対する `perm.profile.edit.own` と Origin を確かめる。最初に `Content-Length` を検証し、`readExactBody` で申告と同じ長さだけを読む。中身が JPEG・PNG・WebP のものを受け付け、添付と共通の `stripExif` で位置情報を含みうるメタデータを取り除く。

非公開の R2 の `ATTACHMENTS` に、`avatars/<ULID>` の新しいキーで画像を保存する。生成時に検査済みの画像形式を R2 のメタデータに入れる。DB は先に読んだ旧キーと変更時点の `users.avatar_key` が一致するときに更新する。更新と成功の監査 `profile.avatar_change` は同じ一括処理で確定し、監査の `detail` は空にする。成功応答の `avatarVersion` はキーの ULID 部分。

DB の読み取り・更新エラーと同時操作による衝突では、新しく保存した実体を削除する。衝突した操作は 409 になり、監査は増えない。確定した変更の後は、その操作が置き換えた旧キーの実体を削除する。同時操作が設定した画像は別のキーで保存される。

## 配信

`GET /api/users/:userId/avatar` で `perm.employee.view` を確かめ、有効な社員の現在のキーを引く。未設定、無効化済み、存在しない社員は同じ 404 で返す。参照先が R2 にないときも同じ 404 で返し、不整合は保存キーを含めずに記録する。無効化した社員の画像は保持し、再有効化したときに表示できる。

応答の画像形式には保存時の検査結果を使う。配信は同一オリジンの Workers を経由する。保存先の URL は公開しない。応答には `inline`、`nosniff`、`default-src 'none'; sandbox`、`same-origin`、`private, no-store` を付ける。クエリの `v` は画面が画像を取り直すための目印で、R2 の取得には使わない。

## 削除と再試行

`DELETE /api/me/avatar` は本人の権限と有効な再認証を確かめる。未設定の場合は 204 で返す。設定済みの場合は読み取ったキーが一致するときに参照を外し、`profile.avatar_delete` を同じ一括処理に記録する。実体は確定後に削除する。

置き換え、削除、失敗した設定の後始末で実体を消せなかった場合、`avatar_cleanup_queue` にキー、失敗時刻、試行回数を記録する。記録には社員 ID や名前を含めない。`index.ts` が登録する `avatarCleanupJob` は、添付の後始末と同じ毎日の Cron で、実行開始前に失敗した行を古い順に最大 100 件処理する。成功した行は削除し、失敗した行は時刻と回数を更新する。後始末の失敗はキーを含めずにエラーログへ残す。

## 画面と既知の制限

- 設定と削除の成功後に `profileKeys.all` を無効化し、自分のプロフィールと必要なカードを取り直す。ヘッダーはステータス表示と同じプロフィール取得を使う。
- JPEG の Exif Orientation も除くため、スマートフォンで撮った写真が横向きに見えることがある。縮小、切り抜き、向きの補正は行わず、画面では枠の中に収めて表示する。
- 送信前のプレビューは設けない。本番の CSP の `img-src 'self' data:` の下で、同一オリジンから配信した画像を表示する。
- `no-store` のため、画面を開いたときに同じ画像を再取得することがある。API のレート上限は X-8 の値を決める回に扱う。[ADR-0044](../adr/0044-hold-rate-limit-for-avatar-api.md)

## 検証

API の結合テストは `me.avatar.test.ts` と `users.avatar.test.ts`。競合と削除再試行は `avatar.service.test.ts`、D1 の条件付き更新・監査の一括処理と移行は `avatar.repository.db.test.ts` と `avatar.upgrade.db.test.ts` で確かめる。

`avatar.test.tsx` で S-19・S-27・ヘッダーの反映を確認する。開発用の `e2e/profile-avatar.spec.ts` は画像の設定・表示・再認証後の削除を通す。本番相当の `e2e-prod/profile-avatar.spec.ts` ではビルド済みの画面を表示し、文書の応答ヘッダーの CSP と画像を読み込めたことを確かめる。
