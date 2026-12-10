import { expect, it } from "vitest";
import * as rules from "./channel-rules";

const ARCHIVED = "2026-12-10T03:00:00.000Z";

it("#498 2-6 AC-8（AC-2・AC-3）: 種類・状態・版の順で物理削除の可否を判定する", () => {
  expect(rules.purgeDecision(null, 2)).toBe("not_found");
  for (const purpose of [
    "case",
    "department",
    "announcement",
    "company_general",
  ] as const) {
    for (const deletedAt of [ARCHIVED, null]) {
      for (const purging of [true, false]) {
        for (const version of [1, 2]) {
          expect(
            rules.purgeDecision({ purpose, deletedAt, purging, version }, 2),
          ).toBe("not_purgeable");
        }
      }
    }
  }
  expect(
    rules.purgeDecision(
      { purpose: "normal", deletedAt: ARCHIVED, purging: true, version: 2 },
      1,
    ),
  ).toBe("deleting");
  expect(
    rules.purgeDecision(
      { purpose: "normal", deletedAt: null, purging: false, version: 3 },
      2,
    ),
  ).toBe("restored");
  expect(
    rules.purgeDecision(
      { purpose: "normal", deletedAt: null, purging: false, version: 2 },
      2,
    ),
  ).toBe("not_archived");
  expect(
    rules.purgeDecision(
      { purpose: "normal", deletedAt: ARCHIVED, purging: false, version: 3 },
      2,
    ),
  ).toBe("version");
  expect(
    rules.purgeDecision(
      { purpose: "normal", deletedAt: ARCHIVED, purging: false, version: 2 },
      2,
    ),
  ).toBe("allowed");
});
