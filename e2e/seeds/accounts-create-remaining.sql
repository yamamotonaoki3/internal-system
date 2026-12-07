-- #464: アカウント発行のシードと発行結果が残っていないことを確かめる。
SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_account!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE name = '[E2E_TEST]アカウント発行部') AS remaining_departments;
