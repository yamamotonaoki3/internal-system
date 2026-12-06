-- #463 の架空の部署と社員。パスワードのハッシュは検証用のログインデータを参照する。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E4630000000000000D01', '[E2E_TEST]463検索第一部署', '[e2e_test]463検索第一部署', 1),
  ('01JTE2E4630000000000000D02', '[E2E_TEST]463検索第二部署', '[e2e_test]463検索第二部署', 1);

WITH fixtures (id, login_id, display_name, is_active, department_id, email) AS (VALUES
  ('01JTE2E4630000000000000A01', 'e2euser_acsrch_admin', 'テスト一覧管理者', 1,
    '01JTE2E4630000000000000D01', 'e2euser_acsrch_admin@example.com'),
  ('01JTE2E4630000000000000A02', 'e2euser_acsrch_assigned', 'テスト検索対象所属あり', 1,
    '01JTE2E4630000000000000D01', 'e2euser_acsrch_assigned@example.com'),
  ('01JTE2E4630000000000000A03', 'e2euser_acsrch_second', 'テスト検索対象第二部署', 1,
    '01JTE2E4630000000000000D02', 'e2euser_acsrch_second@example.com'),
  ('01JTE2E4630000000000000A04', 'e2euser_acsrch_independent', 'テスト検索対象所属なし', 1,
    NULL, 'e2euser_acsrch_independent@example.com'),
  ('01JTE2E4630000000000000A05', 'e2euser_acsrch_inactive', 'テスト検索対象無効', 0,
    NULL, 'e2euser_acsrch_inactive@example.com'),
  ('01JTE2E4630000000000000A06', 'e2euser_acsrch_long', 'テスト長いアドレス', 1,
    '01JTE2E4630000000000000D02', 'testuser463longemailabcdefghijklmnopqrstuvwabcdefghijklmnop@example.com')
)
INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized,
  password_hash, must_change_password, is_active, department_id, deactivated_at
)
SELECT f.id, f.login_id, f.login_id, f.display_name, 'テスト本名463', f.email, f.email,
  s.password_hash, 0, f.is_active, f.department_id,
  CASE WHEN f.is_active = 0 THEN '2026-12-06T00:00:00.000Z' END
FROM fixtures f CROSS JOIN users s WHERE s.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id)
VALUES ('01JTE2E4630000000000000R01', '01JTE2E4630000000000000A01', 'role_global_admin', 'company', NULL);
