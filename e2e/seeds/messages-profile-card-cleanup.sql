-- #243 E2E の後始末。この spec の社員ID e2euser_pc243_ と部署名 [E2E_TEST]部署243 だけを起点にする。
-- UI で投稿した A のメッセージ、作った DM の部屋・当事者・メッセージも対象にする。
-- DM の部屋は、当事者との関連が残っている間に消す。外部キーの確認は、このファイルの末尾まで遅らせる。
-- 他の spec の孤立した部屋を、まとめて消す条件は使わない。
PRAGMA defer_foreign_keys = on;

DELETE FROM search_fts WHERE rowid IN (
  SELECT id FROM search_documents WHERE room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')) OR message_id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')))
);
DELETE FROM search_documents WHERE room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')) OR message_id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
DELETE FROM read_positions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
DELETE FROM thread_read_positions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR parent_message_id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
DELETE FROM message_reactions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR message_id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
DELETE FROM message_mentions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR message_id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
-- 返信を先に消し、親への参照を残さない。
DELETE FROM messages WHERE parent_message_id IS NOT NULL AND id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE sender_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!')));
DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR room_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR target_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR target_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') OR target_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!');
DELETE FROM channel_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR channel_id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243'));

DELETE FROM rooms WHERE id IN (SELECT room_id FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243') UNION SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
-- 動的に作った DM の ID は、当事者を消すと辿れなくなるため、その前に部屋の残数を返す。
SELECT COUNT(*) AS remaining_direct_rooms FROM rooms WHERE id IN (SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
DELETE FROM conversation_members WHERE conversation_id IN (SELECT conversation_id FROM conversation_members WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!'));
DELETE FROM conversations WHERE EXISTS (SELECT 1 FROM users u WHERE u.login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!' AND (substr(conversations.direct_key, 1, instr(conversations.direct_key, ':') - 1) = u.id OR substr(conversations.direct_key, instr(conversations.direct_key, ':') + 1) = u.id));
DELETE FROM channels WHERE department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243');
DELETE FROM user_role_assignments WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') OR department_id IN (SELECT id FROM departments WHERE name = '[E2E_TEST]部署243');
UPDATE users SET status_updated_by = NULL WHERE status_updated_by IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!';
DELETE FROM departments WHERE name = '[E2E_TEST]部署243';
PRAGMA defer_foreign_keys = off;

-- 最後まで識別できる固定の ID で数える（生成された DM の部屋は上の残数で確かめる）。
SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_pc243!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE name = '[E2E_TEST]部署243') AS remaining_departments,
  (SELECT COUNT(*) FROM channels WHERE room_id LIKE '01JTE2E243%') AS remaining_channels,
  (SELECT COUNT(*) FROM rooms WHERE id LIKE '01JTE2E243%') AS remaining_rooms,
  (SELECT COUNT(*) FROM messages WHERE sender_id LIKE '01JTE2E243%' OR room_id LIKE '01JTE2E243%') AS remaining_messages,
  (SELECT COUNT(*) FROM conversations WHERE direct_key LIKE '%01JTE2E243%') AS remaining_conversations,
  (SELECT COUNT(*) FROM conversation_members WHERE user_id LIKE '01JTE2E243%') AS remaining_conversation_members,
  (SELECT COUNT(*) FROM channel_members WHERE user_id LIKE '01JTE2E243%' OR channel_id LIKE '01JTE2E243%') AS remaining_channel_members,
  (SELECT COUNT(*) FROM sessions WHERE user_id LIKE '01JTE2E243%') AS remaining_sessions,
  (SELECT COUNT(*) FROM read_positions WHERE user_id LIKE '01JTE2E243%' OR room_id LIKE '01JTE2E243%') AS remaining_read_positions,
  (SELECT COUNT(*) FROM search_documents WHERE room_id LIKE '01JTE2E243%' OR message_id LIKE '01JTE2E243%') AS remaining_search_documents,
  (SELECT COUNT(*) FROM notifications WHERE user_id LIKE '01JTE2E243%' OR room_id LIKE '01JTE2E243%') AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE actor_id LIKE '01JTE2E243%' OR target_id LIKE '01JTE2E243%') AS remaining_audit_logs;
