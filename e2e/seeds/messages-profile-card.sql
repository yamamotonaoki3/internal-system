-- #243 E2E 専用の架空データ。閲覧者 A と有効な投稿者 B、公開チャンネル1つ。
-- B もチャンネルの参加者なので、参加者一覧には今の名前「E2E今の名前B」が出る。
-- カードを開く前の「今の名前がない」は、メッセージ一覧（role=log）だけで確かめる。
-- 本名は架空の平文（test の seed-file が暗号化する）。ハッシュは既存の架空ログインの行から参照し値を書かない。
-- 後始末は messages-profile-card-cleanup.sql（e2euser_pc243_ と部署名で絞る）。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES ('01JTE2E2430000000000000D01', '[E2E_TEST]部署243', '[e2e_test]部署243', 1,
  '2026-12-01T00:00:00.000Z', '', 1, '2026-12-01T00:00:00.000Z')
ON CONFLICT DO NOTHING;

INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E2430000000000000C01', 'channel', '2026-12-01T00:00:00.000Z')
ON CONFLICT DO NOTHING;

INSERT INTO channels (room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by)
VALUES ('01JTE2E2430000000000000C01', '01JTE2E2430000000000000D01', 'E2E_TEST_pc243',
  'e2e_test_pc243', '[E2E_TEST]投稿者のプロフィールカード243', 'public', 'normal',
  NULL, 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, NULL)
ON CONFLICT DO NOTHING;

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E2430000000000000A01', 'e2euser_pc243_a', 'e2euser_pc243_a',
  'E2Eカード閲覧者A', 'テスト本名243A', 'e2euser_pc243_a@example.com', 'e2euser_pc243_a@example.com',
  '01JTE2E2430000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001'
ON CONFLICT DO NOTHING;

INSERT INTO users (id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active)
SELECT '01JTE2E2430000000000000A02', 'e2euser_pc243_b', 'e2euser_pc243_b',
  'E2E今の名前B', 'テスト本名243B', 'e2euser_pc243_b@example.com', 'e2euser_pc243_b@example.com',
  '01JTE2E2430000000000000D01', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001'
ON CONFLICT DO NOTHING;

INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES
  ('01JTE2E2430000000000000C01', '01JTE2E2430000000000000A01', '2026-12-01T00:00:00.000Z'),
  ('01JTE2E2430000000000000C01', '01JTE2E2430000000000000A02', '2026-12-01T00:00:00.000Z')
ON CONFLICT DO NOTHING;

INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, created_at)
VALUES ('01JTE2E2430000000000000P01', '01JTE2E2430000000000000C01', '01JTE2E2430000000000000A02',
  'E2E投稿時の名前B', '[E2E_TEST]プロフィールカード243の投稿B', '2026-12-01T00:00:05.000Z')
ON CONFLICT DO NOTHING;
