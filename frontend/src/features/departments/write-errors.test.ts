import { describe, expect, it } from "vitest";
import {
  describeWriteError,
  isDepartmentAccessDenied,
  NotSentError,
} from "./write-errors";

const failure = (status: number, code: string, message = "") => ({
  status,
  code,
  message,
});

describe("#154 AC-1 部署の管理の資格を失ったかの判定", () => {
  it.each([
    ["FORBIDDEN の応答", failure(403, "FORBIDDEN"), true],
    ["再認証の要求", failure(403, "REAUTH_REQUIRED"), false],
    ["利用者の食い違い", failure(409, "SESSION_USER_MISMATCH"), false],
    ["API でない失敗", new Error("[UNIT_TEST]154c"), false],
    ["失敗なし", null, false],
  ])("%sのとき %s", (_name, error, denied) => {
    expect(isDepartmentAccessDenied(error)).toBe(denied);
  });
});

describe("#154 AC-1 部署の書き込みの失敗の文", () => {
  it.each([
    [
      "権限の喪失",
      failure(403, "FORBIDDEN"),
      "部署を管理する権限がありません。",
    ],
    [
      "再認証の期限切れ",
      failure(403, "REAUTH_REQUIRED"),
      "再認証の有効期間が切れました。もう一度操作してください。",
    ],
    [
      "対象なし",
      failure(404, "NOT_FOUND"),
      "対象が見つかりません。一覧を読み込み直してください。",
    ],
    [
      "競合",
      failure(409, "CONFLICT", "[UNIT_TEST]競合154c"),
      "[UNIT_TEST]競合154c",
    ],
    [
      "入力の誤り",
      failure(422, "VALIDATION_ERROR"),
      "入力内容を確かめてください。",
    ],
    [
      "サーバーの失敗",
      failure(500, "INTERNAL_ERROR"),
      "保存できませんでした。時間をおいて、もう一度お試しください。",
    ],
  ])("%sは決めた文にする", (_name, error, message) => {
    expect(describeWriteError(error)).toBe(message);
  });

  it("送っていない操作はその理由を返し、想定外の失敗は null にする", () => {
    expect(describeWriteError(new NotSentError())).toBe(
      "再認証が完了しなかったため、操作は実行していません",
    );
    expect(describeWriteError(new Error("[UNIT_TEST]154c"))).toBeNull();
  });
});
