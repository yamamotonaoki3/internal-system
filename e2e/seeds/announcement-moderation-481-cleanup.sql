-- #481 の固定の部屋とタグ付きの投稿、専用の利用者だけを対象にする。
DELETE FROM message_change_requests WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481');
DELETE FROM notifications WHERE room_id = '01JTE2E0000000000048100003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM read_positions WHERE room_id = '01JTE2E0000000000048100003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM thread_read_positions WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481') AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481'));
DELETE FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481');
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481' AND parent_message_id IS NOT NULL;
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048100003' AND substr(body, 1, 14) = '[E2E_TEST]#481';
DELETE FROM channel_members WHERE channel_id = '01JTE2E0000000000048100003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM channels WHERE room_id = '01JTE2E0000000000048100003' AND name_normalized = '[e2e_test]#481 お知らせ';
DELETE FROM rooms WHERE id = '01JTE2E0000000000048100003';
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM user_role_assignments WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!';
DELETE FROM departments WHERE id IN ('01JTE2E0000000000048100001', '01JTE2E0000000000048100002') AND substr(name, 1, 14) = '[E2E_TEST]#481';

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_481!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id IN ('01JTE2E0000000000048100001', '01JTE2E0000000000048100002')) AS remaining_departments,
  (SELECT COUNT(*) FROM rooms WHERE id = '01JTE2E0000000000048100003') AS remaining_rooms,
  (SELECT COUNT(*) FROM channels WHERE room_id = '01JTE2E0000000000048100003') AS remaining_channels,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id = '01JTE2E0000000000048100003') AS remaining_memberships,
  (SELECT COUNT(*) FROM user_role_assignments WHERE id IN ('01JTE2E0000000000048100008', '01JTE2E0000000000048100009')) AS remaining_roles,
  (SELECT COUNT(*) FROM sessions WHERE user_id IN ('01JTE2E0000000000048100004', '01JTE2E0000000000048100005', '01JTE2E0000000000048100006', '01JTE2E0000000000048100007')) AS remaining_sessions,
  (SELECT COUNT(*) FROM messages WHERE room_id = '01JTE2E0000000000048100003' OR id IN ('01JTE2E0000000000048100010', '01JTE2E0000000000048100011')) AS remaining_messages,
  (SELECT COUNT(*) FROM message_change_requests WHERE message_id IN ('01JTE2E0000000000048100010', '01JTE2E0000000000048100011')) AS remaining_requests,
  (SELECT COUNT(*) FROM notifications WHERE room_id = '01JTE2E0000000000048100003') AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id IN ('01JTE2E0000000000048100004', '01JTE2E0000000000048100005', '01JTE2E0000000000048100006', '01JTE2E0000000000048100007')) AS remaining_audits,
  (SELECT COUNT(*) FROM read_positions WHERE room_id = '01JTE2E0000000000048100003') AS remaining_read_positions,
  (SELECT COUNT(*) FROM thread_read_positions WHERE parent_message_id = '01JTE2E0000000000048100010') AS remaining_thread_positions,
  (SELECT COUNT(*) FROM search_documents WHERE message_id IN ('01JTE2E0000000000048100010', '01JTE2E0000000000048100011')) AS remaining_search_documents;
