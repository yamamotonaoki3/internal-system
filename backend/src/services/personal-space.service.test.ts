import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { AppError } from "../lib/app-error";
import { testId } from "../../test/role-fixtures";
import {
  PersonalFolderNameTakenError,
  type PersonalSpaceRepository,
} from "../db/personal-space.repository";
import {
  createPersonalSpaceService,
  withPersonalSpaceService,
} from "./personal-space.service";

const actor = { userId: testId("420ACTOR"), traceId: "unit-test-420" };
const targetId = testId("420TARGET");
const folderId = testId("420FOLDER");
const itemId = testId("420ITEM");
const name = "[UNIT_TEST]420 新しい名前";

function setup() {
  const authorizer = {
    authorize: vi.fn().mockResolvedValue(undefined),
    can: vi.fn().mockResolvedValue(false),
  };
  const repository = {
    registerItem: vi.fn<PersonalSpaceRepository["registerItem"]>(),
    createFolder: vi.fn<PersonalSpaceRepository["createFolder"]>(),
    renameFolder: vi.fn<PersonalSpaceRepository["renameFolder"]>(),
    moveItem: vi.fn<PersonalSpaceRepository["moveItem"]>(),
    deleteFolder: vi.fn<PersonalSpaceRepository["deleteFolder"]>(),
    deleteItem: vi.fn<PersonalSpaceRepository["deleteItem"]>(),
    listItems: vi.fn<PersonalSpaceRepository["listItems"]>(),
    listFolders: vi.fn<PersonalSpaceRepository["listFolders"]>(),
  };
  return {
    authorizer,
    repository,
    service: createPersonalSpaceService(repository, { authorizer }),
  };
}

describe("#420 2-8 AC-4: 整理スペースの操作は本人だけ", () => {
  it("R-75 で拒否された場合は全操作で Repository を呼ばない", async () => {
    const { authorizer, repository, service } = setup();
    authorizer.authorize.mockRejectedValue(
      new AppError("FORBIDDEN", "操作できません"),
    );
    const operations = [
      () => service.registerItem(actor, { targetType: "channel", targetId }),
      () => service.createFolder(actor, name),
      () => service.renameFolder(actor, folderId, name),
      () => service.moveItem(actor, itemId, folderId),
      () => service.deleteFolder(actor, folderId),
      () => service.deleteItem(actor, itemId),
      () => service.listItems(actor, { folder: "none", limit: 20 }),
      () => service.listFolders(actor, { limit: 20 }),
    ];
    for (const operation of operations)
      await expect(operation()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(authorizer.authorize).toHaveBeenCalledTimes(8);
    for (const call of authorizer.authorize.mock.calls)
      expect(call).toEqual([
        { userId: actor.userId },
        "perm.personal_space.manage.own",
        { type: "company" },
      ]);
    for (const method of Object.values(repository))
      expect(method).not.toHaveBeenCalled();
    expect(authorizer.can).not.toHaveBeenCalled();
  });

  it("#420 2-8 AC-5・AC-7: 登録は本人と閲覧権限を渡し、既存の登録先を返す", async () => {
    const { authorizer, repository, service } = setup();
    authorizer.can.mockResolvedValueOnce(true);
    const result = {
      itemId,
      targetType: "channel" as const,
      targetId,
      folderId,
      alreadyRegistered: true,
    };
    repository.registerItem
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce(null);
    await expect(
      service.registerItem(actor, { targetType: "channel", targetId }),
    ).resolves.toEqual(result);
    expect(authorizer.can).toHaveBeenCalledWith(
      { userId: actor.userId },
      "perm.dm.message.view",
      { type: "company" },
    );
    expect(authorizer.can).toHaveBeenCalledWith(
      { userId: actor.userId },
      "perm.case.view",
      { type: "company" },
    );
    expect(repository.registerItem).toHaveBeenCalledWith(actor.userId, {
      targetType: "channel",
      targetId,
      folderId: null,
      includeDirect: true,
      includeCase: false,
    });
    await expect(
      service.registerItem(actor, { targetType: "channel", targetId }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("#420 2-8 AC-2・AC-4: 書き込めない行は 404、重複名は 409、未知の失敗は伝える", async () => {
    const { repository, service } = setup();
    repository.renameFolder.mockResolvedValue(null);
    repository.moveItem.mockResolvedValue(null);
    repository.deleteFolder.mockResolvedValue(false);
    repository.deleteItem.mockResolvedValue(false);
    await expect(
      service.renameFolder(actor, folderId, name),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(service.moveItem(actor, itemId, null)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.deleteFolder(actor, folderId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(service.deleteItem(actor, itemId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(repository.renameFolder).toHaveBeenCalledWith(
      actor.userId,
      folderId,
      name,
    );
    expect(repository.moveItem).toHaveBeenCalledWith(
      actor.userId,
      itemId,
      null,
    );
    expect(repository.deleteFolder).toHaveBeenCalledWith(
      actor.userId,
      folderId,
    );
    expect(repository.deleteItem).toHaveBeenCalledWith(actor.userId, itemId);
    const failure = new Error("テスト用の DB エラー");
    const duplicate = new PersonalFolderNameTakenError(failure);
    repository.createFolder
      .mockRejectedValueOnce(duplicate)
      .mockRejectedValueOnce(failure);
    await expect(service.createFolder(actor, name)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "同じ名前のフォルダがあります",
      cause: duplicate,
    });
    await expect(service.createFolder(actor, name)).rejects.toBe(failure);
  });

  it("#420 2-8 AC-4: 認可の拒否を本人の ID と照合できる形で記録し、登録対象は記録しない", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      await expect(
        withPersonalSpaceService(env, actor, (service) =>
          service.registerItem(actor, { targetType: "channel", targetId }),
        ),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      const [line] = log.mock.calls.flat();
      if (typeof line !== "string")
        throw new Error("認可の拒否が記録されませんでした");
      expect(JSON.parse(line)).toMatchObject({
        body: "perm.personal_space.manage.own",
        trace_id: actor.traceId,
        user_id: actor.userId,
        attributes: {
          log_type: "audit",
          target: "company",
          result: "failure",
          reason: "forbidden",
        },
      });
      expect(log).toHaveBeenCalledTimes(1);
      expect(line).not.toContain(targetId);
      expect(line).not.toContain("channel");
    } finally {
      log.mockRestore();
    }
  });
});
