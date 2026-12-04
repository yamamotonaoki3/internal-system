-- #440。検証用の部署と架空の利用者だけを作る。本名は seed-file が暗号化する。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES ('01JTE2E44000000000000000D1', '[E2E_TEST]部署440', '[e2e_test]部署440', 1,
        '2026-12-04T00:00:00.000Z', '', 1, '2026-12-04T00:00:00.000Z');

-- パスワードのハッシュは既存の架空ログイン用の行から参照する。
INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT '01JTE2E44000000000000000U1', 'e2euser_status440_owner', 'e2euser_status440_owner',
       'E2Eステータス440オーナー', 'テスト本名440オーナー',
       'e2euser_status440_owner@example.com', 'e2euser_status440_owner@example.com',
       '01JTE2E44000000000000000D1', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001'
UNION ALL
SELECT '01JTE2E44000000000000000U2', 'e2euser_status440_member', 'e2euser_status440_member',
       'E2Eステータス440社員', 'テスト本名440社員',
       'e2euser_status440_member@example.com', 'e2euser_status440_member@example.com',
       '01JTE2E44000000000000000D1', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id, assigned_at)
VALUES ('01JTE2E44000000000000000R1', '01JTE2E44000000000000000U1',
        'role_owner', 'department', '01JTE2E44000000000000000D1', '2026-12-04T00:00:00.000Z');
