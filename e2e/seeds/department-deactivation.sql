-- #154 の E2E の識別子は、後始末の SQL と対応する。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E0000000000015400001', '[E2E_TEST]部署154本部', '[e2e_test]部署154本部', 1),
  ('01JTE2E0000000000015400002', '[E2E_TEST]部署154', '[e2e_test]部署154', 1)
ON CONFLICT DO NOTHING;

INSERT INTO rooms (id, kind) VALUES
  ('01JTE2E0000000000015400003', 'channel'),
  ('01JTE2E0000000000015400004', 'channel')
ON CONFLICT DO NOTHING;

INSERT INTO channels (room_id, department_id, name, name_normalized, visibility, purpose) VALUES
  ('01JTE2E0000000000015400003', '01JTE2E0000000000015400002', '[E2E_TEST]部署154', '[e2e_test]部署154', 'public', 'department'),
  ('01JTE2E0000000000015400004', '01JTE2E0000000000015400002', '[E2E_TEST]部署154のお知らせ', '[e2e_test]部署154のお知らせ', 'public', 'announcement')
ON CONFLICT DO NOTHING;

WITH fixtures(id, login_id) AS (
  VALUES ('01JTE2E0000000000015400005', 'e2euser_154_admin'), ('01JTE2E0000000000015400006', 'e2euser_154_author')
)
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name,
    email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT f.id, f.login_id, f.login_id, f.login_id, f.login_id, f.login_id || '@example.com',
    f.login_id || '@example.com', '01JTE2E0000000000015400001', source.password_hash, 0, 1
FROM fixtures f CROSS JOIN users source WHERE source.login_id = 'e2euser_login_001'
ON CONFLICT DO NOTHING;

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E0000000000015400007', '01JTE2E0000000000015400005', 'role_global_admin', 'company', NULL),
  ('01JTE2E0000000000015400008', '01JTE2E0000000000015400005', 'role_owner', 'department', '01JTE2E0000000000015400002'),
  ('01JTE2E0000000000015400009', '01JTE2E0000000000015400005', 'role_owner', 'department', '01JTE2E0000000000015400001')
ON CONFLICT DO NOTHING;

INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E0000000000015400003', '01JTE2E0000000000015400005'), ('01JTE2E0000000000015400004', '01JTE2E0000000000015400005')
ON CONFLICT DO NOTHING;

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body) VALUES
  ('01JTE2E0000000000015400010', '01JTE2E0000000000015400004', '01JTE2E0000000000015400006', 'e2euser_154_author', '[E2E_TEST]部署154のお知らせ本文')
ON CONFLICT DO NOTHING;

INSERT INTO message_change_requests (id, message_id, requested_by, kind, status, created_at) VALUES
  ('01JTE2E0000000000015400011', '01JTE2E0000000000015400010', '01JTE2E0000000000015400005', 'edit', 'pending', '2026-12-12T00:00:00.000Z')
ON CONFLICT DO NOTHING;

INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at) VALUES
  ('01JTE2E0000000000015400012', '01JTE2E0000000000015400010', '01JTE2E0000000000015400006', '[E2E_TEST]部署154の申請理由', 'pending', '2026-12-12T00:00:00.000Z')
ON CONFLICT DO NOTHING;
