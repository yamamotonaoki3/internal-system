-- #500 E2E専用（e2e/channel-archive-open.spec.ts）。架空の部署1件・部署のオーナー・参加者1人と、2人が参加する公開の通常のチャンネル1件
-- （E2E_TEST_500_open）に、親の投稿1件と返信1件を入れる。パスワードのハッシュは e2euser_login_001 の行から参照し、値を書かない。
-- channel-archive-open-cleanup.sql でこの識別子だけを消す。
INSERT INTO departments (id, name, name_normalized) VALUES
  ('01JTE2E0000000000000050001', '[E2E_TEST]部署500', '[e2e_test]部署500');

INSERT INTO rooms (id, kind) VALUES ('01JTE2E0000000000000050004', 'channel');

INSERT INTO channels (room_id, department_id, name, name_normalized, description, visibility, purpose, version) VALUES
  ('01JTE2E0000000000000050004', '01JTE2E0000000000000050001', 'E2E_TEST_500_open', 'e2e_test_500_open', '[E2E_TEST]#500', 'public', 'normal', 1);

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name, email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT ids.id, ids.login_id, ids.login_id, ids.login_id, ids.login_id, ids.login_id || '@example.com', ids.login_id || '@example.com',
       '01JTE2E0000000000000050001', users.password_hash, 0, 1
FROM users CROSS JOIN (
  SELECT '01JTE2E0000000000000050002' AS id, 'e2euser_500_owner' AS login_id
  UNION ALL SELECT '01JTE2E0000000000000050003', 'e2euser_500_member'
) ids WHERE users.login_id = 'e2euser_login_001';

INSERT INTO user_role_assignments (id, user_id, role_id, scope_type, department_id) VALUES
  ('01JTE2E0000000000000050005', '01JTE2E0000000000000050002', 'role_owner', 'department', '01JTE2E0000000000000050001');

INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES
  ('01JTE2E0000000000000050004', '01JTE2E0000000000000050002', '2026-12-10T00:00:00.000Z'),
  ('01JTE2E0000000000000050004', '01JTE2E0000000000000050003', '2026-12-10T00:00:00.000Z');

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body) VALUES
  ('01JTE2E0000000000000050006', '01JTE2E0000000000000050004', '01JTE2E0000000000000050002', 'e2euser_500_owner', '[E2E_TEST] #500 親の投稿');
INSERT INTO messages (id, room_id, sender_id, sender_display_name, parent_message_id, body) VALUES
  ('01JTE2E0000000000000050007', '01JTE2E0000000000000050004', '01JTE2E0000000000000050002', 'e2euser_500_owner', '01JTE2E0000000000000050006', '[E2E_TEST] #500 返信');
