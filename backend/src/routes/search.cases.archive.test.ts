// #151（151-b）B-8・B-9・B-10：アーカイブ中の案件は、案件の検索（EP-4-02）と類似件名の確認（EP-5-5）に出ない。
// B-8：件名・番号・取引先名のどの一致でも、アーカイブした案件は検索に出ない（全体管理者にも）。
// B-9：limit=1 で次ページをたどっても、アーカイブした案件が混ざらず、ほかの案件に重複・欠落がない。
// B-10：アーカイブした案件は、類似件名の確認（申請・再編集）の「似た案件」に数えない。
// データは架空（testuser_casereq_・[UNIT_TEST]・@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import { archiveCaseRoom } from "../../test/case-archive-fixtures";
import {
  cleanupCaseTestData,
  joinedAt,
  seedCase,
  type SeededCase,
} from "../../test/case-fixtures";
import {
  BASE,
  setupCaseWorld,
  type CaseWorld,
} from "../../test/case-request-fixtures";
import {
  cleanupCaseTitleIndex,
  runCaseTitleIndexStatements,
} from "../../test/search-case-fixtures";
import { cleanupSearchIndex } from "../../test/search-fixtures";

const KEY = "[UNIT_TEST]151B若草会館";

let w: CaseWorld;
let seeded: SeededCase[];
let archived: SeededCase;

type Page = { items: { id: string }[]; nextCursor: string | null };

const search = (query: Record<string, string>, token: string) =>
  apiRequest(
    "GET",
    `/api/search/cases?${new URLSearchParams(query).toString()}`,
    { token },
  );

async function idsOf(query: Record<string, string>, token: string) {
  const res = await search(query, token);
  expect(res.status).toBe(200);
  return ((await res.json()) as Page).items.map((i) => i.id);
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  w = await setupCaseWorld();
  seeded = [];
  for (let i = 0; i < 4; i += 1) {
    seeded.push(
      await seedCase({
        n: 1990 + i,
        clientId: w.clientA.id,
        code: "QZA",
        title: `${KEY}の案件${i}`,
        createdBy: w.memberS1.id,
        departmentIds: [w.deptS.id],
        members: [{ userId: w.memberS1.id, joinedAt: joinedAt(1) }],
      }),
    );
  }
  archived = seeded[1]!;
  for (const s of seeded) await runCaseTitleIndexStatements(s.id);
  await archiveCaseRoom(archived.roomId, w.ownerS.id);
});

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await cleanupSearchIndex();
  } finally {
    await cleanupCaseTestData();
    await cleanupCaseTitleIndex();
  }
});

describe("#151 AC-5 B-8 アーカイブ中の案件は検索に出ない", () => {
  it.each([
    ["件名の一致", () => ({ q: KEY })],
    ["案件番号の一致", () => ({ q: archived.caseNumber })],
  ])(
    "#151 AC-5 B-8: %s でも、アーカイブした案件は出ない（全体管理者・一般・オーナー）",
    async (_n, query) => {
      for (const token of [w.admin.token, w.memberS1.token, w.ownerS.token]) {
        const ids = await idsOf(query(), token);
        expect(ids).not.toContain(archived.id);
      }
      const ids = await idsOf({ q: KEY }, w.memberS1.token);
      expect(ids).toEqual(
        expect.arrayContaining(
          seeded.filter((s) => s !== archived).map((s) => s.id),
        ),
      );
    },
  );

  it("#151 AC-5 B-9: limit=1 で最後までたどっても、アーカイブした案件は出ず、ほかの案件は重複も欠落もない", async () => {
    const collected: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const query: Record<string, string> = { q: KEY, limit: "1" };
      if (cursor) query.cursor = cursor;
      const res = await search(query, w.memberS1.token);
      expect(res.status).toBe(200);
      const page = (await res.json()) as Page;
      collected.push(...page.items.map((i) => i.id));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(collected).not.toContain(archived.id);
    expect([...collected].sort()).toEqual(
      seeded
        .filter((s) => s !== archived)
        .map((s) => s.id)
        .sort(),
    );
  });
});

describe("#151 AC-5 B-10 アーカイブ中の案件は、類似件名に数えない", () => {
  it("#151 AC-5 B-10: アーカイブした案件と同じ取引先・同じ件名は、似た案件がない（進行中の同名は数える）", async () => {
    const title = `${KEY}の案件1`;
    const res = await apiRequest(
      "GET",
      `${BASE}/similar-title?${new URLSearchParams({ clientId: w.clientA.id, title }).toString()}`,
      { token: w.memberS1.token },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { hasSimilar: boolean }).hasSimilar).toBe(
      false,
    );
    const live = `${KEY}の案件2`;
    const res2 = await apiRequest(
      "GET",
      `${BASE}/similar-title?${new URLSearchParams({ clientId: w.clientA.id, title: live }).toString()}`,
      { token: w.memberS1.token },
    );
    expect(((await res2.json()) as { hasSimilar: boolean }).hasSimilar).toBe(
      true,
    );
  });
});
