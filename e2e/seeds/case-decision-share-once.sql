-- #564 E2E専用（e2e/case-decision-share-once.spec.ts）。架空の部署1件・社員1人・取引先1件と、進行中の案件1件を入れる。
--   e2euser_case564_sharer：案件の参加者（決定共有の要求を API で送る担当）
-- パスワードのハッシュは、既存の架空ログインfixture（e2euser_login_001）の行から参照して、ここに値を書かない。
-- 本名は架空の平文で入れる（test 環境の seed-file が、e2euser_ の平文の本名を各利用者のIDで暗号化する）。
-- 識別子：社員ID e2euser_case564_、部署名 [E2E_TEST]部署564、取引先名 テスト商事一操作一件 [E2E_TEST]（コード QDU。既存の E2E のシードと重ならない）、
-- 件名・説明に [E2E_TEST] を付ける。案件番号・案件専用チャンネルの名前は QDU で始める。
-- case-decision-share-once-cleanup.sql は、ここで入れた固定の ID（部署・取引先・社員・部屋・案件）を参照する行だけを消す。
-- 役割（オーナー・全体管理者）は付けない。この E2E の利用者は、ほかの spec と共有しない。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES (
  '01JTE2E00000000000S0002564', '[E2E_TEST]部署564', '[e2e_test]部署564', 1,
  '2026-12-23T00:00:00.000Z', '', 1, '2026-12-23T00:00:00.000Z'
);

INSERT INTO clients (id, code, name, name_normalized, is_active, version, created_at, updated_at)
VALUES (
  '01JTE2E00000000000S0003564', 'QDU', 'テスト商事一操作一件 [E2E_TEST]', 'テスト商事一操作一件 [e2e_test]', 1, 1,
  '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'
);

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000S0005564', 'e2euser_case564_sharer', 'e2euser_case564_sharer',
  'E2E一操作一件の担当', 'テスト本名一操作一件担当',
  'e2euser_case564_sharer@example.com', 'e2euser_case564_sharer@example.com',
  '01JTE2E00000000000S0002564', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E00000000000S0010564', 'channel', '2026-12-23T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by
) VALUES (
  '01JTE2E00000000000S0010564', NULL, 'QDU-261223-0001', 'case:qdu-261223-0001', '', 'private', 'case',
  '01JTE2E00000000000S0005564', 1, '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z', NULL, NULL
);

INSERT INTO cases (
  id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date,
  status, created_by, approved_by, version, created_at, updated_at
) VALUES (
  '01JTE2E00000000000S0011564', 'QDU-261223-0001', '01JTE2E00000000000S0003564', '01JTE2E00000000000S0003564',
  '01JTE2E00000000000S0010564', '01JTE2E00000000000S0012564', '[E2E_TEST]564空調更新の案件', '[E2E_TEST]同じ操作の共有を1件にする案件',
  NULL, 'active', '01JTE2E00000000000S0005564', '01JTE2E00000000000S0005564', 1,
  '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z'
);

INSERT INTO case_departments (case_id, department_id)
VALUES ('01JTE2E00000000000S0011564', '01JTE2E00000000000S0002564');

INSERT INTO channel_members (channel_id, user_id, joined_at)
VALUES ('01JTE2E00000000000S0010564', '01JTE2E00000000000S0005564', '2026-12-23T00:00:00.000Z');
