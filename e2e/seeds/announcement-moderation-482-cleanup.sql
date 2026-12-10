-- #482 の固定の部屋とタグ付きの投稿、専用の利用者だけを対象にする。
DELETE FROM emergency_deletion_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482');
DELETE FROM message_change_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482');
DELETE FROM notifications WHERE user_id IN ('01JTE2E0000000000048200004', '01JTE2E0000000000048200005', '01JTE2E0000000000048200006', '01JTE2E0000000000048200007') AND (room_id = '01JTE2E0000000000048200003' OR kind IN ('emergency_deletion.submitted', 'emergency_deletion.cancelled', 'emergency_deletion.approved', 'emergency_deletion.rejected'));
DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM read_positions WHERE room_id = '01JTE2E0000000000048200003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM thread_read_positions WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482') AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482'));
DELETE FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482');
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482' AND parent_message_id IS NOT NULL;
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048200003' AND substr(body, 1, 14) = '[E2E_TEST]#482';
DELETE FROM channel_members WHERE channel_id = '01JTE2E0000000000048200003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM channels WHERE room_id = '01JTE2E0000000000048200003' AND name_normalized = '[e2e_test]#482 お知らせ';
DELETE FROM rooms WHERE id = '01JTE2E0000000000048200003';
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM user_role_assignments WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!';
DELETE FROM departments WHERE id IN ('01JTE2E0000000000048200001', '01JTE2E0000000000048200002') AND substr(name, 1, 14) = '[E2E_TEST]#482';

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_482!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id IN ('01JTE2E0000000000048200001', '01JTE2E0000000000048200002')) AS remaining_departments,
  (SELECT COUNT(*) FROM rooms WHERE id = '01JTE2E0000000000048200003') AS remaining_rooms,
  (SELECT COUNT(*) FROM channels WHERE room_id = '01JTE2E0000000000048200003') AS remaining_channels,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id = '01JTE2E0000000000048200003') AS remaining_memberships,
  (SELECT COUNT(*) FROM user_role_assignments WHERE id IN ('01JTE2E0000000000048200008', '01JTE2E0000000000048200009')) AS remaining_roles,
  (SELECT COUNT(*) FROM sessions WHERE user_id IN ('01JTE2E0000000000048200004', '01JTE2E0000000000048200005', '01JTE2E0000000000048200006', '01JTE2E0000000000048200007')) AS remaining_sessions,
  (SELECT COUNT(*) FROM messages WHERE room_id = '01JTE2E0000000000048200003' OR substr(body, 1, 14) = '[E2E_TEST]#482') AS remaining_messages,
  (SELECT COUNT(*) FROM message_change_requests WHERE substr(message_id, 1, 21) = '01JTE2E00000000000482') AS remaining_change_requests,
  (SELECT COUNT(*) FROM emergency_deletion_requests WHERE substr(message_id, 1, 21) = '01JTE2E00000000000482') AS remaining_requests,
  (SELECT COUNT(*) FROM notifications WHERE room_id = '01JTE2E0000000000048200003' OR user_id IN ('01JTE2E0000000000048200004', '01JTE2E0000000000048200005', '01JTE2E0000000000048200006', '01JTE2E0000000000048200007')) AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id IN ('01JTE2E0000000000048200004', '01JTE2E0000000000048200005', '01JTE2E0000000000048200006', '01JTE2E0000000000048200007')) AS remaining_audits,
  (SELECT COUNT(*) FROM read_positions WHERE room_id = '01JTE2E0000000000048200003') AS remaining_read_positions,
  (SELECT COUNT(*) FROM thread_read_positions WHERE parent_message_id = '01JTE2E0000000000048200010') AS remaining_thread_positions,
  (SELECT COUNT(*) FROM search_documents WHERE substr(message_id, 1, 21) = '01JTE2E00000000000482') AS remaining_search_documents;
