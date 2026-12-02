-- #192 E2E専用IDと名前接頭辞だけを後始末する。既存setup/login/role定義は残す。
-- #237：部屋を開くと既読位置（read_positions）の行ができ、利用者・部屋を外部キーで指すため、利用者・部屋より先に消す。
-- #410：変更後も変わらない専用IDを起点に、案件・履歴を取引先と利用者より先に消す。
DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE kind = 'case_title' AND ref_id = '01JTE2E0000000000000006410');
DELETE FROM search_documents WHERE kind = 'case_title' AND ref_id = '01JTE2E0000000000000006410';
DELETE FROM case_todo_events WHERE case_id = '01JTE2E0000000000000006410';
DELETE FROM case_todos WHERE case_id = '01JTE2E0000000000000006410';
DELETE FROM read_positions WHERE room_id = '01JTE2E0000000000000005410';
DELETE FROM notifications WHERE room_id = '01JTE2E0000000000000005410';
DELETE FROM channel_members WHERE channel_id = '01JTE2E0000000000000005410';
DELETE FROM case_departments WHERE case_id = '01JTE2E0000000000000006410';
DELETE FROM audit_logs WHERE target_id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410', '01JTE2E0000000000000006410');
DELETE FROM cases WHERE id = '01JTE2E0000000000000006410';
DELETE FROM channels WHERE room_id = '01JTE2E0000000000000005410';
DELETE FROM rooms WHERE id = '01JTE2E0000000000000005410';
DELETE FROM case_number_sequences WHERE client_id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410');
DELETE FROM clients WHERE id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410');
DELETE FROM read_positions WHERE user_id = '01JTE2E0000000000000000192';
DELETE FROM audit_logs
WHERE actor_id = '01JTE2E0000000000000000192'
   OR target_id IN (
     SELECT id FROM clients WHERE substr(name, 1, 16) = '[E2E_CLIENT_192]'
       OR substr(name, 1, 16) = '[E2E_CLIENT_412]'
   );
DELETE FROM sessions WHERE user_id = '01JTE2E0000000000000000192';
DELETE FROM user_role_assignments WHERE user_id = '01JTE2E0000000000000000192';
DELETE FROM clients WHERE substr(name, 1, 16) = '[E2E_CLIENT_192]'
   OR substr(name, 1, 16) = '[E2E_CLIENT_412]';
-- #138：リアクション（message_reactions）は利用者・メッセージを外部キーで指すため、メッセージ・利用者より先に消す。付けた人がテストの利用者のものと、消すメッセージに付いたもの。
DELETE FROM message_reactions
WHERE user_id IN (SELECT id FROM users WHERE (id = '01JTE2E0000000000000000192'));
DELETE FROM users WHERE id = '01JTE2E0000000000000000192';

-- #412：参照元の取引先を削除した後も、専用 ID で関連監査を数える。
SELECT
  (SELECT COUNT(*) FROM clients WHERE id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410') OR substr(name, 1, 16) = '[E2E_CLIENT_410]') AS remaining_clients_410,
  (SELECT COUNT(*) FROM cases WHERE id = '01JTE2E0000000000000006410') AS remaining_cases_410,
  (SELECT COUNT(*) FROM case_number_sequences WHERE client_id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410')) AS remaining_sequences_410,
  (SELECT COUNT(*) FROM channels WHERE room_id = '01JTE2E0000000000000005410') AS remaining_channels_410,
  (SELECT COUNT(*) FROM rooms WHERE id = '01JTE2E0000000000000005410') AS remaining_rooms_410,
  (SELECT COUNT(*) FROM case_departments WHERE case_id = '01JTE2E0000000000000006410') AS remaining_case_departments_410,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id = '01JTE2E0000000000000005410') AS remaining_case_members_410,
  (SELECT COUNT(*) FROM read_positions WHERE room_id = '01JTE2E0000000000000005410') AS remaining_read_positions_410,
  (SELECT COUNT(*) FROM notifications WHERE room_id = '01JTE2E0000000000000005410') AS remaining_notifications_410,
  (SELECT COUNT(*) FROM audit_logs WHERE target_id IN ('01JTE2E0000000000000003410', '01JTE2E0000000000000004410', '01JTE2E0000000000000006410')) AS remaining_audits_410,
  (SELECT COUNT(*) FROM search_documents WHERE kind = 'case_title' AND ref_id = '01JTE2E0000000000000006410') AS remaining_search_410,
  (SELECT COUNT(*) FROM case_todos WHERE case_id = '01JTE2E0000000000000006410') AS remaining_todos_410,
  (SELECT COUNT(*) FROM case_todo_events WHERE case_id = '01JTE2E0000000000000006410') AS remaining_todo_events_410,
  (SELECT COUNT(*) FROM clients WHERE substr(name, 1, 16) = '[E2E_CLIENT_192]') AS remaining_clients_192,
  (SELECT COUNT(*) FROM clients WHERE id = '01JTE2E0000000000000002412' OR substr(name, 1, 16) = '[E2E_CLIENT_412]') AS remaining_clients_412,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id = '01JTE2E0000000000000000192' OR target_id = '01JTE2E0000000000000002412') AS remaining_audits,
  (SELECT COUNT(*) FROM users WHERE id = '01JTE2E0000000000000000192') AS remaining_users,
  (SELECT COUNT(*) FROM sessions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id = '01JTE2E0000000000000000192') AS remaining_assignments,
  (SELECT COUNT(*) FROM read_positions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_read_positions,
  (SELECT COUNT(*) FROM message_reactions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_reactions,
  (SELECT COUNT(*) FROM client_api_rate_limits WHERE user_id = '01JTE2E0000000000000000192') AS remaining_rate_limits;
