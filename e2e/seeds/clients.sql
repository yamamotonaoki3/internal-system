-- #192 E2E専用。既存の架空ログインfixtureのテスト用ハッシュをDB内で参照し、値を表示しない。
-- 本名は架空の平文で入れる（test 環境の seed-file が、e2euser_ の平文の本名を各利用者のIDで暗号化する）。
-- 会社設定・初期ロール定義は変えない。clients-cleanup.sqlでこのIDだけを後始末する。
INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E0000000000000000192', 'e2euser_client_admin',
  'e2euser_client_admin', 'testuser_client_admin', 'テスト本名取引先管理者',
  'e2euser_client_admin@example.com', 'e2euser_client_admin@example.com',
  password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (
  id, user_id, role_id, scope_type, department_id, assigned_at
) VALUES (
  '01JTE2E0000000000000001192', '01JTE2E0000000000000000192',
  'role_global_admin', 'company', NULL, '2026-11-07T00:00:00.000Z'
);

-- #412：空白の無い上限 50 文字の名前。clients-cleanup.sql と組で使う。
INSERT INTO clients (id, code, name, name_normalized, is_active, version)
VALUES (
  '01JTE2E0000000000000002412', 'EWR',
  '[E2E_CLIENT_412]WWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWWW',
  '[e2e_client_412]wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww', 1, 1
);

-- #410：未使用と、案件が参照している取引先。clients-cleanup.sql の専用IDと組で使う。
INSERT INTO clients (id, code, name, name_normalized, is_active, version)
VALUES
  ('01JTE2E0000000000000003410', 'ECT', '[E2E_CLIENT_410]testclient_free', '[e2e_client_410]testclient_free', 1, 1),
  ('01JTE2E0000000000000004410', 'ECU', '[E2E_CLIENT_410]testclient_used', '[e2e_client_410]testclient_used', 1, 1);
INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E0000000000000005410', 'channel', '2026-12-02T00:00:00.000Z');
INSERT INTO channels (room_id, department_id, name, name_normalized, description, visibility, purpose, created_by, version, created_at, updated_at)
VALUES ('01JTE2E0000000000000005410', NULL, 'ECU-261202-0001', 'case:ecu-261202-0001', '[E2E_CLIENT_410]', 'private', 'case', '01JTE2E0000000000000000192', 1, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
INSERT INTO cases (id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date, status, created_by, approved_by, version, created_at, updated_at)
VALUES ('01JTE2E0000000000000006410', 'ECU-261202-0001', '01JTE2E0000000000000004410', '01JTE2E0000000000000004410', '01JTE2E0000000000000005410', '01JTE2E0000000000000007410', '[E2E_CLIENT_410]testcase_used', '', NULL, 'active', '01JTE2E0000000000000000192', '01JTE2E0000000000000000192', 1, '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z');
INSERT INTO case_number_sequences (client_id, year, last_number)
VALUES ('01JTE2E0000000000000004410', 2026, 1);
