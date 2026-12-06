-- #463 の接頭辞に一致する架空の社員とシードで作成した部署だけを削除する。
DELETE FROM audit_logs WHERE actor_id IN (
  SELECT id FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!'
) OR target_id IN (
  SELECT id FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!'
);
DELETE FROM sessions WHERE user_id IN (
  SELECT id FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!'
);
DELETE FROM user_role_assignments WHERE user_id IN (
  SELECT id FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!'
);
DELETE FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!';
DELETE FROM departments WHERE id IN ('01JTE2E4630000000000000D01', '01JTE2E4630000000000000D02');

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_acsrch!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id IN ('01JTE2E4630000000000000D01', '01JTE2E4630000000000000D02')) AS remaining_departments,
  (SELECT COUNT(*) FROM user_role_assignments WHERE id = '01JTE2E4630000000000000R01') AS remaining_assignments,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id = '01JTE2E4630000000000000A01') AS remaining_audits,
  (SELECT COUNT(*) FROM sessions WHERE user_id = '01JTE2E4630000000000000A01') AS remaining_sessions;
