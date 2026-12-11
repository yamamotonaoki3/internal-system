-- #505 E2E 専用。パスワードのハッシュは既存の架空ログイン用データから参照する。
INSERT INTO departments (id, name, name_normalized)
VALUES ('01JTE2E0000000000000050501', '[E2E_TEST]#505部署', '[e2e_test]#505部署');

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT fixtures.id, fixtures.login_id, fixtures.login_id, fixtures.login_id, fixtures.login_id,
       fixtures.login_id || '@example.com', fixtures.login_id || '@example.com', '01JTE2E0000000000000050501', users.password_hash, 0, 1
FROM users CROSS JOIN (
  SELECT '01JTE2E0000000000000050502' AS id, 'e2euser_505_admin' AS login_id
  UNION ALL SELECT '01JTE2E0000000000000050503', 'e2euser_505_a'
  UNION ALL SELECT '01JTE2E0000000000000050504', 'e2euser_505_b'
) fixtures WHERE users.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E0000000000000050505', '01JTE2E0000000000000050502', 'role_global_admin', 'company', NULL),
  ('01JTE2E0000000000000050506', '01JTE2E0000000000000050503', 'role_member', 'company', NULL),
  ('01JTE2E0000000000000050507', '01JTE2E0000000000000050504', 'role_member', 'company', NULL);

INSERT INTO rooms (id, kind) VALUES ('01JTE2E0000000000000050508', 'channel');
INSERT INTO channels (room_id, department_id, name, name_normalized, description, visibility, purpose, version)
VALUES ('01JTE2E0000000000000050508', '01JTE2E0000000000000050501', 'E2E_TEST_505_private', 'e2e_test_505_private', '[E2E_TEST]#505 非公開の部屋', 'private', 'normal', 1);

INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E0000000000000050508', '01JTE2E0000000000000050502'),
  ('01JTE2E0000000000000050508', '01JTE2E0000000000000050503'),
  ('01JTE2E0000000000000050508', '01JTE2E0000000000000050504');

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, parent_message_id) VALUES
  ('01JTE2E0000000000000050509', '01JTE2E0000000000000050508', '01JTE2E0000000000000050503', 'e2euser_505_a', '[E2E_TEST]#505 親の投稿', NULL),
  ('01JTE2E0000000000000050510', '01JTE2E0000000000000050508', '01JTE2E0000000000000050504', 'e2euser_505_b', '[E2E_TEST]#505 返信の投稿', '01JTE2E0000000000000050509');
