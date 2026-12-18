// #151（レビュー2回目 S2）：本人のアーカイブで捨てるのは、その案件の概要だけ。データは架空。
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { caseKeys } from "../api/query-keys";
import { forgetCaseSummary } from "./useCaseWrites";

const USER = "testuser_summary_001";
const CASE = "case_summary_001";

describe("#151 AC-13 S2 概要を捨てる", () => {
  it("#151 AC-13 S2: その案件の概要のキーちょうどだけを捨て、下位のキーと、ほかの案件の概要は残す", async () => {
    const client = new QueryClient();
    const child = [...caseKeys.summary(USER, CASE), "testuser_child"];
    client.setQueryData(caseKeys.summary(USER, CASE), 1);
    client.setQueryData(child, 2);
    client.setQueryData(caseKeys.summary(USER, "case_summary_002"), 3);
    await forgetCaseSummary(client, USER, CASE);
    expect(client.getQueryData(caseKeys.summary(USER, CASE))).toBeUndefined();
    expect(client.getQueryData(child)).toBe(2);
    expect(
      client.getQueryData(caseKeys.summary(USER, "case_summary_002")),
    ).toBe(3);
  });
});
