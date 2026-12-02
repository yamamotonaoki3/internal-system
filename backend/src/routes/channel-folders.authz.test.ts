// #418: 管理7操作の認証・認可・送信元を、実際の入口で検証する。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  FOLDER_TAG,
  cleanupFolderScenario,
  createFolder,
  folderChannel,
  folderItemPath,
  folderListPath,
  folderPath,
  folderScenario,
  folderState,
  type Folder,
  type FolderScenario,
} from "../../test/channel-folder-api-fixtures";
import { failureAuditLines } from "../../test/message-modify-fixtures";

let s: FolderScenario;
let folder: Folder;
let channel: string;
beforeEach(async () => {
  s = await folderScenario();
  folder = await createFolder(s.a.id, s.owner.token, "認可対象");
  await createFolder(s.a.id, s.owner.token, "隣");
  channel = await folderChannel(s.a.id, "認可対象");
});
afterEach(cleanupFolderScenario);

const operations = () => [
  {
    label: "管理一覧",
    method: "GET",
    path: `${folderListPath(s.a.id)}?view=manage`,
  },
  {
    label: "作成",
    method: "POST",
    path: folderListPath(s.a.id),
    body: { name: `${FOLDER_TAG}認可作成` },
  },
  {
    label: "改名",
    method: "PATCH",
    path: folderPath(folder.id),
    body: { name: `${FOLDER_TAG}認可改名`, version: 1 },
  },
  { label: "削除", method: "DELETE", path: folderPath(folder.id) },
  { label: "入れる", method: "PUT", path: folderItemPath(folder.id, channel) },
  { label: "外す", method: "DELETE", path: folderItemPath(folder.id, channel) },
  {
    label: "並び替え",
    method: "POST",
    path: `${folderPath(folder.id)}/move`,
    body: { direction: "down", version: 1 },
  },
];

describe("#418 2-7 AC-1: API07 管理7操作の保護", () => {
  it.each(["member", "otherOwner"] as const)(
    "#418 2-7 AC-1: API07 %s は管理7操作すべて403、authorizeの拒否が記録され業務DBは変わらない",
    async (actor) => {
      const before = await folderState();
      const logStart = s.logLines.length;
      for (const operation of operations()) {
        const response = await apiRequest(operation.method, operation.path, {
          token: s[actor].token,
          body: operation.body,
        });
        expect(response.status, operation.label).toBe(403);
        const body: unknown = await response.json();
        expect(body).toMatchObject({
          code: "FORBIDDEN",
          message: "この操作を行う権限がありません",
        });
        for (const secret of [folder.id, channel, `${FOLDER_TAG}認可対象`])
          expect(JSON.stringify(body)).not.toContain(secret);
      }
      expect(await folderState()).toEqual(before);
      expect(
        failureAuditLines(s.logLines.slice(logStart)).filter(
          (line) => line.body === "perm.channel.folder.manage",
        ),
      ).toHaveLength(7);
    },
  );

  it("#418 2-7 AC-1: API07 未認証は管理7操作すべて401、通常一覧も401", async () => {
    const before = await folderState();
    for (const operation of operations()) {
      const response = await apiRequest(operation.method, operation.path, {
        token: null,
        body: operation.body,
      });
      expect(response.status, operation.label).toBe(401);
      expect(await response.json()).toMatchObject({ code: "UNAUTHENTICATED" });
    }
    expect(
      (await apiRequest("GET", folderListPath(s.a.id), { token: null })).status,
    ).toBe(401);
    expect(await folderState()).toEqual(before);
  });

  it("#418 2-7 AC-1: API07 許可されないOriginの状態変更6操作は403で何も書かない", async () => {
    const before = await folderState();
    for (const operation of operations().filter(
      (operation) => operation.method !== "GET",
    )) {
      const response = await apiRequest(operation.method, operation.path, {
        token: s.owner.token,
        body: operation.body,
        origin: "https://testuser-418-invalid.example.com",
      });
      expect(response.status, operation.label).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
    expect(await folderState()).toEqual(before);
  });

  it("#418 2-7 AC-1: API07 会社直属フォルダの管理7操作はオーナーと一般社員に403", async () => {
    const company = await createFolder(null, s.admin.token, "会社認可");
    const companyChannel = await folderChannel(null, "会社認可対象");
    const before = await folderState();
    const companyOperations = [
      { method: "GET", path: `${folderListPath(null)}?view=manage` },
      {
        method: "POST",
        path: folderListPath(null),
        body: { name: `${FOLDER_TAG}会社拒否` },
      },
      {
        method: "PATCH",
        path: folderPath(company.id),
        body: { name: `${FOLDER_TAG}会社改名拒否`, version: 1 },
      },
      { method: "DELETE", path: folderPath(company.id) },
      { method: "PUT", path: folderItemPath(company.id, companyChannel) },
      { method: "DELETE", path: folderItemPath(company.id, companyChannel) },
      {
        method: "POST",
        path: `${folderPath(company.id)}/move`,
        body: { direction: "up", version: 1 },
      },
    ];
    for (const token of [s.owner.token, s.member.token]) {
      for (const operation of companyOperations) {
        const response = await apiRequest(operation.method, operation.path, {
          token,
          body: operation.body,
        });
        expect(response.status).toBe(403);
        const body: unknown = await response.json();
        expect(body).toMatchObject({
          code: "FORBIDDEN",
          message: "この操作を行う権限がありません",
        });
        for (const secret of [
          company.id,
          companyChannel,
          `${FOLDER_TAG}会社認可`,
        ])
          expect(JSON.stringify(body)).not.toContain(secret);
      }
    }
    expect(await folderState()).toEqual(before);
  });
});
