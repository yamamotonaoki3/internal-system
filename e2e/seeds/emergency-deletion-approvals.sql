-- #482 c2 専用。利用者と投稿は announcement-moderation-482.sql で用意し、共通の後始末で消す。
INSERT INTO emergency_deletion_requests (id, message_id, requested_by, reason, status, created_at) VALUES
  ('01JTE2E0000000000048200201', '01JTE2E0000000000048200159', '01JTE2E0000000000048200006', '[E2E_TEST]#482 承認用の理由', 'pending', '2026-12-09T00:00:00.000Z'),
  ('01JTE2E0000000000048200202', '01JTE2E0000000000048200158', '01JTE2E0000000000048200006', '[E2E_TEST]#482 却下用の理由', 'pending', '2026-12-09T00:00:00.000Z');
