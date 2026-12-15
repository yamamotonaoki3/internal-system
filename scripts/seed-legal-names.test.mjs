// #524：シードの本名の暗号化（development・test の手元の D1 だけ）。
// 期待：対象の環境は development・test だけ（remote・production・そのほかは暗号化も流し込みもせず止める）／
//   平文の本名だけを本番と同じ形（encryptLegalName）で暗号化し、暗号化済みの行は触らない（二重に暗号化しない）／
//   鍵が無い・不正なときは項目の名前だけを示して止める（鍵の値は出さない）。
// 実行：node --test scripts/seed-legal-names.test.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import {
  decryptLegalName,
  encryptLegalName,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError } from "./local-env.ts";
import {
  PLAIN_LEGAL_NAME_QUERY,
  assertLocalSeedEnvironment,
  buildEncryptStatements,
} from "./seed-legal-names.ts";

// テスト専用の使い捨ての鍵（実際の環境の鍵ではない）
const key = randomBytes(32).toString("base64url");

test("#524 AC-2: development と test の手元の D1 だけを対象にする", () => {
  assert.doesNotThrow(() => assertLocalSeedEnvironment("development", []));
  assert.doesNotThrow(() => assertLocalSeedEnvironment("test", []));
});

test("#524 AC-2: remote・production・そのほかの環境は、暗号化も流し込みもせず止める", () => {
  for (const environment of ["production", "staging", "", undefined]) {
    assert.throws(
      () => assertLocalSeedEnvironment(environment, []),
      LocalEnvironmentError,
    );
  }
  for (const option of ["--persist-to", "--env", "production"]) {
    assert.throws(
      () => assertLocalSeedEnvironment("development", [option]),
      LocalEnvironmentError,
    );
  }
});

test("#524 AC-2: 平文の本名を本番と同じ形で暗号化し、行の識別子を AAD にして復号できる", async () => {
  const [statement] = await buildEncryptStatements(
    [{ id: "abc123", legal_name: "テスト太郎" }],
    key,
  );
  const match =
    /^UPDATE users SET legal_name = '(v1:[A-Za-z0-9_:-]+)' WHERE id = 'abc123';$/.exec(
      statement,
    );
  assert.ok(match);
  assert.equal(await decryptLegalName(match[1], key, "abc123"), "テスト太郎");
});

test("#524 AC-3: すでに暗号化済みの行は触らない（二重に暗号化しない）", async () => {
  const encrypted = await encryptLegalName("テスト太郎", key, "u1");
  assert.deepEqual(
    await buildEncryptStatements([{ id: "u1", legal_name: encrypted }], key),
    [],
  );
});

test("#524 AC-3: 平文の行を探す問い合わせは暗号化済みの行（v1:）を除き、テスト用の利用者だけを対象にする", () => {
  assert.match(PLAIN_LEGAL_NAME_QUERY, /legal_name NOT LIKE 'v1:%'/);
  assert.match(PLAIN_LEGAL_NAME_QUERY, /e2euser!_%/);
  assert.match(PLAIN_LEGAL_NAME_QUERY, /testuser!_%/);
});

test("#524 AC-2: 鍵が無い・不正なときは項目の名前だけを示して止め、鍵の値は出さない", async () => {
  const rows = [{ id: "u1", legal_name: "テスト太郎" }];
  for (const bad of [undefined, "", "短すぎる鍵"]) {
    await assert.rejects(
      () => buildEncryptStatements(rows, bad),
      (error) => {
        assert.ok(error instanceof LocalEnvironmentError);
        assert.match(error.message, /PII_ENCRYPTION_KEY/);
        if (bad) assert.ok(!error.message.includes(bad));
        return true;
      },
    );
  }
});

test("#524: 平文の行が無ければ、鍵が無くても何もしない", async () => {
  assert.deepEqual(await buildEncryptStatements([], undefined), []);
});

test("#524: 利用者IDが英数字以外なら、SQL を組み立てず止める", async () => {
  await assert.rejects(
    () => buildEncryptStatements([{ id: "a'; --", legal_name: "x" }], key),
    /利用者IDの形式が不正/,
  );
});
