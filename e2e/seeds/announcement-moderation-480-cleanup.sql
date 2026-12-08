-- #480 の固定の部屋とタグ付きの投稿、専用の利用者だけを対象にする。
DELETE FROM announcement_deletions WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480');
DELETE FROM notifications WHERE room_id = '01JTE2E0000000000048000003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM read_positions WHERE room_id = '01JTE2E0000000000048000003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM thread_read_positions WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480') AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480'));
DELETE FROM search_documents WHERE message_id IN (SELECT id FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480');
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480' AND parent_message_id IS NOT NULL;
DELETE FROM messages WHERE room_id = '01JTE2E0000000000048000003' AND substr(body, 1, 14) = '[E2E_TEST]#480';
DELETE FROM channel_members WHERE channel_id = '01JTE2E0000000000048000003' AND user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM channels WHERE room_id = '01JTE2E0000000000048000003' AND name_normalized = '[e2e_test]#480 お知らせ';
DELETE FROM rooms WHERE id = '01JTE2E0000000000048000003';
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM user_role_assignments WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!';
DELETE FROM departments WHERE id IN ('01JTE2E0000000000048000001', '01JTE2E0000000000048000002') AND substr(name, 1, 14) = '[E2E_TEST]#480';

SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_480!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE id IN ('01JTE2E0000000000048000001', '01JTE2E0000000000048000002')) AS remaining_departments,
  (SELECT COUNT(*) FROM rooms WHERE id = '01JTE2E0000000000048000003') AS remaining_rooms,
  (SELECT COUNT(*) FROM messages WHERE room_id = '01JTE2E0000000000048000003' OR id IN ('01JTE2E0000000000048000010', '01JTE2E0000000000048000011', '01JTE2E0000000000048000012')) AS remaining_messages,
  (SELECT COUNT(*) FROM announcement_deletions WHERE message_id IN ('01JTE2E0000000000048000010', '01JTE2E0000000000048000011', '01JTE2E0000000000048000012')) AS remaining_deletions,
  (SELECT COUNT(*) FROM notifications WHERE room_id = '01JTE2E0000000000048000003') AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id IN ('01JTE2E0000000000048000004', '01JTE2E0000000000048000005', '01JTE2E0000000000048000006', '01JTE2E0000000000048000007')) AS remaining_audits;
