-- #420 の専用データ。実行後は personal-space-cleanup.sql で識別子の行を消す。
INSERT INTO departments (id, name, name_normalized)
VALUES ('01JTE2E42000000000000000D1', '[E2E_TEST] 部署420', '[e2e_test] 部署420');

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT fixture.id, fixture.login_id, fixture.login_id, fixture.login_id, fixture.login_id,
  fixture.login_id || '@example.com', fixture.login_id || '@example.com', '01JTE2E42000000000000000D1',
  seed.password_hash, 0, 1
FROM users seed CROSS JOIN (
 SELECT '01JTE2E42000000000000000A1' AS id, 'e2euser_420_a' AS login_id
 UNION ALL SELECT '01JTE2E42000000000000000A2', 'e2euser_420_b'
) fixture WHERE seed.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id)
VALUES ('01JTE2E42000000000000000S1', '01JTE2E42000000000000000A2', 'role_owner', 'department', '01JTE2E42000000000000000D1');

INSERT INTO rooms (id, kind) VALUES
  ('01JTE2E42000000000000000C1', 'channel'),
  ('01JTE2E42000000000000000C2', 'channel'),
  ('01JTE2E42000000000000000M1', 'direct');
INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose, created_by) VALUES
  ('01JTE2E42000000000000000C1', '01JTE2E42000000000000000D1', '[E2E_TEST] 整理するチャンネル', '[e2e_test] 整理するチャンネル', 'public', 'normal', '01JTE2E42000000000000000A2'),
  ('01JTE2E42000000000000000C2', NULL, 'QZX-261203-0001', 'case:qzx-261203-0001', 'private', 'case', '01JTE2E42000000000000000A2');
INSERT INTO conversations (room_id, direct_key) VALUES
  ('01JTE2E42000000000000000M1', '01JTE2E42000000000000000A1:01JTE2E42000000000000000A2');
INSERT INTO conversation_members (conversation_id, user_id) VALUES
  ('01JTE2E42000000000000000M1', '01JTE2E42000000000000000A1'),
  ('01JTE2E42000000000000000M1', '01JTE2E42000000000000000A2');

INSERT INTO clients (id, code, name, name_normalized)
VALUES ('01JTE2E42000000000000000E1', 'QZX', '[E2E_TEST] 取引先420', '[e2e_test] 取引先420');
INSERT INTO cases (id, case_number, number_client_id, client_id, channel_id, request_id, title, created_by, approved_by)
VALUES ('01JTE2E42000000000000000X1', 'QZX-261203-0001', '01JTE2E42000000000000000E1', '01JTE2E42000000000000000E1',
  '01JTE2E42000000000000000C2', '01JTE2E42000000000000000R1', '[E2E_TEST] 整理する案件', '01JTE2E42000000000000000A2', '01JTE2E42000000000000000A2');
INSERT INTO case_departments (case_id, department_id) VALUES ('01JTE2E42000000000000000X1', '01JTE2E42000000000000000D1');
INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E42000000000000000C1', '01JTE2E42000000000000000A1'),
  ('01JTE2E42000000000000000C1', '01JTE2E42000000000000000A2'),
  ('01JTE2E42000000000000000C2', '01JTE2E42000000000000000A1'),
  ('01JTE2E42000000000000000C2', '01JTE2E42000000000000000A2');
