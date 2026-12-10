# チャンネルの物理削除の配布と切り戻し（#498-a）

利用者が本番で行う作業。承認を得たコミットと、配布前後の Worker バージョン ID、設定値、確認した Cron の時刻を運用記録に残す。Worker の配布と D1 のマイグレーションには、それぞれ本番作業の承認が必要となる。[ADR-0049](../adr/0049-gate-channel-purge-during-rollout.md)

## 受付を開くまで

1. 承認済みの構成と D1 の復元点を確認し、マイグレーション `0043` と `0044` を適用する。`0044` は既読位置の索引を追加する。
2. 対象コミットの成果物を `CHANNEL_PURGE_ENABLED=false` で配る。この設定は Wrangler の `vars` または `--var CHANNEL_PURGE_ENABLED:false` で指定できる。全体管理者で S-38 に「削除」が出ないことを確かめる。EP-2-39 は形式が無効なチャンネル ID で呼び、503 `SERVICE_UNAVAILABLE` を確認する。受付が開いていても、この確認では入力検証の 422 で止まる。確認した版を受付停止時の切り戻し先として記録する。[Wrangler の配布オプション](https://developers.cloudflare.com/workers/wrangler/commands/workers/#deploy)
3. 配布履歴で、受付停止の新版が 100% を担当していることを確認する。配布後に迎える毎日 03:17（日本時間）の掃除を、`scheduled` の実行ログと `$workers.scriptVersion.id` などの版の記録で確認する。新版の `attachment-cleanup` が完了し、旧版の起動や進行中の実行がないことを確認する。Cron 一回の実行上限は 15 分。記録が揃うまで受付停止を維持する。[Worker の配布](https://developers.cloudflare.com/workers/versions-and-deployments/) [Worker の実行時間](https://developers.cloudflare.com/workers/platform/limits/#duration) [Worker の実行ログ](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)
4. 同じ成果物の受付設定だけを `CHANNEL_PURGE_ENABLED=true` に変えて配る。設定を開いたバージョン ID を記録し、配布が行き渡ったら、権限のある人の S-38 に「削除」が出ることを確認する。実データの削除は、対象と目的を確認した個別の作業で行う。

## 受付停止と切り戻し

1. 通常の切り戻し先は、保存先を記録する `CHANNEL_PURGE_ENABLED=false` の版に限る。記録済みの版に戻したら、配布が行き渡り、S-38 に「削除」が出ず、EP-2-39 が 503 を返すことを確認する。確定済みの削除は Cron で再開する。[Worker の切り戻し](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
2. 例外として保存先を記録しない旧版が必要なときは、受付を開いていた版が処理した EP-2-39 の要求について、入口の記録と Worker の終了記録を突き合わせ、受付を通過した要求がすべて終了したことを確認し、対象の版と確認時刻を運用記録に残す。HTTP の処理には一律の実行時間上限がないため、一定時間の経過や新規要求への 503 だけでは終了を確認できない。記録の欠落などで全件を確認できないときは、保存先を記録できる版で受付停止を維持する。[Worker の実行時間](https://developers.cloudflare.com/workers/platform/limits/#duration)
3. 要求の終了を確認した後で、`channel_purges` の `completed_at IS NULL` の行が 0 件であることと、新版でしか処理できない添付の掃除が残っていないことを確認する。途中の削除や添付の掃除があれば、保存先を記録できる版で完了させてから旧版へ移す。
4. 旧版で稼働した後にもう一度開く場合は、最初の配布と同じ手順で、新版の掃除に切り替わったことを確認する。
