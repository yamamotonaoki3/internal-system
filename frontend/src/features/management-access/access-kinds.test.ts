// #506 AC-1・AC-2（506-a・506-b。C-240 の 5）：資格を失ったときの文は、画面の種類ごとに決まった 1 文で、名前や中身を入れない。
import { describe, expect, it } from "vitest";
import {
  accessCheckingText,
  accessLostState,
  accessLostText,
  accessRetryText,
  isAccessKind,
  reviewTargetLostText,
} from "./access-kinds";

describe("#506 AC-1 資格の喪失の文", () => {
  it.each([
    ["department", "部署を管理"],
    ["channelFolder", "共通フォルダを管理"],
    ["channelManage", "チャンネルを管理"],
    ["channelRequestReview", "チャンネル作成を承認"],
    ["caseRequestReview", "案件作成を承認"],
  ] as const)("#506 AC-1 %s の文と、履歴の印", (kind, label) => {
    expect(accessLostText(kind)).toBe(
      `${label}する権限がなくなったため、ホームに移りました。`,
    );
    expect(accessCheckingText(kind)).toBe(`${label}する権限を確認しています`);
    expect(accessRetryText(kind)).toBe(`${label}する権限をもう一度確認する`);
    expect(accessLostState(kind)).toEqual({ managementAccessLost: kind });
    expect(isAccessKind(kind)).toBe(true);
  });

  it("#506 AC-1 決まった種類だけを、画面の種類とみなす", () => {
    expect(isAccessKind("unknown")).toBe(false);
    expect(isAccessKind("toString")).toBe(false);
  });

  it("#506 AC-2 申請 1 件を失ったときの文は、申請の名前を含まない", () => {
    expect(reviewTargetLostText()).toBe(
      "この申請は審査できなくなったため、閉じました",
    );
  });
});
