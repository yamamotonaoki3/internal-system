import { describe, expect, it } from "vitest";
import { buildReassignInput } from "./reassign-selection";

const base = {
  toDepartmentId: "01JTE2E00000000000154C0010",
  version: 3,
  expectedCaseCount: 101,
  expectedRequestCount: 0,
  targetToken: "0".repeat(64),
};
const alternate = "01JTE2E00000000000154C0020";

describe("#154 AC-1 付け替えの入力", () => {
  it("一括と同じ個別指定を省き、残る種類とIDを付け替え先に対応させる", () => {
    const id = "01JTE2E00000000000154C0030";
    expect(
      buildReassignInput(base, [
        { kind: "case", id, toDepartmentId: base.toDepartmentId },
        { kind: "case_request", id, toDepartmentId: alternate },
      ]),
    ).toEqual({
      kind: "ready",
      input: {
        ...base,
        overrides: [{ kind: "case_request", id, toDepartmentId: alternate }],
      },
    });
  });

  it("一括と異なる個別指定が100件なら送り、101件なら誤りを出す", () => {
    const choices = Array.from({ length: 101 }, (_, index) => ({
      kind: "case" as const,
      id: `01JTE2E00000000000154C0${String(index).padStart(3, "0")}`,
      toDepartmentId: alternate,
    }));
    expect(buildReassignInput(base, choices.slice(1))).toEqual({
      kind: "ready",
      input: { ...base, overrides: choices.slice(1) },
    });
    expect(buildReassignInput(base, choices)).toMatchObject({
      kind: "too_many_overrides",
    });
  });
});
