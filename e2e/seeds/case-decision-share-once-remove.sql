-- #564 E2E専用（e2e/case-decision-share-once.spec.ts）。案件（QDU-261223-0001）の参加者から e2euser_case564_sharer を外したことにする
-- （初回の保存の後に資格を失った担当の、同じ操作の再到着が、通常の投稿と同じ拒否になることを確かめる）。
-- 参加者の管理の画面を通すと、この E2E の利用者に管理の役割が要るため、参加の行だけをシードで消す。
DELETE FROM channel_members
WHERE channel_id = '01JTE2E00000000000S0010564'
  AND user_id = '01JTE2E00000000000S0005564';
