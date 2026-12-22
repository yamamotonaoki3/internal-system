-- #561 E2E専用（e2e/case-decision-share.spec.ts）。架空の部署1件・社員4人・取引先1件と、進行中の案件2件を入れる。
--   e2euser_case561_sharer：両方の案件の参加者（ほかの参加者の返信を、案件全体に共有する担当）
--   e2euser_case561_replier：両方の案件の参加者（スレッドに返信した同僚。S-35 から共有する人）
--   e2euser_case561_reader：案件 A だけの参加者（スレッドに加わっていない。共有を未読から読み、元のスレッドへ移る人）
--   e2euser_case561_outsider：どちらの案件にも参加していない社員（共有の投稿も、リンク先のスレッドも見えない）
-- 案件 A（QDS-261222-0001）：親（sharer）と返信（replier。reader を指名）が1件ずつあるスレッド。reader の既読位置は親（未読 0 から始める）。
-- 案件 B（QDS-261222-0002）：同じ形のスレッド。確認中に終了する場面に使う（終了は case-decision-share-close.sql）。
-- パスワードのハッシュは、既存の架空ログインfixture（e2euser_login_001）の行から参照して、ここに値を書かない。
-- 本名は架空の平文で入れる（test 環境の seed-file が、e2euser_ の平文の本名を各利用者のIDで暗号化する）。
-- 識別子：社員ID e2euser_case561_、部署名 [E2E_TEST]部署561、取引先名 テスト商事決定共有 [E2E_TEST]（コード QDS。既存の E2E のシードと重ならない）、
-- 件名・説明・本文に [E2E_TEST] を付ける。案件番号・案件専用チャンネルの名前は QDS で始める。
-- case-decision-share-cleanup.sql は、ここで入れた固定の ID（部署・取引先・社員4人・部屋2件・案件2件）を参照する行だけを消す（名前の前方一致では消さない）。
-- 役割（オーナー・全体管理者）は付けない。この E2E の利用者は、ほかの spec と共有しない。
INSERT INTO departments (id, name, name_normalized, is_active, created_at, description, version, updated_at)
VALUES (
  '01JTE2E00000000000S0002561', '[E2E_TEST]部署561', '[e2e_test]部署561', 1,
  '2026-12-22T00:00:00.000Z', '', 1, '2026-12-22T00:00:00.000Z'
);

INSERT INTO clients (id, code, name, name_normalized, is_active, version, created_at, updated_at)
VALUES (
  '01JTE2E00000000000S0003561', 'QDS', 'テスト商事決定共有 [E2E_TEST]', 'テスト商事決定共有 [e2e_test]', 1, 1,
  '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
);

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000S0005561', 'e2euser_case561_sharer', 'e2euser_case561_sharer',
  'E2E決定共有の担当', 'テスト本名決定共有担当',
  'e2euser_case561_sharer@example.com', 'e2euser_case561_sharer@example.com',
  '01JTE2E00000000000S0002561', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000S0006561', 'e2euser_case561_replier', 'e2euser_case561_replier',
  'E2E決定共有の同僚', 'テスト本名決定共有同僚',
  'e2euser_case561_replier@example.com', 'e2euser_case561_replier@example.com',
  '01JTE2E00000000000S0002561', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000S0007561', 'e2euser_case561_reader', 'e2euser_case561_reader',
  'E2E決定共有の確認者', 'テスト本名決定共有確認者',
  'e2euser_case561_reader@example.com', 'e2euser_case561_reader@example.com',
  '01JTE2E00000000000S0002561', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

INSERT INTO users (
  id, login_id, login_id_normalized, display_name, legal_name,
  email, email_normalized, department_id, password_hash, must_change_password, is_active
)
SELECT
  '01JTE2E00000000000S0008561', 'e2euser_case561_outsider', 'e2euser_case561_outsider',
  'E2E決定共有の非参加者', 'テスト本名決定共有非参加者',
  'e2euser_case561_outsider@example.com', 'e2euser_case561_outsider@example.com',
  '01JTE2E00000000000S0002561', password_hash, 0, 1
FROM users WHERE login_id = 'e2euser_login_001';

-- 案件 A（QDS-261222-0001）
INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E00000000000S0010561', 'channel', '2026-12-22T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by
) VALUES (
  '01JTE2E00000000000S0010561', NULL, 'QDS-261222-0001', 'case:qds-261222-0001', '', 'private', 'case',
  '01JTE2E00000000000S0005561', 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', NULL, NULL
);

INSERT INTO cases (
  id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date,
  status, created_by, approved_by, version, created_at, updated_at
) VALUES (
  '01JTE2E00000000000S0011561', 'QDS-261222-0001', '01JTE2E00000000000S0003561', '01JTE2E00000000000S0003561',
  '01JTE2E00000000000S0010561', '01JTE2E00000000000S0012561', '[E2E_TEST]561空調更新の案件', '[E2E_TEST]決定事項の共有を確かめる案件',
  NULL, 'active', '01JTE2E00000000000S0005561', '01JTE2E00000000000S0005561', 1,
  '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
);

INSERT INTO case_departments (case_id, department_id)
VALUES ('01JTE2E00000000000S0011561', '01JTE2E00000000000S0002561');

-- 案件 B（QDS-261222-0002）
INSERT INTO rooms (id, kind, created_at)
VALUES ('01JTE2E00000000000S0020561', 'channel', '2026-12-22T00:00:00.000Z');

INSERT INTO channels (
  room_id, department_id, name, name_normalized, description, visibility, purpose,
  created_by, version, created_at, updated_at, deleted_at, deleted_by
) VALUES (
  '01JTE2E00000000000S0020561', NULL, 'QDS-261222-0002', 'case:qds-261222-0002', '', 'private', 'case',
  '01JTE2E00000000000S0005561', 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', NULL, NULL
);

INSERT INTO cases (
  id, case_number, number_client_id, client_id, channel_id, request_id, title, description, due_date,
  status, created_by, approved_by, version, created_at, updated_at
) VALUES (
  '01JTE2E00000000000S0021561', 'QDS-261222-0002', '01JTE2E00000000000S0003561', '01JTE2E00000000000S0003561',
  '01JTE2E00000000000S0020561', '01JTE2E00000000000S0022561', '[E2E_TEST]561照明交換の案件', '[E2E_TEST]確認中に終了する案件',
  NULL, 'active', '01JTE2E00000000000S0005561', '01JTE2E00000000000S0005561', 1,
  '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'
);

INSERT INTO case_departments (case_id, department_id)
VALUES ('01JTE2E00000000000S0021561', '01JTE2E00000000000S0002561');

INSERT INTO channel_members (channel_id, user_id, joined_at) VALUES
  ('01JTE2E00000000000S0010561', '01JTE2E00000000000S0005561', '2026-12-22T00:00:00.000Z'),
  ('01JTE2E00000000000S0010561', '01JTE2E00000000000S0006561', '2026-12-22T00:00:01.000Z'),
  ('01JTE2E00000000000S0010561', '01JTE2E00000000000S0007561', '2026-12-22T00:00:02.000Z'),
  ('01JTE2E00000000000S0020561', '01JTE2E00000000000S0005561', '2026-12-22T00:00:00.000Z'),
  ('01JTE2E00000000000S0020561', '01JTE2E00000000000S0006561', '2026-12-22T00:00:01.000Z');

-- スレッド：親（sharer）→ 返信（replier）。返信の本文には、引用・コードの囲み・リンクの記法と CR を含めない通常の文を使う
-- （特殊な記法の網羅は frontend の decision-share.markdown.test.tsx。ここは実サーバーでの保存と表示を確かめる）。
-- 案件 A の返信は reader を指名している（共有で元のメンションの宛先を引き継がず、通知も増えないことを確かめるため）
INSERT INTO messages (id, room_id, sender_id, sender_display_name, body, created_at, parent_message_id)
VALUES
  ('01JTE2E00000000000S0030561', '01JTE2E00000000000S0010561', '01JTE2E00000000000S0005561',
   'E2E決定共有の担当', '[E2E_TEST]561空調の見積もりはどちらにしますか', '2026-12-22T00:00:03.000Z', NULL),
  ('01JTE2E00000000000S0031561', '01JTE2E00000000000S0010561', '01JTE2E00000000000S0006561',
   'E2E決定共有の同僚', '@E2E決定共有の確認者 [E2E_TEST]561取り外しと搬出を含むB案にします', '2026-12-22T00:00:04.000Z', '01JTE2E00000000000S0030561'),
  ('01JTE2E00000000000S0040561', '01JTE2E00000000000S0020561', '01JTE2E00000000000S0005561',
   'E2E決定共有の担当', '[E2E_TEST]561照明の型番を決めましょう', '2026-12-22T00:00:03.000Z', NULL),
  ('01JTE2E00000000000S0041561', '01JTE2E00000000000S0020561', '01JTE2E00000000000S0006561',
   'E2E決定共有の同僚', '[E2E_TEST]561照明は省電力型にします', '2026-12-22T00:00:04.000Z', '01JTE2E00000000000S0040561');

-- reader は親まで読んだ状態から始める（共有の投稿だけが未読になることを確かめるため）
INSERT INTO read_positions (user_id, room_id, last_read_message_id, updated_at)
VALUES ('01JTE2E00000000000S0007561', '01JTE2E00000000000S0010561', '01JTE2E00000000000S0030561', '2026-12-22T00:00:05.000Z');

-- 案件 A の返信の指名（先頭の「@E2E決定共有の確認者」= UTF-16 で 0〜12）と、その通知（既読にしておき、共有の後も未読の通知が 0 のままかを見る）
INSERT INTO message_mentions (message_id, user_id, start, "end")
VALUES ('01JTE2E00000000000S0031561', '01JTE2E00000000000S0007561', 0, 12);

INSERT INTO notifications (id, user_id, kind, room_id, message_id, target_id, created_at, read_at)
VALUES (
  '01JTE2E00000000000S0050561', '01JTE2E00000000000S0007561', 'message.mentioned', '01JTE2E00000000000S0010561',
  '01JTE2E00000000000S0031561', '01JTE2E00000000000S0030561', '2026-12-22T00:00:04.000Z', '2026-12-22T00:00:05.000Z'
);
