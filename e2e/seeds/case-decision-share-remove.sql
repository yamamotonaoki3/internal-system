-- #561 E2E専用（e2e/case-decision-share.spec.ts）。案件 A（QDS-261222-0001）を開いている e2euser_case561_reader を、参加者から外したことにする
-- （確認画面の確かめで非参加と分かったときに、既存の資格の喪失の確定へ進むことを確かめる）。
-- 参加者の管理の画面を通すと、この E2E の利用者に管理の役割が要るため、参加の行だけをシードで消す。
DELETE FROM channel_members
WHERE channel_id = '01JTE2E00000000000S0010561'
  AND user_id = '01JTE2E00000000000S0007561';
