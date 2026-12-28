-- #564 E2E専用（e2e/case-decision-share-once.spec.ts）。case-decision-share-once.sql が入れた固定の ID だけを条件に後始末する。
-- 名前・案件番号・社員ID の前方一致では絞らない（同じテスト用 DB のほかの spec のデータを巻き込まないため）。
--   部署 01JTE2E00000000000S0002564、取引先 01JTE2E00000000000S0003564、社員 01JTE2E00000000000S0005564（sharer）、
--   案件の部屋 01JTE2E00000000000S0010564、案件 01JTE2E00000000000S0011564。
-- 試験の中で増える行（共有の投稿・セッション・監査等）は ID が決まらないため、上の固定の部屋・社員・案件の ID を参照する行として消す。
-- 決定共有の受付の行は、投稿の行の物理削除に連動して消える（削除の文では受付の表を参照しない）。
-- 最後の SELECT で、この E2E の架空の送信者（01JTE2E00000000000S0005564）の受付の残数だけを数える（受付の表を作る移行を当てた DB が前提）。
-- 外部キーの順：検索の索引 → 既読位置 → 通知 → メッセージを参照する行 → メッセージ → 案件の部屋の参加 → 案件の部署 → 監査 →
--   案件 → 案件専用チャンネル → 部屋 → セッション → ロールの割り当て → 参加 → 社員 → 部署 → 取引先。この E2E では添付を作らない。

-- 消す前の件数（処理の対象の確認。出力に残す）
SELECT
  (SELECT COUNT(*) FROM users WHERE id = '01JTE2E00000000000S0005564') AS target_users,
  (SELECT COUNT(*) FROM cases WHERE id = '01JTE2E00000000000S0011564') AS target_cases,
  (SELECT COUNT(*) FROM messages WHERE room_id = '01JTE2E00000000000S0010564') AS target_messages;

DELETE FROM search_fts
WHERE rowid IN (
  SELECT id FROM search_documents
  WHERE room_id = '01JTE2E00000000000S0010564' OR ref_id = '01JTE2E00000000000S0011564');
DELETE FROM search_documents
WHERE room_id = '01JTE2E00000000000S0010564' OR ref_id = '01JTE2E00000000000S0011564';
DELETE FROM read_positions
WHERE room_id = '01JTE2E00000000000S0010564' OR user_id = '01JTE2E00000000000S0005564';
DELETE FROM notifications
WHERE room_id = '01JTE2E00000000000S0010564' OR user_id = '01JTE2E00000000000S0005564';
DELETE FROM message_reactions
WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E00000000000S0010564')
   OR user_id = '01JTE2E00000000000S0005564';
DELETE FROM message_mentions
WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E00000000000S0010564')
   OR user_id = '01JTE2E00000000000S0005564';
DELETE FROM thread_read_positions
WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E00000000000S0010564')
   OR user_id = '01JTE2E00000000000S0005564';
DELETE FROM message_attachments
WHERE room_id = '01JTE2E00000000000S0010564'
   OR message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E00000000000S0010564')
   OR uploader_id = '01JTE2E00000000000S0005564';
DELETE FROM messages
WHERE parent_message_id IS NOT NULL AND room_id = '01JTE2E00000000000S0010564';
DELETE FROM messages WHERE room_id = '01JTE2E00000000000S0010564';
DELETE FROM channel_members WHERE channel_id = '01JTE2E00000000000S0010564';
DELETE FROM case_departments
WHERE case_id = '01JTE2E00000000000S0011564' OR department_id = '01JTE2E00000000000S0002564';
DELETE FROM audit_logs
WHERE actor_id = '01JTE2E00000000000S0005564'
   OR target_id IN ('01JTE2E00000000000S0005564', '01JTE2E00000000000S0011564');
DELETE FROM case_todo_events WHERE case_id = '01JTE2E00000000000S0011564';
DELETE FROM case_todos WHERE case_id = '01JTE2E00000000000S0011564';
DELETE FROM cases WHERE id = '01JTE2E00000000000S0011564';
DELETE FROM channels WHERE room_id = '01JTE2E00000000000S0010564';
DELETE FROM rooms WHERE id = '01JTE2E00000000000S0010564';

DELETE FROM sessions WHERE user_id = '01JTE2E00000000000S0005564';
DELETE FROM user_role_assignments WHERE user_id = '01JTE2E00000000000S0005564';
DELETE FROM channel_members WHERE user_id = '01JTE2E00000000000S0005564';
DELETE FROM users WHERE id = '01JTE2E00000000000S0005564';
DELETE FROM departments WHERE id = '01JTE2E00000000000S0002564';
DELETE FROM clients WHERE id = '01JTE2E00000000000S0003564';

-- 残りの件数（すべて 0 になることを確かめる。e2e/case-decision-share-once.spec.ts の afterAll が出力を照合する）
SELECT
  (SELECT COUNT(*) FROM users WHERE id = '01JTE2E00000000000S0005564') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id = '01JTE2E00000000000S0002564') AS remaining_departments,
  (SELECT COUNT(*) FROM clients WHERE id = '01JTE2E00000000000S0003564') AS remaining_clients,
  (SELECT COUNT(*) FROM cases WHERE id = '01JTE2E00000000000S0011564') AS remaining_cases,
  (SELECT COUNT(*) FROM channels WHERE room_id = '01JTE2E00000000000S0010564') AS remaining_case_channels,
  (SELECT COUNT(*) FROM rooms WHERE id = '01JTE2E00000000000S0010564') AS remaining_rooms,
  (SELECT COUNT(*) FROM messages WHERE room_id = '01JTE2E00000000000S0010564') AS remaining_messages,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id = '01JTE2E00000000000S0010564') AS remaining_case_members,
  (SELECT COUNT(*) FROM sessions WHERE user_id = '01JTE2E00000000000S0005564') AS remaining_sessions,
  (SELECT COUNT(*) FROM search_documents WHERE room_id = '01JTE2E00000000000S0010564') AS remaining_search_documents,
  (SELECT COUNT(*) FROM decision_share_receipts WHERE sender_id = '01JTE2E00000000000S0005564') AS remaining_decision_share_receipts;
