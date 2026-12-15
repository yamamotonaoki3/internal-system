-- #506 専用識別子だけを消す。共有の利用者・会社設定・ロール定義は残す。
DELETE FROM channel_folders
WHERE id GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*';
DELETE FROM channel_creation_requests
WHERE requested_by GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*';
DELETE FROM audit_logs
WHERE actor_id GLOB '01JTE2E506*' OR target_id GLOB '01JTE2E506*';
DELETE FROM sessions WHERE user_id GLOB '01JTE2E506*';
DELETE FROM user_role_assignments
WHERE user_id GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*';
DELETE FROM users WHERE login_id LIKE 'e2euser!_506!_%' ESCAPE '!';
DELETE FROM departments WHERE id GLOB '01JTE2E506*';

-- spec が各列の結果の存在と 0 を beforeAll・afterAll で照合する。
SELECT
  (SELECT COUNT(*) FROM channel_creation_requests WHERE requested_by GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*') AS remaining_requests,
  (SELECT COUNT(*) FROM channel_folders WHERE id GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*') AS remaining_folders,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id GLOB '01JTE2E506*' OR target_id GLOB '01JTE2E506*') AS remaining_audits,
  (SELECT COUNT(*) FROM sessions WHERE user_id GLOB '01JTE2E506*') AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id GLOB '01JTE2E506*' OR department_id GLOB '01JTE2E506*') AS remaining_assignments,
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_506!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id GLOB '01JTE2E506*') AS remaining_departments;
