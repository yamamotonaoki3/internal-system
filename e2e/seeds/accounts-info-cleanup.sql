-- #221 の検証データだけを識別子で指定し、外部キーの参照元から取り除く。
DELETE FROM audit_logs
WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!')
   OR target_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!');
DELETE FROM sessions
WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!');
DELETE FROM user_role_assignments
WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!';
DELETE FROM departments WHERE id = '01JTE2E2210000000000000D01' AND name = '[E2E_TEST]社員情報221';

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_info!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id = '01JTE2E2210000000000000D01') AS remaining_departments,
  (SELECT COUNT(*) FROM user_role_assignments WHERE id IN ('01JTE2E2210000000000000R01', '01JTE2E2210000000000000R02')) AS remaining_assignments,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id LIKE '01JTE2E2210000000000000A%' OR target_id LIKE '01JTE2E2210000000000000A%') AS remaining_audits,
  (SELECT COUNT(*) FROM sessions WHERE user_id LIKE '01JTE2E2210000000000000A%') AS remaining_sessions;
