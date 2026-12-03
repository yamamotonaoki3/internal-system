-- #418 S-32 専用。共通の login fixture は変更せず、その架空パスワードのハッシュだけを参照する。
-- 専用識別子は 01JTE2E418・e2euser_418_。channel-folders-cleanup.sql と必ず組で使う。
-- 全体管理者は一意なので、この spec の beforeAll〜afterAll の間だけ存在させる。
INSERT INTO departments (id, name, name_normalized, is_active, description, version, created_at, updated_at)
VALUES
  ('01JTE2E4180000000000000D01', '[E2E_TEST] 部署418', '[e2e_test] 部署418', 1, '[E2E_TEST]', 1, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000D02', '[E2E_TEST] 無効部署418', '[e2e_test] 無効部署418', 0, '[E2E_TEST]', 1, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z');

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E4180000000000000A01', 'e2euser_418_owner', 'e2euser_418_owner', 'testuser_001', 'testuser_418_owner',
       'e2euser_418_owner@example.com', 'e2euser_418_owner@example.com', '01JTE2E4180000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E4180000000000000A02', 'e2euser_418_member', 'e2euser_418_member', 'testuser_002', 'testuser_418_member',
       'e2euser_418_member@example.com', 'e2euser_418_member@example.com', '01JTE2E4180000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E4180000000000000A03', 'e2euser_418_admin', 'e2euser_418_admin', 'testuser_418_admin', 'testuser_418_admin',
       'e2euser_418_admin@example.com', 'e2euser_418_admin@example.com', '01JTE2E4180000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id, assigned_at)
VALUES
  ('01JTE2E4180000000000000S01', '01JTE2E4180000000000000A01', 'role_owner', 'department', '01JTE2E4180000000000000D01', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000S02', '01JTE2E4180000000000000A03', 'role_global_admin', 'company', NULL, '2026-12-03T00:00:00.000Z');

INSERT INTO rooms (id, kind, created_at)
VALUES
  ('01JTE2E4180000000000000C01', 'channel', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000C02', 'channel', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000C03', 'channel', '2026-12-03T00:00:00.000Z');
INSERT INTO channels (room_id, department_id, name, name_normalized, description, visibility, purpose, created_by, version, created_at, updated_at)
VALUES
  ('01JTE2E4180000000000000C01', '01JTE2E4180000000000000D01', 'E2E_TEST_418_private', 'e2e_test_418_private', '[E2E_TEST] 管理者は未参加', 'private', 'normal', '01JTE2E4180000000000000A01', 1, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000C02', '01JTE2E4180000000000000D01', 'E2E_TEST_418_public', 'e2e_test_418_public', '[E2E_TEST]', 'public', 'normal', '01JTE2E4180000000000000A01', 1, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z'),
  ('01JTE2E4180000000000000C03', '01JTE2E4180000000000000D01', '[E2E_TEST] 部署418のお知らせ', '[e2e_test] 部署418のお知らせ', '[E2E_TEST]', 'public', 'announcement', NULL, 1, '2026-12-03T00:00:00.000Z', '2026-12-03T00:00:00.000Z');
INSERT INTO channel_members (channel_id, user_id, joined_at)
VALUES ('01JTE2E4180000000000000C01', '01JTE2E4180000000000000A02', '2026-12-03T00:00:00.000Z');
