// #418: 読み取りの非開示・共有順・副作用なし。資格変更の競合だけServiceへ実Repositoryを注入する。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import { companyGeneralRoomId } from "../../test/company-general-fixtures";
import {
  FOLDER_TAG,
  cleanupFolderScenario,
  createFolder,
  folderChannel,
  folderListPath,
  folderPage,
  folderScenario,
  putFolderChannel,
  withFolderReadAuthorizationRace,
  type FolderPage,
  type FolderScenario,
} from "../../test/channel-folder-api-fixtures";

let s: FolderScenario;
beforeEach(async () => {
  s = await folderScenario();
});
afterEach(cleanupFolderScenario);

/** 表名はアプリの入力ではなくDBの構造から取得し、識別子として許す文字を確かめる。 */
async function tableCounts() {
  const tables = (
    await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%' ORDER BY name",
    ).all<{ name: string }>()
  ).results;
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      throw new Error("テスト対象の表名が想定外です");
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM "${name}"`,
    ).first<{ n: number }>();
    if (row === null) throw new Error("表の件数を読めませんでした");
    counts[name] = row.n;
  }
  return counts;
}

describe("#418 2-7 AC-2・AC-3・AC-5・AC-6: 見える範囲の一覧", () => {
  it("#418 2-7 AC-3・AC-6: API10 未参加の非公開は名前・IDが応答のどこにも出ず、参加者には出る", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "非開示");
    const privateId = await folderChannel(s.a.id, "秘匿名", {
      visibility: "private",
      members: [s.second.userId],
    });
    const publicId = await folderChannel(s.a.id, "未参加公開");
    const archived = await folderChannel(s.a.id, "消した名", {
      archived: true,
    });
    const caseId = await folderChannel(s.a.id, "案件名", {
      purpose: "case",
      members: [s.member.userId],
    });
    await putFolderChannel(folder.id, privateId, s.owner.token);
    await putFolderChannel(folder.id, publicId, s.owner.token);
    const hidden = await folderPage(s.a.id, s.member.token);
    const text = JSON.stringify(hidden);
    for (const value of [
      privateId,
      `${FOLDER_TAG}秘匿名`,
      archived,
      `${FOLDER_TAG}消した名`,
      caseId,
      `${FOLDER_TAG}案件名`,
    ])
      expect(text).not.toContain(value);
    expect(hidden.items[0]?.channels).toEqual([
      {
        id: publicId,
        name: `${FOLDER_TAG}未参加公開`,
        visibility: "public",
        purpose: "normal",
        joined: false,
      },
    ]);
    const participant = await folderPage(s.a.id, s.second.token);
    expect(participant.items[0]?.channels).toContainEqual({
      id: privateId,
      name: `${FOLDER_TAG}秘匿名`,
      visibility: "private",
      purpose: "normal",
      joined: true,
    });
  });

  it("#418 2-7 AC-1・AC-3・AC-6: API11 空と見えないだけのフォルダを残し、管理一覧だけ未参加非公開の名前を返す", async () => {
    const empty = await createFolder(s.a.id, s.owner.token, "空");
    const hidden = await createFolder(s.a.id, s.owner.token, "非公開だけ");
    const privateId = await folderChannel(s.a.id, "管理でだけ見える", {
      visibility: "private",
    });
    await putFolderChannel(hidden.id, privateId, s.owner.token);
    const normal = await folderPage(s.a.id, s.owner.token);
    expect(normal.items).toEqual([
      {
        id: empty.id,
        name: `${FOLDER_TAG}空`,
        sortOrder: 1,
        version: 1,
        channels: [],
      },
      {
        id: hidden.id,
        name: `${FOLDER_TAG}非公開だけ`,
        sortOrder: 2,
        version: 1,
        channels: [],
      },
    ]);
    expect(normal.canManage).toBe(true);
    expect((await folderPage(s.a.id, s.member.token)).canManage).toBe(false);
    const managed = await folderPage(s.a.id, s.owner.token, "?view=manage");
    expect(managed.items[1]?.channels).toEqual([
      {
        id: privateId,
        name: `${FOLDER_TAG}管理でだけ見える`,
        visibility: "private",
        purpose: "normal",
        joined: false,
      },
    ]);
    expect(managed.canManage).toBe(true);
  });

  it("#418 2-7 AC-1・AC-5: API18 会社の一覧は会社フォルダ・全社連絡を含み、部署のフォルダ・チャンネルを含まない", async () => {
    const company = await createFolder(null, s.admin.token, "会社のみ");
    const department = await createFolder(s.a.id, s.owner.token, "部署のみ");
    const departmentChannel = await folderChannel(s.a.id, "部署のみ");
    const general = await companyGeneralRoomId();
    expect(general).not.toBeNull();
    const companyPage = await folderPage(null, s.member.token);
    expect(companyPage.items.map((item) => item.id)).toEqual([company.id]);
    expect(companyPage.unfiledChannels.map((item) => item.id)).toContain(
      general,
    );
    expect(JSON.stringify(companyPage)).not.toContain(department.id);
    expect(JSON.stringify(companyPage)).not.toContain(departmentChannel);
    if (general === null) throw new Error("全社連絡がありません");
    await putFolderChannel(company.id, general, s.admin.token);
    const updated = await folderPage(null, s.member.token);
    expect(updated.items[0]?.channels).toContainEqual({
      id: general,
      name: "全社連絡",
      visibility: "public",
      purpose: "company_general",
      joined: false,
    });
    expect(updated.unfiledChannels.map((item) => item.id)).not.toContain(
      general,
    );
  });

  it("#418 2-7 AC-2・AC-5: API16 既定20件でページを送り、フォルダなしは最初のページだけに返す", async () => {
    const ids: string[] = [];
    for (let index = 1; index <= 21; index += 1)
      ids.push(
        (await createFolder(s.a.id, s.owner.token, `ページ${index}`)).id,
      );
    const unfiled = await folderChannel(s.a.id, "初回だけ");
    const first = await folderPage(s.a.id, s.member.token);
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 20));
    expect(first.unfiledChannels.map((item) => item.id)).toContain(unfiled);
    expect(first.nextCursor).not.toBeNull();
    const second = await folderPage(
      s.a.id,
      s.member.token,
      `?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.items.map((item) => item.id)).toEqual(ids.slice(20));
    expect(second.nextCursor).toBeNull();
    expect(second.unfiledChannels).toEqual([]);
  });
});

describe("#418 2-7 AC-1・AC-3: 読み取りの安全性", () => {
  it("#418 2-7 AC-1・AC-3: API20 通常・管理GETは全部の表の件数を変えずno-storeを返す", async () => {
    const folder = await createFolder(s.a.id, s.owner.token, "副作用なし");
    await putFolderChannel(
      folder.id,
      await folderChannel(s.a.id, "副作用なし"),
      s.owner.token,
    );
    await createFolder(null, s.admin.token, "会社副作用なし");
    const before = await tableCounts();
    for (const departmentId of [s.a.id, null]) {
      for (const view of ["normal", "manage"]) {
        const token = view === "manage" ? s.admin.token : s.member.token;
        const response = await apiRequest(
          "GET",
          `${folderListPath(departmentId)}?view=${view}`,
          { token },
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        const body = (await response.json()) as FolderPage;
        expect(Object.keys(body).sort()).toEqual([
          "canManage",
          "items",
          "nextCursor",
          "unfiledChannels",
        ]);
      }
    }
    expect(await tableCounts()).toEqual(before);
  });

  it.each(["owner-change", "deactivate"] as const)(
    "#418 2-7 AC-1・AC-3: API20 認可通過後の%s確定では取得を403とし非公開名・IDを返さない",
    async (change) => {
      const folder = await createFolder(s.a.id, s.owner.token, "競合");
      const privateId = await folderChannel(s.a.id, "競合秘匿名", {
        visibility: "private",
      });
      await putFolderChannel(folder.id, privateId, s.owner.token);
      const authorized = await withFolderReadAuthorizationRace(
        s,
        change,
        async (service) => {
          await expect(
            service.list(
              { userId: s.owner.userId, traceId: "unit-auth-418-read-race" },
              s.a.id,
              { view: "manage", limit: 20 },
            ),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
        },
      );
      expect(authorized).toBe(true);
    },
  );
});
