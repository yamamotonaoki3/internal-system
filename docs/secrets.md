# 秘密情報の設定の手順

パスワード・APIキー・トークンなどの秘密情報は、**利用者が自分で入力する**。AIは手順を案内するだけで、値を扱わない。

ただし例外として、**開発・テスト用の、乱数で作る使い捨ての値に限り、AIが`.env.development`・`.env.test`に書いてよい**（[ADR-0014](adr/0014-ai-may-set-dev-test-secrets.md)）。本番の値（`wrangler secret put`・GitHub Secrets）と、外部サービスの実際のキーなど実在の認証情報は、これまでどおり利用者が入力する。

## 守ること

- 値をチャットに貼らない。スクリーンショットにも写さない
- 本番の値を入力するコマンド（`wrangler secret put`・`gh secret set`等）は、AIに実行させず、自分でターミナルで実行する
- 開発・テスト用の使い捨ての値をAIが書く場合も、値を画面・会話・ログに出さず、ファイルを読んで確認しない。項目の有無は`npm run env:check`（項目名だけが表示される）で確認する。動作確認で使った値は、確認後に作り直す。安全装置に止められたら回避せず、利用者に依頼する
- `.env.development`・`.env.test`など実際の値が入ったファイルはコミットしない（`.gitignore`で除外済み）

## 開発・検証（手元のPC）

開発と検証は、環境変数のファイルを分けて使う。テストは検証のファイル（`.env.test`）だけを読み込む。

1. 見本をコピーして、開発用と検証用のファイルを作る

   ```bash
   Copy-Item .env.example .env.development
   Copy-Item .env.example .env.test
   ```

   macOS/Linux では `cp .env.example .env.development` と `cp .env.example .env.test` を使います。
2. それぞれをエディタで開き、各項目に値を書いて保存する。`APP_ENV`は`.env.development`で`development`、`.env.test`で`test`にする。テスト用PostgreSQLのDB名は `_test` で終わらせ、開発と別のDB・ポート・資格情報を使う。D1とR2のローカル保存先も分かれる
3. 足りない項目がないかを確かめる（項目の名前と今の環境の名前だけが表示され、値は表示されない）

   ```bash
   npm run env:check
   npm run env:check -- test
   ```

4. 開発用コンテナに新しい値を反映するときは、環境を選ぶラッパーで再作成する

   ```bash
   npm run docker:down:local
   npm run docker:up:local
   ```

テストは `npm run test`、テスト用DB操作は `npm run db:migrate:test` などのコマンド、テスト用Dockerは `npm run docker:up:test`・`npm run docker:down:test` を使う。`npm run db:generate -- --name <名前>` は引き続きマイグレーション生成に使えます。開発・テスト用のコマンドは親プロセスの接続設定を引き継がず、設定値も診断に表示しません。テスト用のローカルDB設定であり、任意の外部DBへの接続を安全と保証するものではありません。

**本番の値（秘密情報・本番のDBの接続先）は、手元の平文のファイルに書かない**（プロジェクトの外のファイルも含む）。

## 本番の値を控えておく場所

本番の値を控えておく必要がある場合（再登録・引き継ぎ等）は、暗号化された保管場所に置く。使うソフトは、次から選んでこの欄に書く。

このプロジェクトで使う保管場所：（選んで書く）

| ソフト | 特徴 |
| --- | --- |
| Bitwarden | 個人は無料で使える。複数のPC・スマートフォンで同期できる |
| KeePassXC | 無料。暗号化したファイルを自分のPCにだけ保存する。ファイルのバックアップは自分で取る |
| 1Password | 有料。チームでの共有の機能が充実している |
| OSに標準の資格情報の管理 | 追加のインストールが要らない。ほかのPCとの共有はできない |

- 料金・機能は変わることがあるため、選ぶときに公式の情報を確かめる
- `wrangler secret put`で値を入力するときは、保管場所から貼り付ける。値をチャットやファイルに残さない

## 本番（Cloudflare）

1. 秘密情報を登録する（`<項目名>`は置き換える）

   ```bash
   npx wrangler secret put <項目名>
   ```

2. 値を聞かれたら、その場で入力する（画面には表示されず、ファイルにも残らない）
3. 登録した項目の名前を確かめる

   ```bash
   npx wrangler secret list
   ```

Cloudflare上に検証の環境を足した場合は、それぞれのコマンドに`--env <環境>`を付ける。

## CI（GitHub Actions）

- GitHubのリポジトリの Settings → Secrets and variables → Actions で登録する
- または、次を実行して、聞かれた値を入力する

  ```bash
  gh secret set <項目名>
  ```

- CI の `.env.development`・`.env.test` は、`.env.example` から作る
- `SETUP_TOKEN`・`PII_ENCRYPTION_KEY`・`LOGIN_THROTTLE_KEY` の3項目は、Secret を使わず、CI の中で実行ごとに乱数で生成して `.env.development`・`.env.test` に入れる（値はログに出さない。空のままなら失敗する。`.github/workflows/check.yml`）
- 他の秘密の項目を `.env.example` に足すとき、Secret から渡す方式が必要になるかは、足す時点で別途決める
- 以前の手順で登録した Secret の `ENV_TEST` は不要になった。削除は利用者が行う（`gh secret delete ENV_TEST`。AI は実行しない）

## PR の自動レビュー用の項目（CLAUDE_CODE_OAUTH_TOKEN）

PR が作られた・更新されたときに、Claude Code が差分をレビューして PR に日本語でコメントする（`.github/workflows/claude-review.yml`）ための認証の値。GitHub Actions の Secret にだけ置き、`.env*` には入れない。

### 値の作り方（利用者が実施。AI は実行しない）

自分のターミナルで、次を実行する。ブラウザで Claude のアカウントにログインすると、トークンが表示される。

```bash
claude setup-token
```

### 登録する（利用者が実施。AI は実行しない）

```bash
gh secret set CLAUDE_CODE_OAUTH_TOKEN
```

値は、実行後の入力欄に貼る（保管場所から貼り付ける）。チャット・Issue・PR・コミット・ファイルには書かない。

### 守ること（公開のリポジトリ）

このリポジトリは公開のため、レビューの実行ログは誰でも読める。

- `ACTIONS_STEP_DEBUG` を設定しない
- ワークフローで `show_full_output` を有効にしない（ツールの出力が公開のログに出るため）

### 有効期限が切れたとき

トークンには有効期限があり、切れると Claude のレビューが失敗する。作り直して、同じコマンドで上書きする。

- `claude setup-token` で新しい値を作る
- `gh secret set CLAUDE_CODE_OAUTH_TOKEN` で登録し直す

## Terraform

- 秘密情報はコードに書かず、環境変数で渡す。`.env.example` には入れない（`npm run dev` などの手元の実行には要らない。`infra/` で Terraform を使うときだけ、自分のターミナルで設定する）

  ```bash
  export TF_VAR_<項目名>="<値>"   # 入力した値がシェルの履歴に残らないよう、履歴の設定に注意する
  ```

- `infra/` で使う項目（値は保管場所から貼り付ける。チャットやファイルに残さない）

| 項目名 | 用途 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare の API トークン（Terraform の認証。D1・R2・Hyperdrive の編集の権限だけを付ける） |
| `TF_VAR_account_id` | Cloudflare のアカウント ID |
| `TF_VAR_hyperdrive_host`・`TF_VAR_hyperdrive_database`・`TF_VAR_hyperdrive_user`・`TF_VAR_hyperdrive_password` | Hyperdrive の接続情報（`infra/hyperdrive.tf` があるときだけ） |

- Terraform の状態ファイル（`terraform.tfstate`）には、これらの値が残ることがある。コミットせず、リモートの状態管理に置く（`infra/README.md`）

## 設定する項目の一覧

| 項目名 | 用途 | 開発 | 検証 | 本番 |
| --- | --- | --- | --- | --- |
| `APP_ENV` | 環境の名前 | development | test | production |
| `CHANNEL_PURGE_ENABLED` | チャンネルの物理削除の受付。秘密ではない `true` または `false` の文字列 | 既定は `false`。手元で試すときは、利用者が Git に入らない `.env.development` で `true` に設定する。`scripts/local-env.ts` がこの設定を読み込む | 単体・E2E の試験用設定は `true` | `false` で配り、配布手順の確認後に `true` に切り替える |
| `ALLOWED_ORIGINS` | 状態を変える要求を許可する送信元（カンマ区切り） | 手元の画面のURL | 手元の画面のURL | 本番のドメイン（wrangler.jsonc の vars・IaC で設定する） |
| `APP_PORT` | Docker で動かすときに、手元で開くポート（docker-compose.yml が読む） | 5173（ほかのアプリと重なるときだけ変える。変えたら ALLOWED_ORIGINS も合わせる） | 5173 | 使わない（Cloudflare の Workers で動く） |
| `SETUP_TOKEN` | 初代全体管理者の初回セットアップ用の認証（ADR-0013）。43文字の乱数 | 乱数で生成して `.env.development` に入れる（AIが行ってよい。ADR-0014） | 乱数で生成して `.env.test` に入れる（開発と別の値。AIが行ってよい） | 利用者が `wrangler secret put` で入れ、セットアップ完了後に削除する |
| `PII_ENCRYPTION_KEY` | 本名（個人情報）を暗号化する鍵（AES-256-GCM。ADR-0013）。43文字の乱数 | 乱数で生成して `.env.development` に入れる（AIが行ってよい。ADR-0014） | 乱数で生成して `.env.test` に入れる（開発と別の値。AIが行ってよい） | 利用者が `wrangler secret put` で入れる。削除しない |
| `LOGIN_THROTTLE_KEY` | ログインと初回セットアップの試行制限で、接続元・社員IDのキーを作る HMAC の鍵（ADR-0008）。43文字の乱数 | 乱数で生成して `.env.development` に入れる（AIが行ってよい。ADR-0014） | 乱数で生成して `.env.test` に入れる（開発と別の値。AIが行ってよい） | 利用者が `wrangler secret put` で入れる。削除しない |

R2のバインディング`ATTACHMENTS`（メッセージの添付の保存先。Issue #140）は、**秘密情報ではない**。バインディング名とバケット名（`internal-system-attachments`）は`wrangler.jsonc`に書いてあり、値を入れる項目はこの表にない。手元・テストはローカルの保存先（Miniflare）を使い、本物のバケットには接続しない。**本番のR2バケットの作成と、本番のD1へのmigration 0023の適用は、利用者が行う**（デプロイの時。AIは実行しない）。

## 初回セットアップ用の項目（SETUP_TOKEN・PII_ENCRYPTION_KEY）

初代全体管理者の登録（画面 S-34）に使う2つの項目。どちらも**32バイトの乱数を base64url にした、ちょうど43文字**の値にする。開発・検証・本番で**別の値**にする。値はチャット・Issue・PR・コミットに貼らない。設計の理由は [ADR-0013](adr/0013-initial-setup-auth-and-pii-encryption.md) にある。

### 値の作り方

手元（`.env.development`・`.env.test`）の値は、AIが行ってよい（ADR-0014）。その場合は、値を画面・会話・ログに出さず、生成した値をそのままファイルに書き込む。本番の値は、利用者が自分のターミナルで実行し、表示された値を `wrangler secret put` の入力欄に入れる。2つの項目は、別々に2回実行して、別の値にする。

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

### 本番に入れる（利用者が実施。AI は実行しない）

```bash
npx wrangler secret put SETUP_TOKEN
npx wrangler secret put PII_ENCRYPTION_KEY
```

値は、実行後の入力欄に貼る（保管場所から貼り付ける）。足りない・形式が正しくない場合、初回セットアップの API は 503 を返す（アプリ全体は止まらない）。

### セットアップが終わったら SETUP_TOKEN を削除する（利用者が実施）

初代全体管理者の登録が終わったら、入口を閉じるため、本番の `SETUP_TOKEN` を削除する。削除しなくても、登録後は正しいトークンでも 409 になる（完了の判定は DB の状態）が、不要なシークレットを残さない。

```bash
npx wrangler secret delete SETUP_TOKEN
```

削除したあと、`npx wrangler secret list` で `SETUP_TOKEN` が消えたことを確かめる。以後、`/api/setup` の POST は 503 を返す。

### PII_ENCRYPTION_KEY を控える

`PII_ENCRYPTION_KEY` を**紛失すると、保存済みの本名を復号できない**。「本番の値を控えておく場所」に、本番の値を控えておく。鍵を別の値に入れ替える（ローテーション）手順と、紛失した場合の復旧手順は**未決定**（ADR-0013）。入れ替えると、すでに保存した本名が復号できなくなるため、手順が決まるまで入れ替えない。

この「入れ替えない」は、**本番、および継続して保存するデータ（実データ）を暗号化している鍵**に対するものである。開発・テストでは、使い捨てのデータ（テスト用の架空のデータ）だけを使う。開発・テスト用の鍵（`.env.development`・`.env.test`）は、動作確認の後などに作り直してよい（ADR-0014）。作り直すと、既存の暗号化済みの値は読めなくなるが、テスト用DBは `npm run db:reset:test` で作り直せる。

## ログインの試行制限用の項目（LOGIN_THROTTLE_KEY）

ログイン（`/api/auth/login`）と初回セットアップ（`/api/setup`）の試行制限で、接続元と社員IDを**秘密の鍵つきHMAC**にしてDBに保存するための鍵（生のIP・社員IDは保存しない。[ADR-0008](adr/0008-session-and-login-throttle.md)、設計は [auth-session.md](design/auth-session.md)）。値は**32バイトの乱数を base64url にした、ちょうど43文字**。開発・検証・本番で**別の値**にする。値はチャット・Issue・PR・コミットに貼らない。

### 値の作り方

`SETUP_TOKEN` と同じコマンドで作る。別の項目とは別々に実行して、別の値にする。手元（`.env.development`・`.env.test`）の値は、AIが行ってよい（ADR-0014。値を画面・会話・ログに出さず、生成した値をそのままファイルに書き込む）。本番の値は、利用者が自分のターミナルで実行する。

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

- 手元：表示された値を `.env.development`・`.env.test` の `LOGIN_THROTTLE_KEY=` に入れる（AIが行ってよい。ADR-0014）
- CI：Secret は使わず、実行ごとに乱数で生成して入れる（上の「CI」の節。`.github/workflows/check.yml`）

### 本番に入れる（利用者が実施。AI は実行しない）

```bash
npx wrangler secret put LOGIN_THROTTLE_KEY
```

値は、実行後の入力欄に貼る。未設定・形式不正の場合、ログインと初回セットアップの POST は 503 を返す（アプリ全体は止まらない）。

### 鍵を変えるとき

鍵を変えると、それまでの試行の記録（`login_attempts`）は新しい鍵では参照できなくなり、**試行の数が数え直しになる**（ロック中の接続元の制限も外れる）。ほかの機能が壊れるわけではないが、攻撃を受けている最中の入れ替えは避ける。古い行は、掃除（Cron）が最終更新から1日後に消す。開発・テスト用の鍵を作り直すのは問題ない（ADR-0014）。
