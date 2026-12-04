-- #141 の E2E でだけ使う、架空の部署と社員。パスワードはログイン用のフィクスチャと同じハッシュを使う。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES ('01JTE2E1410000000000000D01', '[E2E_TEST]アバター部署', '[e2e_test]アバター部署', 1,
        '2026-12-04T00:00:00.000Z', '', 1, '2026-12-04T00:00:00.000Z');

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT employee.id, employee.login, employee.login, employee.display_name, employee.display_name,
       employee.login || '@example.com', employee.login || '@example.com',
       '01JTE2E1410000000000000D01', login_user.password_hash, 0, 1
FROM (
  SELECT '01JTE2E1410000000000000A01' AS id, 'e2euser_avatar_a' AS login, '画像試験の社員A' AS display_name
  UNION ALL
  SELECT '01JTE2E1410000000000000B01', 'e2euser_avatar_b', '画像試験の社員B'
) AS employee
CROSS JOIN users AS login_user
WHERE login_user.login_id = 'e2euser_login_001';
