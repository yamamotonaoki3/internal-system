-- #440。検証用の利用者・部署の識別子で絞り、外部キーを参照する行を先に消す。
DELETE FROM audit_logs
WHERE actor_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2')
   OR target_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2');

DELETE FROM sessions WHERE user_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2');
DELETE FROM user_role_assignments WHERE id = '01JTE2E44000000000000000R1';

UPDATE users SET status_updated_by = NULL
WHERE login_id IN ('e2euser_status440_owner', 'e2euser_status440_member');
DELETE FROM users WHERE login_id IN ('e2euser_status440_owner', 'e2euser_status440_member');
DELETE FROM departments WHERE id = '01JTE2E44000000000000000D1' AND name = '[E2E_TEST]部署440';

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_status440!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE name = '[E2E_TEST]部署440') AS remaining_departments,
  (SELECT COUNT(*) FROM sessions WHERE user_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2')) AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE id = '01JTE2E44000000000000000R1') AS remaining_roles,
  (SELECT COUNT(*) FROM audit_logs
   WHERE actor_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2')
      OR target_id IN ('01JTE2E44000000000000000A1', '01JTE2E44000000000000000A2')) AS remaining_audits;
