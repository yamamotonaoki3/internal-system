-- #420 の識別子に限って消す。登録とフォルダから順に外部キーを外す。
DELETE FROM personal_items WHERE user_id GLOB '01JTE2E420*';
DELETE FROM personal_folders WHERE user_id GLOB '01JTE2E420*';
DELETE FROM notifications WHERE user_id GLOB '01JTE2E420*' OR room_id GLOB '01JTE2E420*';
DELETE FROM read_positions WHERE user_id GLOB '01JTE2E420*' OR room_id GLOB '01JTE2E420*';
DELETE FROM channel_archive_events WHERE channel_id GLOB '01JTE2E420*';
DELETE FROM case_departments WHERE case_id GLOB '01JTE2E420*';
DELETE FROM cases WHERE id GLOB '01JTE2E420*';
DELETE FROM channel_members WHERE user_id GLOB '01JTE2E420*' OR channel_id GLOB '01JTE2E420*';
DELETE FROM conversation_members WHERE user_id GLOB '01JTE2E420*' OR conversation_id GLOB '01JTE2E420*';
DELETE FROM conversations WHERE room_id GLOB '01JTE2E420*';
DELETE FROM channels WHERE room_id GLOB '01JTE2E420*';
DELETE FROM rooms WHERE id GLOB '01JTE2E420*';
DELETE FROM clients WHERE id GLOB '01JTE2E420*';
DELETE FROM audit_logs WHERE actor_id GLOB '01JTE2E420*' OR target_id GLOB '01JTE2E420*';
DELETE FROM sessions WHERE user_id GLOB '01JTE2E420*';
DELETE FROM user_role_assignments WHERE user_id GLOB '01JTE2E420*';
DELETE FROM users WHERE login_id LIKE 'e2euser!_420!_%' ESCAPE '!';
DELETE FROM departments WHERE id GLOB '01JTE2E420*';

SELECT
  (SELECT count(*) FROM personal_items WHERE user_id GLOB '01JTE2E420*') AS remaining_items,
  (SELECT count(*) FROM personal_folders WHERE user_id GLOB '01JTE2E420*') AS remaining_folders,
  (SELECT count(*) FROM channel_archive_events WHERE channel_id GLOB '01JTE2E420*') AS remaining_archive_events,
  (SELECT count(*) FROM users WHERE id GLOB '01JTE2E420*') AS remaining_users,
  (SELECT count(*) FROM departments WHERE id GLOB '01JTE2E420*') AS remaining_departments,
  (SELECT count(*) FROM clients WHERE id GLOB '01JTE2E420*') AS remaining_clients,
  (SELECT count(*) FROM cases WHERE id GLOB '01JTE2E420*') AS remaining_cases,
  (SELECT count(*) FROM rooms WHERE id GLOB '01JTE2E420*') AS remaining_rooms;
