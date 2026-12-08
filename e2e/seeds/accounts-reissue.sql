-- #127 の架空データ。テスト用のパスワードハッシュは共通のログインfixtureから参照する。
INSERT INTO departments (id, name, name_normalized, is_active, created_at)
VALUES ('01JTE2E1270000000000000D01', '[E2E_TEST]127部署', '[e2e_test]127部署', 1, '2026-12-08T00:00:00.000Z');

INSERT INTO rooms (id, kind, created_at) VALUES
  ('01JTE2E1270000000000000C01', 'channel', '2026-12-08T00:00:00.000Z'),
  ('01JTE2E1270000000000000C02', 'channel', '2026-12-08T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility,
  purpose, version, created_at, updated_at
) VALUES
  ('01JTE2E1270000000000000C01', '01JTE2E1270000000000000D01',
   '[E2E_TEST]127部署', '[e2e_test]127部署', '', 'public', 'department', 1,
   '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z'),
  ('01JTE2E1270000000000000C02', '01JTE2E1270000000000000D01',
   '[E2E_TEST]127部署のお知らせ', '[e2e_test]127部署のお知らせ', '', 'public', 'announcement', 1,
   '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z');

WITH employees(id, login_id, display_name) AS (
  VALUES
    ('01JTE2E1270000000000000A01', 'e2euser_reissue_admin', 'testuser_reissue_admin'),
    ('01JTE2E1270000000000000A02', 'e2euser_reissue_target', 'testuser_reissue_target')
)
INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized,
  password_hash, must_change_password, is_active, department_id
)
SELECT employees.id, employees.login_id, employees.login_id, employees.display_name,
  employees.display_name, employees.login_id || '@example.com', employees.login_id || '@example.com',
  fixture.password_hash, 0, 1, '01JTE2E1270000000000000D01'
FROM employees CROSS JOIN users fixture
WHERE fixture.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id, assigned_at)
VALUES
  ('01JTE2E1270000000000000R01', '01JTE2E1270000000000000A01', 'role_global_admin', 'company', NULL, '2026-12-08T00:00:00.000Z'),
  ('01JTE2E1270000000000000R02', '01JTE2E1270000000000000A02', 'role_member', 'company', NULL, '2026-12-08T00:00:00.000Z');
