-- #151（151-b）E2E専用（e2e/case-archive.spec.ts）。架空の部署1件・社員2人・取引先1件と、進行中の案件1件を入れる。
--   e2euser_case151_owner：担当部署のオーナー（案件の参加者。アーカイブする人）
--   e2euser_case151_member：案件の参加者（別のブラウザで、アーカイブの通知を受ける人）
-- パスワードのハッシュは、既存の架空ログインfixture（e2euser_login_001）の行から参照して、ここに値を書かない。
-- 識別子：社員ID e2euser_case151_、部署名 [E2E_TEST]部署151B、取引先名 テスト商事保管 [E2E_TEST]（コード QAR）、件名に [E2E_TEST]。
-- 案件番号・案件専用チャンネルの名前は QAR で始める。case-archive-cleanup.sql でこの識別子だけを消す。
-- 案件の状態を変える E2E のため、毎回この seed で作り直す。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES (
  '01JTE2E00000000000W0002151', '[E2E_TEST]部署151B', '[e2e_test]部署151b', 1,
  '2026-12-15T00:00:00.000Z', '', 1, '2026-12-15T00:00:00.000Z'
);

INSERT INTO clients (id, code, name, name_normalized, is_active, version, created_at, updated_at)
VALUES (
  '01JTE2E00000000000W0003151', 'QAR', 'テスト商事保管 [E2E_TEST]', 'テスト商事保管 [e2e_test]', 1, 1,
  '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z'
);

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000W0005151', 'e2euser_case151_owner', 'e2euser_case151_owner',
  'E2E案件保管のオーナー', 'テスト本名案件保管オーナー',
  'e2euser_case151_owner@example.com', 'e2euser_case151_owner@example.com',
  '01JTE2E00000000000W0002151', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000W0006151', 'e2euser_case151_member', 'e2euser_case151_member',
  'E2E案件保管の参加者', 'テスト本名案件保管参加者',
  'e2euser_case151_member@example.com', 'e2euser_case151_member@example.com',
  '01JTE2E00000000000W0002151', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id, assigned_at)
VALUES ('01JTE2E00000000000W0007151', '01JTE2E00000000000W0005151', 'role_owner', 'department', '01JTE2E00000000000W0002151', '2026-12-15T00:00:00.000Z');

INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E00000000000W0010151', 'channel', '2026-12-15T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by
) VALUES (
  '01JTE2E00000000000W0010151', NULL, 'QAR-261215-0001', 'case:qar-261215-0001', '', 'private', 'case',
  '01JTE2E00000000000W0005151', 1, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z', NULL, NULL
);

INSERT INTO cases (
  id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date,
  status, created_by, approved_by, version, created_at, updated_at
) VALUES (
  '01JTE2E00000000000W0011151', 'QAR-261215-0001', '01JTE2E00000000000W0003151', '01JTE2E00000000000W0003151',
  '01JTE2E00000000000W0010151', '01JTE2E00000000000W0012151', '[E2E_TEST] アーカイブの確認', '[E2E_TEST]アーカイブの確認の案件の説明',
  NULL, 'active', '01JTE2E00000000000W0005151', '01JTE2E00000000000W0005151', 1,
  '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z'
);

INSERT INTO case_departments (case_id, department_id)
VALUES ('01JTE2E00000000000W0011151', '01JTE2E00000000000W0002151');

INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES
  ('01JTE2E00000000000W0010151', '01JTE2E00000000000W0005151', '2026-12-15T00:00:00.000Z'),
  ('01JTE2E00000000000W0010151', '01JTE2E00000000000W0006151', '2026-12-15T00:00:01.000Z');

-- 対照の案件（アーカイブしない。参加者の一覧に残ることで、一覧が読み込まれた後に対象だけが無いことを確かめる）
INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E00000000000W0013151', 'channel', '2026-12-15T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by
) VALUES (
  '01JTE2E00000000000W0013151', NULL, 'QAR-261215-0002', 'case:qar-261215-0002', '', 'private', 'case',
  '01JTE2E00000000000W0005151', 1, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z', NULL, NULL
);

INSERT INTO cases (
  id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date,
  status, created_by, approved_by, version, created_at, updated_at
) VALUES (
  '01JTE2E00000000000W0014151', 'QAR-261215-0002', '01JTE2E00000000000W0003151', '01JTE2E00000000000W0003151',
  '01JTE2E00000000000W0013151', '01JTE2E00000000000W0015151', '[E2E_TEST] アーカイブしない対照', '[E2E_TEST]アーカイブしない対照の案件の説明',
  NULL, 'active', '01JTE2E00000000000W0005151', '01JTE2E00000000000W0005151', 1,
  '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z'
);

INSERT INTO case_departments (case_id, department_id)
VALUES ('01JTE2E00000000000W0014151', '01JTE2E00000000000W0002151');

INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES
  ('01JTE2E00000000000W0013151', '01JTE2E00000000000W0005151', '2026-12-15T00:00:00.000Z'),
  ('01JTE2E00000000000W0013151', '01JTE2E00000000000W0006151', '2026-12-15T00:00:01.000Z');
