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

-- 154-c の付け替え元は所属0人、オーナーは全体管理者の兼任。
INSERT INTO departments (id, name, name_normalized, is_active) VALUES
  ('01JTE2E00000000000154C0001', '[E2E_TEST]部署154c付け替え元', '[e2e_test]部署154c付け替え元', 1),
  ('01JTE2E00000000000154C0002', '[E2E_TEST]部署154c付け替え先', '[e2e_test]部署154c付け替え先', 1);

WITH fixtures(id, login_id) AS (VALUES
  ('01JTE2E00000000000154C0004', 'e2euser_154c_owner'),
  ('01JTE2E00000000000154C0005', 'e2euser_154c_requester')
)
INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name,
    email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT f.id, f.login_id, f.login_id, f.login_id, f.login_id, f.login_id || '@example.com',
    f.login_id || '@example.com', '01JTE2E00000000000154C0002', source.password_hash, 0, 1
FROM fixtures f CROSS JOIN users source WHERE source.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E00000000000154C0007', '01JTE2E0000000000015400005', 'role_owner', 'department', '01JTE2E00000000000154C0001'),
  ('01JTE2E00000000000154C0008', '01JTE2E00000000000154C0004', 'role_owner', 'department', '01JTE2E00000000000154C0002');

INSERT INTO clients (id, code, name, name_normalized, is_active) VALUES
  ('01JTE2E00000000000154C0009', 'QRC', '[E2E_TEST]付け替え154cの取引先', '[e2e_test]付け替え154cの取引先', 1);

INSERT INTO rooms (id, kind) VALUES ('01JTE2E00000000000154C0010', 'channel');
INSERT INTO channels (room_id, name, name_normalized, visibility, purpose) VALUES
  ('01JTE2E00000000000154C0010', 'QRC-261212-0001', 'case:qrc-261212-0001', 'private', 'case');
INSERT INTO cases (id, case_number, number_client_id, client_id, channel_id, request_id, title,
    status, created_by, approved_by) VALUES
  ('01JTE2E00000000000154C0011', 'QRC-261212-0001', '01JTE2E00000000000154C0009', '01JTE2E00000000000154C0009',
   '01JTE2E00000000000154C0010', '01JTE2E00000000000154C0012', '[E2E_TEST]付け替え対象の案件154c', 'active',
   '01JTE2E0000000000015400005', '01JTE2E0000000000015400005');
INSERT INTO case_departments (case_id, department_id) VALUES
  ('01JTE2E00000000000154C0011', '01JTE2E00000000000154C0001');
INSERT INTO channel_members (channel_id, user_id) VALUES
  ('01JTE2E00000000000154C0010', '01JTE2E0000000000015400005');
INSERT INTO case_creation_requests (id, client_id, title, requested_by, status) VALUES
  ('01JTE2E00000000000154C0013', '01JTE2E00000000000154C0009', '[E2E_TEST]付け替え対象の申請154c', '01JTE2E00000000000154C0005', 'pending');
INSERT INTO case_creation_request_departments (request_id, department_id) VALUES
  ('01JTE2E00000000000154C0013', '01JTE2E00000000000154C0001');
