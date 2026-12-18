-- #151（151-b）E2E専用。社員ID e2euser_case151_、部署名 [E2E_TEST]部署151B、取引先名 テスト商事保管 [E2E_TEST]（コード QAR）の識別子だけを後始末する。
-- 外部キーの順は case-close-cleanup.sql に合わせ、アーカイブの記録（channel_archive_events）を、チャンネルより先に消す。
-- 通知（case.archived）は room_id（案件の部屋）・target_id（案件）・宛先（この E2E の社員）のどれかで消す。
DELETE FROM read_positions
WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*')
   OR user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM notifications
WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*')
   OR target_id IN (SELECT id FROM cases WHERE case_number GLOB 'QAR-*')
   OR user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM message_reactions
WHERE message_id IN (SELECT id FROM messages WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*'))
   OR user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM message_mentions
WHERE message_id IN (SELECT id FROM messages WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*'));
DELETE FROM thread_read_positions
WHERE parent_message_id IN (SELECT id FROM messages WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*'))
   OR user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM message_attachments
WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*')
   OR uploader_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM messages
WHERE parent_message_id IS NOT NULL
  AND room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*');
DELETE FROM messages
WHERE room_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*');
DELETE FROM channel_archive_events
WHERE channel_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*');
DELETE FROM channel_members
WHERE channel_id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*');
DELETE FROM case_departments
WHERE case_id IN (
    SELECT id FROM cases
    WHERE client_id IN (SELECT id FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]')
       OR number_client_id IN (SELECT id FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]'))
   OR department_id IN (SELECT id FROM departments WHERE substr(name, 1, 16) = '[E2E_TEST]部署151B');
DELETE FROM audit_logs
WHERE actor_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!')
   OR target_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!')
   OR target_id IN (SELECT id FROM cases WHERE case_number GLOB 'QAR-*');
DELETE FROM cases
WHERE client_id IN (SELECT id FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]')
   OR number_client_id IN (SELECT id FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]');
PRAGMA defer_foreign_keys = on;
DELETE FROM rooms
WHERE id IN (SELECT room_id FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*');
DELETE FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*';
PRAGMA defer_foreign_keys = off;

DELETE FROM sessions
WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM user_role_assignments
WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM channel_members
WHERE user_id IN (SELECT id FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!');
DELETE FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!';
DELETE FROM departments WHERE substr(name, 1, 16) = '[E2E_TEST]部署151B';
DELETE FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]';

-- 残りの件数（すべて 0 になることを確かめる。e2e/case-archive.spec.ts の afterAll が出力を照合する）
SELECT
  (SELECT COUNT(*) FROM users WHERE login_id LIKE 'e2euser!_case151!_%' ESCAPE '!') AS remaining_users,
  (SELECT COUNT(*) FROM departments WHERE substr(name, 1, 16) = '[E2E_TEST]部署151B') AS remaining_departments,
  (SELECT COUNT(*) FROM clients WHERE name = 'テスト商事保管 [E2E_TEST]') AS remaining_clients,
  (SELECT COUNT(*) FROM cases WHERE case_number GLOB 'QAR-*') AS remaining_cases,
  (SELECT COUNT(*) FROM channels WHERE purpose = 'case' AND name GLOB 'QAR-*') AS remaining_case_channels,
  (SELECT COUNT(*) FROM rooms WHERE id IN ('01JTE2E00000000000W0010151', '01JTE2E00000000000W0013151')) AS remaining_rooms,
  (SELECT COUNT(*) FROM channel_archive_events WHERE channel_id = '01JTE2E00000000000W0010151') AS remaining_archive_events,
  (SELECT COUNT(*) FROM channel_members WHERE channel_id IN ('01JTE2E00000000000W0010151', '01JTE2E00000000000W0013151')) AS remaining_case_members,
  (SELECT COUNT(*) FROM notifications WHERE room_id = '01JTE2E00000000000W0010151' OR target_id = '01JTE2E00000000000W0011151') AS remaining_notifications,
  (SELECT COUNT(*) FROM audit_logs WHERE target_id = '01JTE2E00000000000W0011151') AS remaining_audits,
  (SELECT COUNT(*) FROM case_departments WHERE case_id NOT IN (SELECT id FROM cases)) AS remaining_orphan_case_departments;
