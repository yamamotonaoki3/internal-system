-- #154-a E2E の架空データ。認証には既存の E2E ログイン用のハッシュを使う。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E0000000000000015401', '[E2E_TEST]部署154a無効', '[e2e_test]部署154a無効', 0),
  ('01JTE2E0000000000000015402', '[E2E_TEST]部署154a有効', '[e2e_test]部署154a有効', 1);

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E0000000000000015403', 'e2euser_154a_admin', 'e2euser_154a_admin', 'e2euser_154a_admin', 'e2euser_154a_admin',
  'e2euser_154a_admin@example.com', 'e2euser_154a_admin@example.com', '01JTE2E0000000000000015402', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id)
VALUES ('01JTE2E0000000000000015404', '01JTE2E0000000000000015403', 'role_global_admin', 'company', NULL);

INSERT INTO rooms (id, kind) VALUES
  ('01JTE2E0000000000000015405', 'channel'),
  ('01JTE2E0000000000000015406', 'channel');

INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose) VALUES
  ('01JTE2E0000000000000015405', '01JTE2E0000000000000015401', 'E2E_TEST_154a_専用', 'e2e_test_154a_専用', 'public', 'department'),
  ('01JTE2E0000000000000015406', '01JTE2E0000000000000015401', 'E2E_TEST_154a_お知らせ', 'e2e_test_154a_お知らせ', 'public', 'announcement');

INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E0000000000000015405', '01JTE2E0000000000000015403'),
  ('01JTE2E0000000000000015406', '01JTE2E0000000000000015403');

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body) VALUES
  ('01JTE2E0000000000000015407', '01JTE2E0000000000000015405', '01JTE2E0000000000000015403', 'e2euser_154a_admin', '[E2E_TEST] 154a 専用の本文'),
  ('01JTE2E0000000000000015408', '01JTE2E0000000000000015406', '01JTE2E0000000000000015403', 'e2euser_154a_admin', '[E2E_TEST] 154a お知らせの本文');
