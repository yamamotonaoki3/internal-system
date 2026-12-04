# アバター画像

Issue #141、決定 C-225、要件 0-4 AC-1・AC-2・AC-2a。[決定記録](../requirements/decision-register.md) [API 仕様](../api/openapi.json)

本人はプロフィール設定（S-19）で画像を設定、変更、削除できる。設定中の画像は S-19、有効な社員のプロフィールカード（S-27）、パソコン幅のヘッダーに表示する。画像が未設定、または画像の読み込みが失敗したときは表示名の頭文字を表示する。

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

`PUT /api/me/avatar` はセッションの本人に対する `perm.profile.edit.own` と Origin を確かめる。最初に `Content-Length` を検証し、`readExactBody` で申告と同じ長さだけを読む。中身が JPEG・PNG・WebP のものを受け付け、`stripExif` で位置情報を含みうるメタデータを取り除く。アバターの JPEG はスキャン間の APP1・APP13 も除去し、最初の EOI で切る。各形式の画像の必須構造を確かめ、欠けていれば保存前に 422 を返す。

非公開の R2 の `ATTACHMENTS` に、`avatars/<ULID>` の新しいキーで画像を保存する。書き込みの前に、24 時間後に削除できる候補としてキーを表に記録する。検査済みの画像形式を R2 のメタデータに入れる。DB は候補の期限内に、先に読んだ旧キーと変更時点の `users.avatar_key` が一致するときに更新する。更新、成功の監査 `profile.avatar_change`、旧キーの削除予定、候補の削除予定の解除は同じ一括処理で確定する。監査の `detail` は空で、成功応答の `avatarVersion` はキーの ULID 部分。

DB の読み取り・更新エラーと同時操作による衝突では、現在の参照を読み直し、候補が参照されていないと確認した文で予約を失効させてから、実体を削除する。R2 から保存結果が分からない場合や参照の確認が失敗した場合は表の候補を Cron に委ねる。衝突した操作は 409 になり、監査は増えない。確定した変更の後は、その操作が置き換えた旧キーの実体を削除する。

## 配信

`GET /api/users/:userId/avatar` で `perm.employee.view` を確かめ、有効な社員の現在のキーを引く。未設定、無効化済み、存在しない社員は同じ 404 で返す。参照先が R2 にないときも同じ 404 で返し、不整合は保存キーを含めずに記録する。無効化した社員の画像は保持し、再有効化したときに表示できる。

応答の画像形式には保存時の検査結果を使う。配信は同一オリジンの Workers を経由する。保存先の URL は公開しない。応答には `inline`、`nosniff`、`default-src 'none'; sandbox`、`same-origin`、`private, no-store` を付ける。クエリの `v` は画面が画像を取り直すための目印で、R2 の取得には使わない。

## 削除と再試行

`DELETE /api/me/avatar` は本人の権限と有効な再認証を確かめる。未設定の場合は 204 で返す。設定済みの場合は読み取ったキーが一致するときに参照を外し、監査 `profile.avatar_delete` と削除予定を同じ一括処理に記録する。実体は確定後に削除する。

`avatar_cleanup_queue` はキー、削除可能時刻、直近の失敗時刻、失敗回数を記録する。記録には社員 ID や名前を含めない。`index.ts` が登録する `avatarCleanupJob` は、添付の後始末と同じ毎日の Cron で、削除可能時刻を過ぎた行を古い順に最大 100 件処理する。実体を削除できたら行を消し、失敗した場合は行を残して時刻と回数を更新する。後始末の失敗はキーを含めずにエラーログへ残す。

Workers の HTTP リクエストには一律の実行時間の上限がない。予約の期限より後に R2 の書き込みが完了する場合も回収できるよう、Cron は毎回 `avatars/` の実体を最大 100 件照合する。D1 の同じ一括処理で社員の参照と削除予定の行を読み、どちらにも存在しない実体を削除する。予約は書き込みより前に作るため、両方に存在しないキーは照合後も参照として確定できない。無効化された社員の参照も照合に含める。一巡の開始時刻より前に発行されたキーを対象とし、範囲の上限と次のページの位置は `avatars/` の外にある保守用の R2 オブジェクトに保存する。範囲の末尾に達したら先頭から見直す。照合時にまだ存在しなかった実体や削除に失敗した実体は、次の一巡で回収する。[Cloudflare Workers の実行時間の仕様](https://developers.cloudflare.com/workers/platform/limits/#duration)

## 画面と既知の制限

- 設定と削除の成功後に `profileKeys.all` を無効化し、自分のプロフィールと必要なカードを取り直す。ヘッダーはステータス表示と同じプロフィール取得を使う。画像だけの読み込みに失敗した後も、社員や画像の版が変われば読み込み直す。
- 画面では、形式と大きさの確認後に `createImageBitmap` で読み込めた画像だけを送信する。JPEG・PNG・WebP の画素をサーバーでは完全に復号しないため、構造が正しくても壊れた画像は API で見分けられない。表示時に画像の読み込みに失敗した場合は頭文字に戻る。
- JPEG の Exif Orientation も除くため、スマートフォンで撮った写真が横向きに見えることがある。縮小、切り抜き、向きの補正は行わず、画面では枠の中に収めて表示する。
- 送信前のプレビューは設けない。本番の CSP の `img-src 'self' data:` の下で、同一オリジンから配信した画像を表示する。
- `no-store` のため、画面を開いたときに同じ画像を再取得することがある。API のレート上限は X-8 の値を決める回に扱う。[ADR-0044](../adr/0044-hold-rate-limit-for-avatar-api.md)

## 検証

API の結合テストは `me.avatar.test.ts` と `users.avatar.test.ts`。競合と削除再試行は `avatar.service.test.ts`、D1 の条件付き更新・監査の一括処理と移行は `avatar.repository.db.test.ts` と `avatar.upgrade.db.test.ts` で確かめる。

`avatar.test.tsx` で S-19・S-27・ヘッダーの反映を確認する。開発用の `e2e/profile-avatar.spec.ts` は画像の設定・表示・再認証後の削除を通す。本番相当の `e2e-prod/profile-avatar.spec.ts` ではビルド済みの画面を表示し、文書の応答ヘッダーの CSP と画像を読み込めたことを確かめる。
