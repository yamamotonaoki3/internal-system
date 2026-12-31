// #551（151-b）変異検査で残った変異を捉える：案件のアーカイブ（EP-5-21）の archiveCase が、応答の形（id・archivedAt）を確かめること。
// 期待値は EP-5-21 の応答（{ id, archivedAt }）から決める。形の合わない応答を成功として扱わない。API は MSW。データは架空（[UNIT_TEST]）。
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { caseId } from "../../../test/case-handlers";
import { server } from "../../../test/server";
import { archiveCase } from "./case-api";

const CASE_ID = caseId(551);
const ARCHIVED_AT = "2026-12-29T00:00:00.000Z";

function respondArchive(body: Record<string, unknown>) {
  const posts: { path: string; body: unknown }[] = [];
  server.use(
    http.post("/api/cases/:caseId/delete", async ({ request }) => {
      posts.push({
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      return HttpResponse.json(body);
    }),
  );
  return posts;
}

describe("#551 EP-5-21 archiveCase の応答の形", () => {
  it("#551 AC-2: 応答の id・archivedAt を返す", async () => {
    const posts = respondArchive({ id: CASE_ID, archivedAt: ARCHIVED_AT });
    await expect(
      archiveCase(CASE_ID, { reason: "[UNIT_TEST]551理由" }),
    ).resolves.toEqual({ id: CASE_ID, archivedAt: ARCHIVED_AT });
    expect(posts).toEqual([
      {
        path: `/api/cases/${CASE_ID}/delete`,
        body: { reason: "[UNIT_TEST]551理由" },
      },
    ]);
  });

  it.each([
    ["archivedAt が無い", { id: CASE_ID }, "archivedAt"],
    ["id が無い", { archivedAt: ARCHIVED_AT }, "id"],
  ])(
    "#551 AC-2: 応答に%s（形が合わない）ときは、成功として扱わない（応答の検証の誤りで、欠けた項目を指す）",
    async (_label, body, missing) => {
      const posts = respondArchive(body);
      const error = await archiveCase(CASE_ID, {}).then(
        () => null,
        (reason: unknown) => reason,
      );
      // 理由なしの送信は1回だけ届いている（送る前の失敗・通信の失敗と区別する）
      expect(posts).toEqual([
        { path: `/api/cases/${CASE_ID}/delete`, body: {} },
      ]);
      expect(error).toBeInstanceOf(ZodError);
      expect((error as ZodError).issues.map((issue) => issue.path)).toEqual([
        [missing],
      ]);
    },
  );
});
