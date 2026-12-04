-- #436・#450 の固定の検証データ。添付を開かないため、R2 の実体は作らない。
INSERT INTO departments (id, name, name_normalized)
VALUES ('01JTE2E43600000000000000D1', '[E2E_TEST] 部署436', '[e2e_test] 部署436');

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT fixture.id, fixture.login_id, fixture.login_id, fixture.login_id, fixture.login_id,
  fixture.login_id || '@example.com', fixture.login_id || '@example.com', '01JTE2E43600000000000000D1', seed.password_hash, 0, 1
FROM users seed CROSS JOIN (
  SELECT '01JTE2E43600000000000000A1' AS id, 'e2euser_436_a' AS login_id
  UNION ALL SELECT '01JTE2E43600000000000000A2', 'e2euser_436_b'
) fixture WHERE seed.login_id = 'e2euser_login_001';

INSERT INTO rooms (id, kind) VALUES ('01JTE2E43600000000000000C1', 'channel');
INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose, created_by)
VALUES ('01JTE2E43600000000000000C1', '01JTE2E43600000000000000D1', '[E2E_TEST] 登録の入口436', '[e2e_test] 登録の入口436', 'public', 'normal', '01JTE2E43600000000000000A1');
INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E43600000000000000C1', '01JTE2E43600000000000000A1'),
  ('01JTE2E43600000000000000C1', '01JTE2E43600000000000000A2');

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, created_at)
VALUES ('01JTE2E43600000000000000P1', '01JTE2E43600000000000000C1', '01JTE2E43600000000000000A1', 'e2euser_436_a', '**親の本文436**', '2026-12-03T00:00:00.000Z');

WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 51)
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, created_at, parent_message_id)
SELECT printf('01JTE2E4360000000000R%05d', n), '01JTE2E43600000000000000C1', '01JTE2E43600000000000000A1', 'e2euser_436_a', printf('返信本文436-%03d', n), '2026-12-03T00:01:00.000Z', '01JTE2E43600000000000000P1'
FROM numbers;

INSERT INTO message_attachments (id, room_id, thread_parent_id, message_id, uploader_id, storage_key, original_name, kind, content_type, size_bytes, created_at) VALUES
  ('01JTE2E43600000000000000F1', '01JTE2E43600000000000000C1', NULL, '01JTE2E43600000000000000P1', '01JTE2E43600000000000000A1', 'e2e-436-parent.txt', '親の資料436.txt', 'document', 'text/plain', 10, '2026-12-03T00:00:00.000Z'),
  ('01JTE2E43600000000000000F2', '01JTE2E43600000000000000C1', '01JTE2E43600000000000000P1', '01JTE2E4360000000000R00001', '01JTE2E43600000000000000A1', 'e2e-436-reply.txt', '古い返信の資料436.txt', 'document', 'text/plain', 10, '2026-12-03T00:01:00.000Z');

-- #450 以前の登録が一覧から解除できることを確かめる。
INSERT INTO personal_items (id, user_id, target_type, target_id, access_room_id, folder_id) VALUES
  ('01JTE2E43600000000000000M1', '01JTE2E43600000000000000A1', 'message', '01JTE2E43600000000000000P1', '01JTE2E43600000000000000C1', NULL),
  ('01JTE2E43600000000000000M2', '01JTE2E43600000000000000A1', 'file', '01JTE2E43600000000000000F1', '01JTE2E43600000000000000C1', NULL);
