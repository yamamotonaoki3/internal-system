// #418: 2-7 の HTTP 契約・業務結果を実際のアプリ入口と隔離 D1 で確かめる。
// 競合の全分岐は Service、SQL のその時点の資格と原子性は Repository のテストが担当する。
import { env } from "cloudflare:workers";
import { AUDIT_ACTIONS } from "../lib/audit-actions";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import { makeOwner } from "../../test/department-fixtures";
import { ROLE_IDS } from "../lib/permissions";
import {
  FOLDER_MESSAGES,
  FOLDER_NOW,
  FOLDER_TAG,
  cleanupFolderScenario,
  createFolder,
  expectFolderAudit,
  folderAudits,
  folderChannel,
  folderCursor,
  folderItemPath,
  folderListPath,
  folderPage,
  folderPath,
  folderRow,
  folderScenario,
  folderState,
  putFolderChannel,
  type Folder,
  type FolderScenario,
} from "../../test/channel-folder-api-fixtures";
import { testId } from "../../test/role-fixtures";

let s: FolderScenario;
beforeEach(async () => {
  s = await folderScenario();
});
afterEach(cleanupFolderScenario);

it("#154 C-143(2)・2-7 AC-1: 実際に無効化した後も、全体管理者は共通フォルダを作成・改名・削除できる", async () => {
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET department_id = ? WHERE id = ?").bind(
      s.a.id,
      s.otherOwner.userId,
    ),
    env.DB.prepare(
      "DELETE FROM user_role_assignments WHERE department_id = ? AND role_id = ?",
    ).bind(s.b.id, ROLE_IDS.owner),
    env.DB.prepare(
      "UPDATE sessions SET reauthenticated_at = ? WHERE user_id = ?",
    ).bind(new Date().toISOString(), s.admin.userId),
  ]);
  await makeOwner(s.admin.userId, s.b.id);
  const disabled = await apiRequest(
    "POST",
    `/api/admin/departments/${s.b.id}/deactivate`,
    {
      token: s.admin.token,
      body: { version: 1 },
    },
  );
  expect(disabled.status).toBe(200);
  const folder = await createFolder(s.b.id, s.admin.token, "無効化後154");
  const renamed = await rename(
    folder,
    `${FOLDER_TAG}無効化後154改名`,
    s.admin.token,
  );
  expect(renamed.status).toBe(200);
  expect(await folderRow(folder.id)).toMatchObject({
    name: `${FOLDER_TAG}無効化後154改名`,
  });
  expect(
    (
      await apiRequest("DELETE", folderPath(folder.id), {
        token: s.admin.token,
      })
    ).status,
  ).toBe(204);
  expect(await folderRow(folder.id)).toBeNull();
});

const rename = (
  folder: Folder,
  name: string,
  token = s.owner.token,
  version = folder.version,
) =>
  apiRequest("PATCH", folderPath(folder.id), {
    token,
    body: { name, version },
  });
const move = (
  folder: Folder,
  direction: "up" | "down",
  token = s.owner.token,
  version = folder.version,
) =>
  apiRequest("POST", `${folderPath(folder.id)}/move`, {
    token,
    body: { direction, version },
  });

describe("#418 2-7 AC-1・AC-8・AC-9: フォルダの作成・改名", () => {
  it("#418 2-7 AC-1・AC-9: API01 自部署のオーナーの作成は201、全角を含む前後空白だけを除き4項目を返す", async () => {
    const response = await apiRequest("POST", folderListPath(s.a.id), {
      token: s.owner.token,
      body: { name: "　 [UNIT_TEST_418]APIＡＢＣ共有　 " },
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Folder;
    expect(body).toEqual({
      id: expect.any(String),
      name: "[UNIT_TEST_418]APIＡＢＣ共有",
      sortOrder: 1,
      version: 1,
    });
    expect(body.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(await folderRow(body.id)).toMatchObject({
      department_id: s.a.id,
      name: "[UNIT_TEST_418]APIＡＢＣ共有",
      name_key: "[unit_test_418]apiａｂｃ共有",
      sort_order: 1,
      version: 1,
    });
  });

  it("#418 2-7 AC-1: API02 全体管理者は会社直属に201、オーナーと一般社員は403", async () => {
    const folder = await createFolder(null, s.admin.token, "会社");
    expect(await folderRow(folder.id)).toMatchObject({ department_id: null });
    for (const token of [s.owner.token, s.member.token]) {
      const response = await apiRequest("POST", folderListPath(null), {
        token,
        body: { name: `${FOLDER_TAG}拒否` },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN" });
    }
  });

  it("#418 2-7 AC-1・AC-9: API03 改名200は版を1増やし、旧版409では状態と監査を変えない", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "改名前");
    const response = await rename(folder, "　[UNIT_TEST_418]API変更後　");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: folder.id,
      name: "[UNIT_TEST_418]API変更後",
      sortOrder: 1,
      version: 2,
    });
    const before = await folderState();
    const stale = await rename(folder, "旧画面の変更");
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: "CONFLICT",
      message: FOLDER_MESSAGES.version,
    });
    expect(await folderState()).toEqual(before);
  });

  it("#418 2-7 AC-1: API08 無効な部署でも全体管理者は作成・削除できる", async () => {
    await env.DB.prepare("UPDATE departments SET is_active = 0 WHERE id = ?")
      .bind(s.b.id)
      .run();
    const folder = await createFolder(s.b.id, s.admin.token, "無効部署");
    const response = await apiRequest("DELETE", folderPath(folder.id), {
      token: s.admin.token,
    });
    expect(response.status).toBe(204);
    expect(await folderRow(folder.id)).toBeNull();
  });

  it.each([
    "",
    "　 \t　",
    "あ".repeat(51),
    "a\nb",
    "a\u0000b",
    "a\u007fb",
    "😀".repeat(26),
  ])(
    "#418 2-7 AC-9: API14 名前の境界外・制御文字 %j は422 fields=nameで保存しない",
    async (name) => {
      const before = await folderState();
      const response = await apiRequest("POST", folderListPath(s.a.id), {
        token: s.owner.token,
        body: { name },
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["name"],
      });
      expect(await folderState()).toEqual(before);
    },
  );

  it("#418 2-7 AC-9: API14 50コード単位の名前を受け付け、同じ範囲の大小文字違いは409、他部署は201", async () => {
    for (const name of [
      "[UNIT_TEST_418]API" + "あ".repeat(32),
      "[UNIT_TEST_418]API" + "😀".repeat(16),
    ]) {
      const response = await apiRequest("POST", folderListPath(s.a.id), {
        token: s.owner.token,
        body: { name },
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({ name });
    }
    const first = await apiRequest("POST", folderListPath(s.a.id), {
      token: s.owner.token,
      body: { name: "[UNIT_TEST_418]APIAlpha" },
    });
    expect(first.status).toBe(201);
    const before = await folderState();
    const duplicate = await apiRequest("POST", folderListPath(s.a.id), {
      token: s.owner.token,
      body: { name: "　[UNIT_TEST_418]APIaLPHA　" },
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({
      code: "CONFLICT",
      message: FOLDER_MESSAGES.duplicate,
    });
    expect(await folderState()).toEqual(before);
    expect(
      (
        await apiRequest("POST", folderListPath(s.b.id), {
          token: s.otherOwner.token,
          body: { name: "[UNIT_TEST_418]APIAlpha" },
        })
      ).status,
    ).toBe(201);
    const another = await createFolder(s.a.id, s.owner.token, "重複改名");
    expect((await rename(another, "[UNIT_TEST_418]APIALPHA")).status).toBe(409);
    for (const name of ["", "あ".repeat(51), "a\nb"]) {
      const response = await rename(another, name);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["name"],
      });
    }
    const company = await apiRequest("POST", folderListPath(null), {
      token: s.admin.token,
      body: { name: "[UNIT_TEST_418]APICompanyAlpha" },
    });
    expect(company.status).toBe(201);
    const companyDuplicate = await apiRequest("POST", folderListPath(null), {
      token: s.admin.token,
      body: { name: "　[UNIT_TEST_418]APIcompanyALPHA　" },
    });
    expect(companyDuplicate.status).toBe(409);
    expect(await companyDuplicate.json()).toMatchObject({
      code: "CONFLICT",
      message: FOLDER_MESSAGES.duplicate,
    });
  });

  it("#418 2-7 AC-9: API15 句読点を含む名前は入力した文字列のまま保存し、他の行を変えない", async () => {
    const other = await createFolder(s.a.id, s.owner.token, "既存");
    const original = await folderRow(other.id);
    const name = `${FOLDER_TAG}' ; -- % _ OR 1=1`;
    const response = await apiRequest("POST", folderListPath(s.a.id), {
      token: s.owner.token,
      body: { name },
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as Folder;
    expect(await folderRow(created.id)).toMatchObject({
      name,
      name_key: "[unit_test_418]api' ; -- % _ or 1=1",
    });
    expect(await folderRow(other.id)).toEqual(original);
  });
});

describe("#418 2-7 AC-3・AC-4・AC-5・AC-7: チャンネルの所属", () => {
  it("#418 2-7 AC-1・AC-4: API04 公開・非公開・部署専用を入れられ、お知らせ409、案件・他部署・アーカイブ・不存在は同じ404", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "所属");
    const normal = await folderChannel(s.a.id, "公開");
    const privateId = await folderChannel(s.a.id, "非公開", {
      visibility: "private",
    });
    for (const channel of [normal, privateId, s.a.dedicatedChannelId])
      await putFolderChannel(folder.id, channel, s.owner.token);
    const before = await folderState();
    const announcement = await apiRequest(
      "PUT",
      folderItemPath(folder.id, s.a.announcementChannelId),
      { token: s.owner.token },
    );
    expect(announcement.status).toBe(409);
    expect(await announcement.json()).toMatchObject({
      code: "CONFLICT",
      message: FOLDER_MESSAGES.announcement,
    });
    const forbiddenChannels = [
      await folderChannel(s.a.id, "案件", { purpose: "case" }),
      await folderChannel(s.b.id, "他部署"),
      await folderChannel(s.a.id, "アーカイブ", { archived: true }),
      testId("418MISSING"),
    ];
    for (const channel of forbiddenChannels) {
      const response = await apiRequest(
        "PUT",
        folderItemPath(folder.id, channel),
        { token: s.owner.token },
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: "NOT_FOUND",
        message: "チャンネルが見つかりません",
      });
    }
    expect(await folderState()).toEqual(before);
  });

  it("#418 2-7 AC-4・AC-5: API05 外す操作は204、すでに非所属なら404で監査を増やさない", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "解除");
    const channel = await folderChannel(s.a.id, "解除対象");
    await putFolderChannel(folder.id, channel, s.owner.token);
    const response = await apiRequest(
      "DELETE",
      folderItemPath(folder.id, channel),
      { token: s.owner.token },
    );
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    const before = await folderState();
    const missing = await apiRequest(
      "DELETE",
      folderItemPath(folder.id, channel),
      { token: s.owner.token },
    );
    expect(missing.status).toBe(404);
    expect(await folderState()).toEqual(before);
    expect(
      (await folderPage(s.a.id, s.member.token)).unfiledChannels.map(
        (item) => item.id,
      ),
    ).toContain(channel);
  });

  it("#418 2-7 AC-7: API06 フォルダ削除204でもチャンネル・参加は残り、フォルダなしへ戻る", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "削除");
    const channel = await folderChannel(s.a.id, "残す", {
      members: [s.member.userId],
    });
    await putFolderChannel(folder.id, channel, s.owner.token);
    expect(
      (
        await apiRequest("DELETE", folderPath(folder.id), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(204);
    const page = await folderPage(s.a.id, s.member.token);
    expect(page.items.map((item) => item.id)).not.toContain(folder.id);
    expect(page.unfiledChannels).toContainEqual({
      id: channel,
      name: `${FOLDER_TAG}残す`,
      visibility: "public",
      purpose: "normal",
      joined: true,
    });
    expect(
      await env.DB.prepare(
        "SELECT channel_id FROM channel_members WHERE channel_id = ? AND user_id = ?",
      )
        .bind(channel, s.member.userId)
        .first(),
    ).not.toBeNull();
    expect(
      await env.DB.prepare("SELECT id FROM rooms WHERE id = ?")
        .bind(channel)
        .first(),
    ).not.toBeNull();
  });

  it("#418 2-7 AC-4: API12 別のフォルダへ入れると元から外れ、所属は1つだけになる", async () => {
    const first = await createFolder(s.a.id, s.owner.token, "移動元");
    const second = await createFolder(s.a.id, s.owner.token, "移動先");
    const channel = await folderChannel(s.a.id, "移す");
    await putFolderChannel(first.id, channel, s.owner.token);
    await putFolderChannel(second.id, channel, s.owner.token);
    const page = await folderPage(s.a.id, s.member.token);
    expect(page.items.find((item) => item.id === first.id)?.channels).toEqual(
      [],
    );
    expect(
      page.items
        .find((item) => item.id === second.id)
        ?.channels.map((item) => item.id),
    ).toEqual([channel]);
    expect(
      (
        await env.DB.prepare(
          "SELECT folder_id FROM channel_folder_items WHERE channel_id = ?",
        )
          .bind(channel)
          .all()
      ).results,
    ).toEqual([{ folder_id: second.id }]);
  });
});

describe("#418 2-7 AC-2・AC-8: 共通の並びと再認証不要", () => {
  it("#418 2-7 AC-2: API09 社員2人のフォルダの並びは同じ", async () => {
    const first = await createFolder(s.a.id, s.owner.token, "先");
    const second = await createFolder(s.a.id, s.owner.token, "後");
    for (const token of [s.member.token, s.second.token]) {
      expect(
        (await folderPage(s.a.id, token)).items.map(
          ({ id, sortOrder, version }) => ({ id, sortOrder, version }),
        ),
      ).toEqual([
        { id: first.id, sortOrder: 1, version: 1 },
        { id: second.id, sortOrder: 2, version: 1 },
      ]);
    }
  });

  it("#418 2-7 AC-2: API19 上下移動は隣と順序を交換し、端・旧版は409で変えない", async () => {
    const first = await createFolder(s.a.id, s.owner.token, "上");
    const second = await createFolder(s.a.id, s.owner.token, "下");
    const before = await folderState();
    const edge = await move(first, "up");
    expect(edge.status).toBe(409);
    expect(await edge.json()).toMatchObject({
      code: "CONFLICT",
      message: FOLDER_MESSAGES.edge,
    });
    expect(await folderState()).toEqual(before);
    const moved = await move(first, "down");
    expect(moved.status).toBe(200);
    const result = (await moved.json()) as {
      items: { id: string; sortOrder: number; version: number }[];
    };
    expect(Object.keys(result)).toEqual(["items"]);
    expect([...result.items].sort((a, b) => a.sortOrder - b.sortOrder)).toEqual(
      [
        { id: second.id, sortOrder: 1, version: 2 },
        { id: first.id, sortOrder: 2, version: 2 },
      ],
    );
    const after = await folderState();
    expect((await move(first, "up")).status).toBe(409);
    expect(await folderState()).toEqual(after);
    const reverse = await move({ ...first, version: 2 }, "up");
    expect(reverse.status).toBe(200);
    expect(
      (await folderPage(s.a.id, s.member.token)).items.map((item) => item.id),
    ).toEqual([first.id, second.id]);
    expect((await move({ ...second, version: 3 }, "down")).status).toBe(409);
  });

  it("#418 2-7 AC-8: API13 再認証していないセッションで管理7操作が成功する", async () => {
    const first = await createFolder(s.a.id, s.owner.token, "再認証なし1");
    await createFolder(s.a.id, s.owner.token, "再認証なし2");
    expect(
      (await folderPage(s.a.id, s.owner.token, "?view=manage")).canManage,
    ).toBe(true);
    expect((await rename(first, `${FOLDER_TAG}再認証なし改名`)).status).toBe(
      200,
    );
    const channel = await folderChannel(s.a.id, "再認証なし");
    await putFolderChannel(first.id, channel, s.owner.token);
    expect(
      (
        await apiRequest("DELETE", folderItemPath(first.id, channel), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(204);
    expect((await move({ ...first, version: 2 }, "down")).status).toBe(200);
    expect(
      (
        await apiRequest("DELETE", folderPath(first.id), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(204);
  });
});

describe("#418 2-7 AC-1・AC-2: 入力と監査", () => {
  it("#418 2-7 AC-1・AC-2: API16 不存在部署404、破損・範囲違い・非数字カーソルとlimit101は422、100は成功", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "ページ");
    expect(
      (
        await apiRequest("GET", folderListPath(testId("418NODEPT")), {
          token: s.admin.token,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await apiRequest("POST", folderListPath(testId("418NODEPT")), {
          token: s.admin.token,
          body: { name: "不存在" },
        })
      ).status,
    ).toBe(404);
    for (const cursor of [
      "壊れたカーソル",
      folderCursor(`${s.b.id}:0000000001`, folder.id),
      folderCursor(`${s.a.id}:abcdefghij`, folder.id),
      folderCursor(1, folder.id),
    ]) {
      const response = await apiRequest(
        "GET",
        `${folderListPath(s.a.id)}?cursor=${encodeURIComponent(cursor)}`,
        { token: s.member.token },
      );
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        fields: ["cursor"],
      });
    }
    const invalidLimit = await apiRequest(
      "GET",
      `${folderListPath(s.a.id)}?limit=101`,
      { token: s.member.token },
    );
    expect(invalidLimit.status).toBe(422);
    expect(await invalidLimit.json()).toMatchObject({ fields: ["limit"] });
    expect(
      (await folderPage(s.a.id, s.member.token, "?limit=100")).items,
    ).toHaveLength(1);
    const missingFolder = testId("418NOFXDR");
    const before = await folderState();
    for (const method of ["PATCH", "DELETE"]) {
      const response = await apiRequest(method, folderPath(missingFolder), {
        token: s.owner.token,
        ...(method === "PATCH" ? { body: { name: "不存在", version: 1 } } : {}),
      });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({
        code: "NOT_FOUND",
        message: "フォルダが見つかりません",
      });
    }
    expect(await folderState()).toEqual(before);
  });

  it("#418 2-7 AC-1・AC-4・AC-7: API17 成功ごとに監査1件、詳細は識別子・件数・向きだけで完全一致する", async () => {
    expect(
      AUDIT_ACTIONS.filter((action) =>
        action.startsWith("channel_folder."),
      ).sort(),
    ).toEqual([
      "channel_folder.channel_put",
      "channel_folder.channel_remove",
      "channel_folder.create",
      "channel_folder.delete",
      "channel_folder.move",
      "channel_folder.rename",
    ]);
    const first = await createFolder(s.a.id, s.owner.token, "監査1");
    const second = await createFolder(s.a.id, s.owner.token, "監査2");
    await expectFolderAudit(first.id, s.owner.userId, "channel_folder.create", {
      departmentId: s.a.id,
    });
    expect((await rename(first, `${FOLDER_TAG}監査改名`)).status).toBe(200);
    await expectFolderAudit(
      first.id,
      s.owner.userId,
      "channel_folder.rename",
      {},
    );
    const channel = await folderChannel(s.a.id, "監査対象");
    await putFolderChannel(first.id, channel, s.owner.token);
    await expectFolderAudit(
      first.id,
      s.owner.userId,
      "channel_folder.channel_put",
      { channelId: channel, fromFolderId: null },
    );
    await putFolderChannel(second.id, channel, s.owner.token);
    await expectFolderAudit(
      second.id,
      s.owner.userId,
      "channel_folder.channel_put",
      { channelId: channel, fromFolderId: first.id },
    );
    expect(
      (
        await apiRequest("DELETE", folderItemPath(second.id, channel), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(204);
    await expectFolderAudit(
      second.id,
      s.owner.userId,
      "channel_folder.channel_remove",
      { channelId: channel },
    );
    expect((await move({ ...first, version: 2 }, "down")).status).toBe(200);
    await expectFolderAudit(first.id, s.owner.userId, "channel_folder.move", {
      direction: "down",
      neighborId: second.id,
    });
    await env.DB.prepare(
      "INSERT INTO channel_folder_items (channel_id, folder_id, created_at) VALUES (?, ?, ?)",
    )
      .bind(channel, first.id, FOLDER_NOW)
      .run();
    expect(
      (
        await apiRequest("DELETE", folderPath(first.id), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(204);
    await expectFolderAudit(first.id, s.owner.userId, "channel_folder.delete", {
      releasedCount: 1,
    });
    expect(await folderAudits(first.id)).toHaveLength(5);
    const before = await folderState();
    expect(
      (
        await apiRequest("DELETE", folderPath(first.id), {
          token: s.owner.token,
        })
      ).status,
    ).toBe(404);
    expect(await folderState()).toEqual(before);
    const company = await createFolder(null, s.admin.token, "会社監査");
    await expectFolderAudit(
      company.id,
      s.admin.userId,
      "channel_folder.create",
      { departmentId: null },
    );
  });
});
