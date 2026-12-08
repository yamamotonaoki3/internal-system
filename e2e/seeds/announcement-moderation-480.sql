-- #480 の隔離 E2E。固定の識別子は announcement-moderation-480-cleanup.sql と対応する。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E0000000000048000001', '[E2E_TEST]#480 営業', '[e2e_test]#480 営業', 1),
  ('01JTE2E0000000000048000002', '[E2E_TEST]#480 管理', '[e2e_test]#480 管理', 1);

INSERT INTO rooms (id, kind) VALUES ('01JTE2E0000000000048000003', 'channel');
INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose) VALUES
  ('01JTE2E0000000000048000003', '01JTE2E0000000000048000001', '[E2E_TEST]#480 お知らせ', '[e2e_test]#480 お知らせ', 'public', 'announcement');

WITH fixtures(id, login_id, department_id) AS (
  VALUES
    ('01JTE2E0000000000048000004', 'e2euser_480_admin', '01JTE2E0000000000048000002'),
    ('01JTE2E0000000000048000005', 'e2euser_480_author', '01JTE2E0000000000048000001'),
    ('01JTE2E0000000000048000006', 'e2euser_480_owner', '01JTE2E0000000000048000001'),
    ('01JTE2E0000000000048000007', 'e2euser_480_reader', '01JTE2E0000000000048000002')
)
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email,
  email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT f.id, f.login_id, f.login_id, f.login_id, f.login_id,
  f.login_id || '@example.com', f.login_id || '@example.com', f.department_id,
  source.password_hash, 0, 1
FROM fixtures f
CROSS JOIN users source WHERE source.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E0000000000048000008', '01JTE2E0000000000048000004', 'role_global_admin', 'company', NULL),
  ('01JTE2E0000000000048000009', '01JTE2E0000000000048000006', 'role_owner', 'department', '01JTE2E0000000000048000001');

INSERT INTO channel_members (channel_id, user_id) VALUES ('01JTE2E0000000000048000003', '01JTE2E0000000000048000005');
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, parent_message_id) VALUES
  ('01JTE2E0000000000048000010', '01JTE2E0000000000048000003', '01JTE2E0000000000048000005', 'e2euser_480_author', '[E2E_TEST]#480 親の投稿', NULL);
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, parent_message_id) VALUES
  ('01JTE2E0000000000048000011', '01JTE2E0000000000048000003', '01JTE2E0000000000048000005', 'e2euser_480_author', '[E2E_TEST]#480 対象の返信', '01JTE2E0000000000048000010'),
  ('01JTE2E0000000000048000012', '01JTE2E0000000000048000003', '01JTE2E0000000000048000005', 'e2euser_480_author', '[E2E_TEST]#480 残す返信', '01JTE2E0000000000048000010');
