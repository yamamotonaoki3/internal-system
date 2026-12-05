-- #240 の固定 ID の接頭辞だけを対象にし、各表の残数が 0 であることを spec で確かめる。
DELETE FROM read_positions WHERE room_id LIKE '01JTE2E240%' OR user_id LIKE '01JTE2E240%';
DELETE FROM notifications WHERE room_id LIKE '01JTE2E240%' OR user_id LIKE '01JTE2E240%';
DELETE FROM messages WHERE room_id LIKE '01JTE2E240%';
DELETE FROM channel_members WHERE channel_id LIKE '01JTE2E240%';
DELETE FROM conversation_members WHERE conversation_id LIKE '01JTE2E240%';
DELETE FROM channels WHERE room_id LIKE '01JTE2E240%';
DELETE FROM conversations WHERE room_id LIKE '01JTE2E240%';
DELETE FROM rooms WHERE id LIKE '01JTE2E240%';
DELETE FROM sessions WHERE user_id LIKE '01JTE2E240%';
DELETE FROM audit_logs WHERE actor_id LIKE '01JTE2E240%' OR target_id LIKE '01JTE2E240%';
DELETE FROM user_role_assignments WHERE user_id LIKE '01JTE2E240%';
DELETE FROM users WHERE id LIKE '01JTE2E240%' AND login_id LIKE 'e2euser!_240!_%' ESCAPE '!';
DELETE FROM departments WHERE id = '01JTE2E2400000000000000D01';

SELECT
  (SELECT COUNT(*) FROM read_positions WHERE room_id LIKE '01JTE2E240%' OR user_id LIKE '01JTE2E240%') AS remaining_read_positions,
  (SELECT COUNT(*) FROM notifications WHERE room_id LIKE '01JTE2E240%' OR user_id LIKE '01JTE2E240%') AS remaining_notifications,
  (SELECT COUNT(*) FROM messages WHERE room_id LIKE '01JTE2E240%') AS remaining_messages,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id LIKE '01JTE2E240%') AS remaining_channel_members,
  (SELECT COUNT(*) FROM conversation_members WHERE conversation_id LIKE '01JTE2E240%') AS remaining_conversation_members,
  (SELECT COUNT(*) FROM channels WHERE room_id LIKE '01JTE2E240%') AS remaining_channels,
  (SELECT COUNT(*) FROM conversations WHERE room_id LIKE '01JTE2E240%') AS remaining_conversations,
  (SELECT COUNT(*) FROM rooms WHERE id LIKE '01JTE2E240%') AS remaining_rooms,
  (SELECT COUNT(*) FROM sessions WHERE user_id LIKE '01JTE2E240%') AS remaining_sessions,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id LIKE '01JTE2E240%' OR target_id LIKE '01JTE2E240%') AS remaining_audit_logs,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id LIKE '01JTE2E240%') AS remaining_roles,
  (SELECT COUNT(*) FROM users WHERE id LIKE '01JTE2E240%') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id = '01JTE2E2400000000000000D01') AS remaining_departments;
