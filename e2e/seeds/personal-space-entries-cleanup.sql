-- #436 の専用の利用者または部屋に属する行のみを消す。
DELETE FROM personal_items WHERE user_id GLOB '01JTE2E436*';
DELETE FROM personal_folders WHERE user_id GLOB '01JTE2E436*';
DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE room_id GLOB '01JTE2E436*');
DELETE FROM search_documents WHERE room_id GLOB '01JTE2E436*';
DELETE FROM notifications WHERE room_id GLOB '01JTE2E436*' OR user_id GLOB '01JTE2E436*';
DELETE FROM thread_read_positions WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E436*');
DELETE FROM read_positions WHERE room_id GLOB '01JTE2E436*' OR user_id GLOB '01JTE2E436*';
DELETE FROM message_attachments WHERE room_id GLOB '01JTE2E436*';
DELETE FROM messages WHERE room_id GLOB '01JTE2E436*' AND parent_message_id IS NOT NULL;
DELETE FROM messages WHERE room_id GLOB '01JTE2E436*';
DELETE FROM channel_members WHERE channel_id GLOB '01JTE2E436*';
DELETE FROM channels WHERE room_id GLOB '01JTE2E436*';
DELETE FROM rooms WHERE id GLOB '01JTE2E436*';
DELETE FROM audit_logs WHERE actor_id GLOB '01JTE2E436*' OR target_id GLOB '01JTE2E436*';
DELETE FROM sessions WHERE user_id GLOB '01JTE2E436*';
DELETE FROM users WHERE login_id LIKE 'e2euser!_436!_%' ESCAPE '!';
DELETE FROM departments WHERE id GLOB '01JTE2E436*';

SELECT
  (SELECT count(*) FROM personal_items WHERE user_id GLOB '01JTE2E436*') AS remaining_items,
  (SELECT count(*) FROM personal_folders WHERE user_id GLOB '01JTE2E436*') AS remaining_folders,
  (SELECT count(*) FROM search_documents WHERE room_id GLOB '01JTE2E436*') AS remaining_search,
  (SELECT count(*) FROM messages WHERE room_id GLOB '01JTE2E436*') AS remaining_messages,
  (SELECT count(*) FROM message_attachments WHERE room_id GLOB '01JTE2E436*') AS remaining_attachments,
  (SELECT count(*) FROM rooms WHERE id GLOB '01JTE2E436*') AS remaining_rooms,
  (SELECT count(*) FROM users WHERE id GLOB '01JTE2E436*') AS remaining_users,
  (SELECT count(*) FROM departments WHERE id GLOB '01JTE2E436*') AS remaining_departments;
