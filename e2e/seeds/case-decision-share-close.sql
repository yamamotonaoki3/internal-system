-- #561 E2E専用（e2e/case-decision-share.spec.ts）。確認画面を開いている間に、別の社員が案件 B（QDS-261222-0002）を終了したことにする。
-- 終了の操作（案件の管理の画面）を通すと、この E2E の利用者に管理の役割が要るため、状態だけをシードで変える（cases-conversation.sql の終了の案件と同じ扱い）。
UPDATE cases
SET status = 'closed', version = version + 1, updated_at = '2026-12-22T00:10:00.000Z'
WHERE id = '01JTE2E00000000000S0021561' AND case_number = 'QDS-261222-0002';
