-- #482 の隔離 E2E。固定の識別子は announcement-moderation-482-cleanup.sql と対応する。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E0000000000048200001', '[E2E_TEST]#482 営業', '[e2e_test]#482 営業', 1),
  ('01JTE2E0000000000048200002', '[E2E_TEST]#482 管理', '[e2e_test]#482 管理', 1);

INSERT INTO rooms (id, kind) VALUES ('01JTE2E0000000000048200003', 'channel');
INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose) VALUES
  ('01JTE2E0000000000048200003', '01JTE2E0000000000048200001', '[E2E_TEST]#482 お知らせ', '[e2e_test]#482 お知らせ', 'public', 'announcement');

WITH fixtures(id, login_id, department_id) AS (
  VALUES
    ('01JTE2E0000000000048200004', 'e2euser_482_admin', '01JTE2E0000000000048200002'),
    ('01JTE2E0000000000048200005', 'e2euser_482_author', '01JTE2E0000000000048200001'),
    ('01JTE2E0000000000048200006', 'e2euser_482_owner', '01JTE2E0000000000048200001'),
    ('01JTE2E0000000000048200007', 'e2euser_482_reader', '01JTE2E0000000000048200002')
)
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email,
  email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT f.id, f.login_id, f.login_id, f.login_id, f.login_id,
  f.login_id || '@example.com', f.login_id || '@example.com', f.department_id,
  source.password_hash, 0, 1
FROM fixtures f
CROSS JOIN users source WHERE source.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E0000000000048200008', '01JTE2E0000000000048200004', 'role_global_admin', 'company', NULL),
  ('01JTE2E0000000000048200009', '01JTE2E0000000000048200006', 'role_owner', 'department', '01JTE2E0000000000048200001');

INSERT INTO channel_members (channel_id, user_id) VALUES ('01JTE2E0000000000048200003', '01JTE2E0000000000048200005');
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, parent_message_id) VALUES
  ('01JTE2E0000000000048200010', '01JTE2E0000000000048200003', '01JTE2E0000000000048200005', 'e2euser_482_author', '[E2E_TEST]#482 親の投稿', NULL);

WITH RECURSIVE replies(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM replies WHERE n < 60
)
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, parent_message_id)
SELECT printf('01JTE2E00000000000482%05d', 100 + n),
  '01JTE2E0000000000048200003', '01JTE2E0000000000048200005', 'e2euser_482_author',
  printf('[E2E_TEST]#482 返信%02d', n), '01JTE2E0000000000048200010'
FROM replies;
