// #418: 入口表示の権限。API の認可は channel-folders.authz.test.ts で別に検証する。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupFolderScenario,
  folderScenario,
  type FolderScenario,
} from "../../test/channel-folder-api-fixtures";

let s: FolderScenario;
beforeEach(async () => {
  s = await folderScenario();
});
afterEach(cleanupFolderScenario);

describe("#418 2-7 AC-1: API21 セッションの共通フォルダ管理権限", () => {
  it.each(["admin", "owner", "otherOwner"] as const)(
    "#418 2-7 AC-1: API21 %s のセッションは perm.channel.folder.manage を返す",
    async (actor) => {
      const response = await apiRequest("GET", "/api/auth/session", {
        token: s[actor].token,
      });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { permissions: string[] };
      expect(body.permissions).toContain("perm.channel.folder.manage");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
    },
  );
  it("#418 2-7 AC-1: API21 一般社員のセッションは共通フォルダ管理権限を返さない", async () => {
    const response = await apiRequest("GET", "/api/auth/session", {
      token: s.member.token,
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { permissions: string[] };
    expect(body.permissions).not.toContain("perm.channel.folder.manage");
  });
});
