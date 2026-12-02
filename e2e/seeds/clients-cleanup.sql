-- #192 E2E専用IDと名前接頭辞だけを後始末する。既存setup/login/role定義は残す。
-- #237：部屋を開くと既読位置（read_positions）の行ができ、利用者・部屋を外部キーで指すため、利用者・部屋より先に消す。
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
  (SELECT COUNT(*) FROM clients WHERE substr(name, 1, 16) = '[E2E_CLIENT_192]') AS remaining_clients_192,
  (SELECT COUNT(*) FROM clients WHERE id = '01JTE2E0000000000000002412' OR substr(name, 1, 16) = '[E2E_CLIENT_412]') AS remaining_clients_412,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id = '01JTE2E0000000000000000192' OR target_id = '01JTE2E0000000000000002412') AS remaining_audits,
  (SELECT COUNT(*) FROM users WHERE id = '01JTE2E0000000000000000192') AS remaining_users,
  (SELECT COUNT(*) FROM sessions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id = '01JTE2E0000000000000000192') AS remaining_assignments,
  (SELECT COUNT(*) FROM read_positions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_read_positions,
  (SELECT COUNT(*) FROM message_reactions WHERE user_id = '01JTE2E0000000000000000192') AS remaining_reactions,
  (SELECT COUNT(*) FROM client_api_rate_limits WHERE user_id = '01JTE2E0000000000000000192') AS remaining_rate_limits;
