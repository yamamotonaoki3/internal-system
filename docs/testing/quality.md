# 品質チェックの手順書

## 1. 必要なもの

| もの | 版 | 入れ方 |
| --- | --- | --- |
| Node.js | `.node-version` の版 | PC に直接入れる |
| 依存ライブラリ（ESLint・TypeScript・Prettier 等） | `package.json` の版（`docs/tech-stack.md`） | `npm install` |
| Docker（セキュリティのテスト用。D1・DB なしでも要る） | 新しいもの（Semgrep・gitleaks・OSV-Scanner のイメージは、版とダイジェストで固定している） | Docker Desktop（Windows・macOS）か Docker Engine（Linux）。導入と注意は [security.md](security.md) |

## 2. 構築の手順

1. `npm install`
1. `.env.example` を `.env.test` にコピーし、`APP_ENV=test` と検証用の値を入れる（項目の説明は `docs/secrets.md`）

## 3. 確認の方法

- `node --version` が `.node-version` と同じ
- `npm run env:check -- test` が、足りない項目なしで終わる
- `docker info` が成功する（Docker が動いている）

## 4. テストの実行方法

手元では `npm run check` で、Lint・型・書式・依存の向き・重複・テスト・脆弱性・セキュリティのテストをまとめて実行する。ホストで実行し、Docker を使わない部分だけなら `npm run check:app`（Docker のコンテナの中では、こちらを実行する）。

CI（`.github/workflows/check.yml`）は、同じ検査をジョブに分けて実行する。コードを含む変更では、まず `test:safety` を実行し、続いて `check:app` の各検査（`test`・`lint`・`typecheck`・`format:check`・`deps:check`・`dup:check`・`audit:prod`）と、`build`＋`size:report` をそれぞれ別のジョブで実行する。セキュリティのテスト（`semgrep`・`secrets`・`osv`）は、変更の種類によらず別々のジョブで実行する。文書だけの変更（`docs/*`・ルート直下の `README.md`・`LICENSE`）ではセキュリティのテストだけを実行する。必須チェックの `check` は、これらの結果を集計するだけで、失敗・中止・想定外のスキップがあれば不合格にする。

一部のジョブが失敗したときは、GitHub の実行画面で「Re-run failed jobs」を選ぶと、失敗したジョブと集計だけをやり直せる（合格したジョブはやり直さない）。再実行は同じコミット（同じ版）に対してだけ行う。コードを直した場合は、新しいコミットで全体を実行する。

自動の再試行は、Docker イメージの取得で一時障害（502 などの 5xx・429・明らかな通信障害）が起きたときだけで、5 秒・15 秒後に計 3 回まで試す。npm の依存の取得も、npm 標準の再試行の設定を使う。認証の拒否、存在しないイメージ、ダイジェストの相違、依存の不一致、テストの失敗や検査の指摘は自動ではやり直さない。OSV-Scanner の検査本体の通信の失敗なども対象外なので、原因を確かめたうえで、該当ジョブを手で再実行する。

単体テストは 1 つのジョブにまとまっているため、再実行は個々のテストではなくジョブ単位になる。再実行や並列のジョブは Actions の実行時間（費用）を使うので、原因が一時障害と分かる場合に限って再実行し、同じ失敗を繰り返すときは再実行を重ねずに原因を調べる。

## 5. 後始末

起動するものはない。テストが作ったファイル（`coverage/`・`reports/`）は Git に入らない。

## 6. よくある失敗と対処

| 失敗 | 確かめ方・対処 |
| --- | --- |
| `prettier --check` が改行の違いで失敗する | Git の改行の設定（`core.autocrlf`）を確かめる |
| 型の定義（`worker-configuration.d.ts`）がない | `npm run types` を実行する |
| セキュリティのテストが「Docker が見つかりません」「Docker が動いていません」で失敗する | Docker を入れて起動し、`docker info` が成功することを確かめる（[security.md](security.md)）。Docker のコンテナの中では、`npm run check:app` を実行する |
