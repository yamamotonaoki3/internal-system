-- #419専用の識別子だけで削除する。画面から作ったフォルダはcreated_by・部署IDで識別。

DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE room_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*'));

DELETE FROM channel_folder_items WHERE channel_id GLOB '01JTE2E419*' OR folder_id IN (SELECT id FROM channel_folders WHERE id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*' OR created_by GLOB '01JTE2E419*');

DELETE FROM channel_folders WHERE id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*' OR created_by GLOB '01JTE2E419*';

DELETE FROM search_documents WHERE room_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*');

DELETE FROM thread_read_positions WHERE user_id GLOB '01JTE2E419*' OR parent_message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*');

DELETE FROM message_reactions WHERE user_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*');

DELETE FROM message_mentions WHERE user_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*');

DELETE FROM read_positions WHERE user_id GLOB '01JTE2E419*' OR room_id GLOB '01JTE2E419*';

DELETE FROM notifications WHERE user_id GLOB '01JTE2E419*' OR room_id GLOB '01JTE2E419*';

DELETE FROM messages WHERE parent_message_id IS NOT NULL AND (room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*');

DELETE FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*';

DELETE FROM channel_members WHERE user_id GLOB '01JTE2E419*' OR channel_id GLOB '01JTE2E419*';

DELETE FROM channels WHERE room_id GLOB '01JTE2E419*';

DELETE FROM rooms WHERE id GLOB '01JTE2E419*';

DELETE FROM audit_logs WHERE actor_id GLOB '01JTE2E419*' OR target_id GLOB '01JTE2E419*';

DELETE FROM sessions WHERE user_id GLOB '01JTE2E419*';

DELETE FROM user_role_assignments WHERE user_id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*';

DELETE FROM users WHERE id GLOB '01JTE2E419*';

DELETE FROM departments WHERE id GLOB '01JTE2E419*';

SELECT
  (SELECT COUNT(*) FROM channel_folder_items WHERE channel_id GLOB '01JTE2E419*' OR folder_id IN (SELECT id FROM channel_folders WHERE id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*' OR created_by GLOB '01JTE2E419*')) AS remaining_folder_items,
  (SELECT COUNT(*) FROM channel_folders WHERE id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*' OR created_by GLOB '01JTE2E419*') AS remaining_folders,
  (SELECT COUNT(*) FROM search_documents WHERE room_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*')) AS remaining_search_documents,
  (SELECT COUNT(*) FROM thread_read_positions WHERE user_id GLOB '01JTE2E419*' OR parent_message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*')) AS remaining_thread_read_positions,
  (SELECT COUNT(*) FROM message_reactions WHERE user_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*')) AS remaining_reactions,
  (SELECT COUNT(*) FROM message_mentions WHERE user_id GLOB '01JTE2E419*' OR message_id IN (SELECT id FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*')) AS remaining_mentions,
  (SELECT COUNT(*) FROM read_positions WHERE user_id GLOB '01JTE2E419*' OR room_id GLOB '01JTE2E419*') AS remaining_read_positions,
  (SELECT COUNT(*) FROM notifications WHERE user_id GLOB '01JTE2E419*' OR room_id GLOB '01JTE2E419*') AS remaining_notifications,
  (SELECT COUNT(*) FROM messages WHERE room_id GLOB '01JTE2E419*' OR sender_id GLOB '01JTE2E419*') AS remaining_messages,
  (SELECT COUNT(*) FROM channel_members WHERE user_id GLOB '01JTE2E419*' OR channel_id GLOB '01JTE2E419*') AS remaining_memberships,
  (SELECT COUNT(*) FROM channels WHERE room_id GLOB '01JTE2E419*') AS remaining_channels,
  (SELECT COUNT(*) FROM rooms WHERE id GLOB '01JTE2E419*') AS remaining_rooms,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id GLOB '01JTE2E419*' OR target_id GLOB '01JTE2E419*') AS remaining_audits,
  (SELECT COUNT(*) FROM sessions WHERE user_id GLOB '01JTE2E419*') AS remaining_sessions,
  (SELECT COUNT(*) FROM user_role_assignments WHERE user_id GLOB '01JTE2E419*' OR department_id GLOB '01JTE2E419*') AS remaining_assignments,
  (SELECT COUNT(*) FROM users WHERE id GLOB '01JTE2E419*') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id GLOB '01JTE2E419*') AS remaining_departments;
