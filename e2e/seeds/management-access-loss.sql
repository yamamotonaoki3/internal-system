-- #506 S-32 の資格喪失の E2E 専用。共通の login fixture は変更せず、その架空パスワードのハッシュだけを参照する。
-- 専用識別子は 01JTE2E506・e2euser_506_。management-access-loss-cleanup.sql と必ず組で使う。
INSERT INTO departments (id, name, name_normalized, is_active, description, version, created_at, updated_at)
VALUES
  ('01JTE2E5060000000000000D01', '[E2E_TEST] 部署506', '[e2e_test] 部署506', 1, '[E2E_TEST]', 1, '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z');

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E5060000000000000A01', 'e2euser_506_owner', 'e2euser_506_owner', 'testuser_506_owner', 'testuser_506_owner',
       'e2euser_506_owner@example.com', 'e2euser_506_owner@example.com', '01JTE2E5060000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id, assigned_at)
VALUES
  ('01JTE2E5060000000000000S01', '01JTE2E5060000000000000A01', 'role_owner', 'department', '01JTE2E5060000000000000D01', '2026-12-14T00:00:00.000Z');

-- S-11 の資格喪失（506-b）：オーナーが審査できる申請を 1 件（申請者は同じ部署の架空の社員）
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E5060000000000000A02', 'e2euser_506_member', 'e2euser_506_member', 'testuser_506_member', 'testuser_506_member',
       'e2euser_506_member@example.com', 'e2euser_506_member@example.com', '01JTE2E5060000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO channel_creation_requests (id, department_id, name, name_normalized, description, visibility, requested_by)
VALUES
  ('01JTE2E5060000000000000R01', '01JTE2E5060000000000000D01', 'E2E_TEST_506申請', 'e2e_test_506申請', '[E2E_TEST]', 'public', '01JTE2E5060000000000000A02');

INSERT INTO channel_folders (id, department_id, name, name_key, sort_order, version, created_by, created_at, updated_at)
VALUES
  ('01JTE2E5060000000000000F01', '01JTE2E5060000000000000D01', '[E2E_TEST] 喪失前のフォルダ', '[e2e_test] 喪失前のフォルダ', 1, 1, '01JTE2E5060000000000000A01', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z');
