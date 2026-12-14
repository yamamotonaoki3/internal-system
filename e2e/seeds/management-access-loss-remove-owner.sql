-- #506 の E2E の途中で、管理画面を開いている架空のオーナーの割り当てだけを外す。
DELETE FROM user_role_assignments
WHERE id = '01JTE2E5060000000000000S01';

SELECT COUNT(*) AS remaining_owner_assignments
FROM user_role_assignments
WHERE user_id = '01JTE2E5060000000000000A01';
