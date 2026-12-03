-- #221 の架空の社員。パスワードのハッシュは検証用ログインの行から参照する。
INSERT OR IGNORE INTO departments (id, name, name_normalized)
VALUES ('01JTE2E2210000000000000D01', '[E2E_TEST]社員情報221', '[e2e_test]社員情報221');

WITH fixtures (id, login_id, is_active, department_id) AS (VALUES
  ('01JTE2E2210000000000000A01', 'e2euser_info_admin', 1, '01JTE2E2210000000000000D01'),
  ('01JTE2E2210000000000000A02', 'e2euser_info_target', 1, '01JTE2E2210000000000000D01'),
  ('01JTE2E2210000000000000A03', 'e2euser_info_inactive', 0, NULL),
  ('01JTE2E2210000000000000A04', 'e2euser_info_owner', 1, '01JTE2E2210000000000000D01')
)
INSERT OR IGNORE INTO users (
  id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized,
  extension, job_title, password_hash, must_change_password, is_active, department_id, deactivated_at
)
SELECT f.id, f.login_id, f.login_id, f.login_id, 'テスト本名', f.login_id || '@example.com',
  f.login_id || '@example.com', '345-678', '変更前の役職', u.password_hash, 0, f.is_active,
  f.department_id, CASE WHEN f.is_active = 0 THEN '2026-12-04T00:00:00.000Z' END
FROM fixtures f CROSS JOIN users u WHERE u.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id)
VALUES
  ('01JTE2E2210000000000000R01', '01JTE2E2210000000000000A01', 'role_global_admin', 'company', NULL),
  ('01JTE2E2210000000000000R02', '01JTE2E2210000000000000A04', 'role_owner', 'department', '01JTE2E2210000000000000D01')
ON CONFLICT (id) DO NOTHING;
