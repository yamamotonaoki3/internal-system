-- #418 専用識別子だけを消す。共有の利用者・会社設定・ロール定義・全社連絡は残す。
-- folder_items → folders → 参加・既読等 → channels → rooms → 監査・セッション・ロール → users → departments。
DELETE FROM channel_folder_items
WHERE channel_id GLOB '01JTE2E418*'
   OR folder_id IN (SELECT id FROM channel_folders WHERE created_by GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*');
DELETE FROM channel_folders
WHERE created_by GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*';
DELETE FROM read_positions
WHERE user_id GLOB '01JTE2E418*' OR room_id GLOB '01JTE2E418*';
DELETE FROM notifications
WHERE user_id GLOB '01JTE2E418*' OR room_id GLOB '01JTE2E418*';
DELETE FROM channel_members
WHERE user_id GLOB '01JTE2E418*' OR channel_id GLOB '01JTE2E418*';
DELETE FROM channels WHERE room_id GLOB '01JTE2E418*';
DELETE FROM rooms WHERE id GLOB '01JTE2E418*';
DELETE FROM audit_logs
WHERE actor_id GLOB '01JTE2E418*' OR target_id GLOB '01JTE2E418*';
DELETE FROM sessions WHERE user_id GLOB '01JTE2E418*';
DELETE FROM user_role_assignments
WHERE user_id GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*';
DELETE FROM users WHERE login_id LIKE 'e2euser!_418!_%' ESCAPE '!';
DELETE FROM departments WHERE id GLOB '01JTE2E418*';

-- spec が各列の結果の存在と 0 を beforeAll・E2E04・afterAll で照合する。
SELECT
  (SELECT COUNT(*) FROM channel_folder_items WHERE channel_id GLOB '01JTE2E418*'
     OR folder_id IN (SELECT id FROM channel_folders WHERE created_by GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*')) AS remaining_folder_items,
  (SELECT COUNT(*) FROM channel_folders WHERE created_by GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*') AS remaining_folders,
  (SELECT COUNT(*) FROM channels WHERE room_id GLOB '01JTE2E418*') AS remaining_channels,
  (SELECT COUNT(*) FROM rooms WHERE id GLOB '01JTE2E418*') AS remaining_rooms,
  (SELECT COUNT(*) FROM channel_members WHERE user_id GLOB '01JTE2E418*' OR channel_id GLOB '01JTE2E418*') AS remaining_memberships,
  (SELECT COUNT(*) FROM read_positions WHERE user_id GLOB '01JTE2E418*' OR room_id GLOB '01JTE2E418*') AS remaining_read_positions,
  (SELECT COUNT(*) FROM notifications WHERE user_id GLOB '01JTE2E418*' OR room_id GLOB '01JTE2E418*') AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id GLOB '01JTE2E418*' OR target_id GLOB '01JTE2E418*') AS remaining_audits,
  (SELECT COUNT(*) FROM sessions WHERE user_id GLOB '01JTE2E418*') AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id GLOB '01JTE2E418*' OR department_id GLOB '01JTE2E418*') AS remaining_assignments,
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_418!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id GLOB '01JTE2E418*') AS remaining_departments;
