// シードの本名の暗号化（#524）。アプリは暗号化した値（ADR-0013）しか読めないため、E2E 用のシードが平文で入れた本名を、本番と同じ関数で暗号化する。
// scripts/db-local.ts は読み込むと実行されるため、判定と SQL の組み立てだけを切り出してテストできるようにする。
import {
  encryptLegalName,
  isValidPiiKey,
} from "../backend/src/lib/pii-crypto.ts";
import { LocalEnvironmentError } from "./local-env.ts";

/** 平文の本名を持つ、テスト用の利用者（testuser_・e2euser_）の行。暗号化済み（v1:）の行は除く（二重に暗号化しない） */
export const PLAIN_LEGAL_NAME_QUERY =
  "SELECT id, legal_name FROM users WHERE (login_id LIKE 'e2euser!_%' ESCAPE '!' OR login_id LIKE 'testuser!_%' ESCAPE '!') AND legal_name NOT LIKE 'v1:%'";

/** 暗号化は手元の D1 の development・test だけ。追加の引数（Cloudflare 上の DB を指す指定を含む）やほかの環境では、暗号化も流し込みもせず止める */
export function assertLocalSeedEnvironment(
  environment: string | undefined,
  extraOptions: string[],
): void {
  if (environment !== "development" && environment !== "test")
    throw new LocalEnvironmentError(
      "シードの本名の暗号化は development・test の手元の DB だけで行えます。",
    );
  if (extraOptions.length)
    throw new LocalEnvironmentError(
      "シードの流し込みに追加の引数は指定できません。",
    );
}

export type PlainLegalNameRow = Record<string, unknown>;

/** 平文の本名の行から、暗号化して書き戻す UPDATE 文を作る。鍵の値は、エラーの文にも出さない */
export async function buildEncryptStatements(
  rows: PlainLegalNameRow[],
  key: string | undefined,
): Promise<string[]> {
  const plainRows = rows.filter(
    (row) => !String(row.legal_name).startsWith("v1:"),
  );
  if (plainRows.length === 0) return [];
  if (key === undefined || !isValidPiiKey(key))
    throw new LocalEnvironmentError(
      "PII_ENCRYPTION_KEY を .env.<環境> に設定してください（値は表示しません）。",
    );
  const statements: string[] = [];
  for (const row of plainRows) {
    const id = String(row.id);
    if (!/^[A-Za-z0-9]+$/.test(id))
      throw new Error("利用者IDの形式が不正です。");
    const encrypted = await encryptLegalName(String(row.legal_name), key, id);
    statements.push(
      `UPDATE users SET legal_name = '${encrypted}' WHERE id = '${id}';`,
    );
  }
  return statements;
}
