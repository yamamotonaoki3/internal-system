import { describe, expect, it, vi } from "vitest";
import {
  DuplicateClientError,
  type ClientRepository,
  type ClientAdmin,
  type ClientWrite,
} from "../db/client.repository";
import type { RoleAssignmentRepository } from "../db/role-assignment.repository";
import { ROLE_IDS } from "../lib/permissions";
import { AppError } from "../lib/app-error";
import { createClientService } from "./client.service";

const actor = { userId: "testuser_192_cas", traceId: "unit_test_192_cas" };
const current = {
  id: "00000000000000000000000002",
  code: "AAA",
  name: "[UNIT_TEST_192_CAS]Alpha",
  active: true,
  version: 2,
};
const roles: RoleAssignmentRepository = {
  async findByUserId() {
    return {
      user: { isActive: true },
      assignments: [
        {
          roleId: ROLE_IDS.globalAdmin,
          scopeType: "company",
          departmentId: null,
        },
      ],
    };
  },
};
function serviceWithLostUpdate() {
  const unexpectedCall = async (): Promise<never> => {
    throw new Error("競合テストで想定外のrepositoryメソッドが呼ばれました");
  };
  const repository = {
    listAdmin: vi.fn(unexpectedCall),
    listPublic: vi.fn(unexpectedCall),
    listCandidates: vi.fn(unexpectedCall),
    findById: vi.fn(async () => current),
    create: vi.fn(unexpectedCall),
    rename: vi.fn(async () => null),
    deactivate: vi.fn(async () => null),
    findCodeLock: vi.fn(unexpectedCall),
    changeCode: vi.fn(unexpectedCall),
  } satisfies ClientRepository;
  return createClientService(repository, roles);
}
describe("#192 AC-3・AC-4・AC-8: 読取後に更新を失った競合", () => {
  it("#192 AC-3・AC-8: 読取時は版一致でも改名更新0件なら成功DTOを返さず409", async () => {
    const service = serviceWithLostUpdate();
    await expect(
      service.rename(actor, current.id, {
        name: "[UNIT_TEST_192_CAS]Changed",
        version: 2,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  });
  it("#192 AC-4・AC-8: 読取時は版一致でも無効化更新0件なら成功DTOを返さず409", async () => {
    const service = serviceWithLostUpdate();
    await expect(
      service.deactivate(actor, current.id, { active: false, version: 2 }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  });
});

const created207 = {
  id: "00000000000000000000000207",
  code: "ABC",
  name: "[UNIT_TEST_207]Alpha",
  active: true,
  version: 1,
};
function serviceFor207(found: typeof current) {
  const unexpectedCall = async (): Promise<never> => {
    throw new Error("想定外のrepositoryメソッドが呼ばれました");
  };
  const repository = {
    listAdmin: vi.fn(unexpectedCall),
    listPublic: vi.fn(unexpectedCall),
    listCandidates: vi.fn(unexpectedCall),
    findById: vi.fn(async () => found),
    create: vi.fn<ClientRepository["create"]>(async () => created207),
    rename: vi.fn<ClientRepository["rename"]>(async () => created207),
    deactivate: vi.fn(async () => created207),
    findCodeLock: vi.fn(unexpectedCall),
    changeCode: vi.fn(unexpectedCall),
  } satisfies ClientRepository;
  return { repository, service: createClientService(repository, roles) };
}

describe("#207 AC-1: client.service の保存内容と拒否", () => {
  it("#412 AC-3: 見分けられない重複は、fields を付けずに従来の文言の 409", async () => {
    const { repository, service } = serviceFor207(current);
    const duplicate = new DuplicateClientError(null);
    repository.create.mockRejectedValueOnce(duplicate);
    const saving = service.create(actor, {
      code: "QAA",
      name: "[UNIT_TEST_412]UnknownDuplicate",
    });
    await expect(saving).rejects.toBeInstanceOf(AppError);
    await expect(saving).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      userMessage:
        "同じ名前またはコードの取引先があります。内容を確かめてください",
      cause: duplicate,
    });
    await expect(saving).rejects.toHaveProperty("details", {});
  });

  it("#412 AC-3: 改名で見分けられない重複は、fields を付けずに従来の文言の 409", async () => {
    const { repository, service } = serviceFor207(current);
    const duplicate = new DuplicateClientError(null);
    repository.rename.mockRejectedValueOnce(duplicate);
    const saving = service.rename(actor, current.id, {
      name: "[UNIT_TEST_412]UnknownRenameDuplicate",
      version: 2,
    });
    await expect(saving).rejects.toBeInstanceOf(AppError);
    await expect(saving).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      userMessage: "同じ名前の取引先があります。別の名前を入力してください",
      cause: duplicate,
    });
    await expect(saving).rejects.toHaveProperty("details", {});
  });

  it("#412 AC-3: 改名で code の重複が返っても、fields を付けずに従来の文言の 409", async () => {
    const { repository, service } = serviceFor207(current);
    const duplicate = new DuplicateClientError("code");
    repository.rename.mockRejectedValueOnce(duplicate);
    const saving = service.rename(actor, current.id, {
      name: "[UNIT_TEST_412]UnexpectedCodeDuplicate",
      version: 2,
    });
    await expect(saving).rejects.toBeInstanceOf(AppError);
    await expect(saving).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
      userMessage: "同じ名前の取引先があります。別の名前を入力してください",
      cause: duplicate,
    });
    await expect(saving).rejects.toHaveProperty("details", {});
  });

  it("#207 AC-1: 登録は前後の空白を除いた名前で保存する", async () => {
    const { repository, service } = serviceFor207(current);
    await service.create(actor, {
      code: "ABC",
      name: "  [UNIT_TEST_207]Alpha  ",
    });
    expect(repository.create.mock.calls[0]?.[0].name).toBe(
      "[UNIT_TEST_207]Alpha",
    );
  });

  it("#207 AC-1: 改名は前後の空白を除いた名前で保存する", async () => {
    const { repository, service } = serviceFor207(current);
    await service.rename(actor, current.id, {
      name: "  [UNIT_TEST_207]Beta  ",
      version: 2,
    });
    expect(repository.rename.mock.calls[0]?.[2]).toBe("[UNIT_TEST_207]Beta");
  });

  it("#207 AC-1: 有効・版一致の改名は、更新した結果を返す", async () => {
    const { service } = serviceFor207(current);
    await expect(
      service.rename(actor, current.id, {
        name: "[UNIT_TEST_207]B",
        version: 2,
      }),
    ).resolves.toBe(created207);
  });

  it("#207 AC-1: 有効・版一致の無効化は、更新した結果を返す", async () => {
    const { service } = serviceFor207(current);
    await expect(
      service.deactivate(actor, current.id, { active: false, version: 2 }),
    ).resolves.toBe(created207);
  });

  it("#207 AC-1: 無効の取引先の改名は409で、更新しない", async () => {
    const { repository, service } = serviceFor207({
      ...current,
      active: false,
    });
    await expect(
      service.rename(actor, current.id, {
        name: "[UNIT_TEST_207]B",
        version: 2,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(repository.rename).not.toHaveBeenCalled();
  });

  it("#207 AC-1: 版が違う改名は409で、更新しない", async () => {
    const { repository, service } = serviceFor207(current);
    await expect(
      service.rename(actor, current.id, {
        name: "[UNIT_TEST_207]B",
        version: 1,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(repository.rename).not.toHaveBeenCalled();
  });

  it("#207 AC-1: 社内（INT）の取引先の無効化は409で、更新しない", async () => {
    const { repository, service } = serviceFor207({ ...current, code: "INT" });
    await expect(
      service.deactivate(actor, current.id, { active: false, version: 2 }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(repository.deactivate).not.toHaveBeenCalled();
  });

  it("#207 AC-1: 無効の取引先の無効化は409で、更新しない", async () => {
    const { repository, service } = serviceFor207({
      ...current,
      active: false,
    });
    await expect(
      service.deactivate(actor, current.id, { active: false, version: 2 }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(repository.deactivate).not.toHaveBeenCalled();
  });

  it("#207 AC-1: 版が違う無効化は409で、更新しない", async () => {
    const { repository, service } = serviceFor207(current);
    await expect(
      service.deactivate(actor, current.id, { active: false, version: 1 }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(repository.deactivate).not.toHaveBeenCalled();
  });
});

function codeService410() {
  const found = { ...current, name: "[UNIT_TEST_410]対象" };
  const updated = { ...found, code: "BBB", version: 3 };
  const unexpected = async (): Promise<never> => {
    throw new Error("想定外の呼び出しです");
  };
  const repository = {
    listAdmin: vi.fn(unexpected),
    listPublic: vi.fn(unexpected),
    listCandidates: vi.fn(unexpected),
    findById: vi.fn<(id: string) => Promise<ClientAdmin | null>>(
      async () => found,
    ),
    findCodeLock: vi.fn<ClientRepository["findCodeLock"]>(async () => ({
      reserved: false,
      inUse: false,
      numberIssued: false,
    })),
    changeCode: vi.fn<
      (
        input: {
          id: string;
          version: number;
          expectedCode: string;
          code: string;
        },
        write: ClientWrite,
      ) => Promise<ClientAdmin | null>
    >(async () => updated),
    create: vi.fn(unexpected),
    rename: vi.fn(unexpected),
    deactivate: vi.fn(unexpected),
  } satisfies ClientRepository;
  return {
    repository,
    found,
    updated,
    service: createClientService(repository, roles),
  };
}

describe("#410 コード変更の判定と書き込み", () => {
  const actor410 = {
    userId: "testuser_410_service",
    traceId: "unit_test_410_service",
  };
  const body = { code: "BBB", version: 2 };
  it("#410 AC-1: S-1 読んだコードと送られた版・操作者・追跡IDを渡してDTOを返す", async () => {
    const { service, repository, found, updated } = codeService410();
    expect(await service.changeCode(actor410, found.id, body)).toEqual(updated);
    expect(repository.changeCode).toHaveBeenCalledExactlyOnceWith(
      { id: found.id, version: 2, expectedCode: "AAA", code: "BBB" },
      { actorId: "testuser_410_service", traceId: "unit_test_410_service" },
    );
  });

  it("#410 AC-2: 変異 M1 ロック取得時に行が見つからず更新も0件なら、再読取の不存在を404で返す", async () => {
    const { repository, service, found } = codeService410();
    repository.findById.mockResolvedValueOnce(found).mockResolvedValue(null);
    repository.findCodeLock.mockResolvedValue(null);
    repository.changeCode.mockResolvedValue(null);

    const saving = service.changeCode(actor410, found.id, body);
    await expect(saving).rejects.toBeInstanceOf(AppError);
    await expect(saving).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      userMessage: "取引先が見つかりません",
    });
    expect(repository.changeCode).toHaveBeenCalledTimes(1);
    expect(repository.findById).toHaveBeenCalledTimes(2);
  });

  it("#410 AC-3: 変異 M2 更新0件の後のロック取得がnullでも、理由なしの版競合409を返す", async () => {
    const { repository, service, found } = codeService410();
    repository.changeCode.mockResolvedValue(null);
    repository.findCodeLock
      .mockResolvedValueOnce({
        reserved: false,
        inUse: false,
        numberIssued: false,
      })
      .mockResolvedValueOnce(null);

    const saving = service.changeCode(actor410, found.id, body);
    await expect(saving).rejects.toBeInstanceOf(AppError);
    await expect(saving).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      userMessage: "他の人が先に更新しました。読み込み直してください",
    });
    await expect(saving).rejects.toHaveProperty("details", {});
    expect(repository.changeCode).toHaveBeenCalledTimes(1);
    expect(repository.findCodeLock).toHaveBeenCalledTimes(2);
  });

  const refusals = [
    {
      label: "不存在を優先",
      found: null,
      lock: { reserved: true, inUse: true, numberIssued: true },
      code: "NOT_FOUND",
      status: 404,
      message: "取引先が見つかりません",
      details: {},
    },
    {
      label: "INTを版より優先",
      found: { ...current, code: "INT", version: 9 },
      lock: { reserved: true, inUse: true, numberIssued: true },
      code: "CONFLICT",
      status: 409,
      message: "社内の取引先（INT）のコードは変更できません",
      details: { reason: "reserved_code", fields: ["code"] },
    },
    {
      label: "版を参照より優先",
      found: { ...current, version: 9 },
      lock: { reserved: false, inUse: true, numberIssued: true },
      code: "CONFLICT",
      status: 409,
      message: "他の人が先に更新しました。読み込み直してください",
      details: {},
    },
    {
      label: "参照を履歴より優先",
      found: current,
      lock: { reserved: false, inUse: true, numberIssued: true },
      code: "CONFLICT",
      status: 409,
      message: "この取引先は案件で使われているため、コードは変更できません",
      details: { reason: "client_in_use", fields: ["code"] },
    },
    {
      label: "発行履歴",
      found: current,
      lock: { reserved: false, inUse: false, numberIssued: true },
      code: "CONFLICT",
      status: 409,
      message:
        "この取引先で案件番号を発行したことがあるため、コードは変更できません",
      details: { reason: "case_number_issued", fields: ["code"] },
    },
  ];
  it.each(refusals)(
    "#410 AC-2: S-2 $label の順序・文言・詳細で拒否する",
    async ({ found, lock, code, status, message, details }) => {
      const { repository, service } = codeService410();
      repository.findById.mockResolvedValue(found);
      repository.findCodeLock.mockResolvedValue(lock);
      const saving = service.changeCode(actor410, current.id, body);
      await expect(saving).rejects.toBeInstanceOf(AppError);
      await expect(saving).rejects.toMatchObject({
        code,
        status,
        userMessage: message,
      });
      await expect(saving).rejects.toHaveProperty("details", details);
      expect(repository.changeCode).not.toHaveBeenCalled();
      if (found === null || found.code === "INT" || found.version !== 2)
        expect(repository.findCodeLock).not.toHaveBeenCalled();
    },
  );

  it("#410 AC-1: S-2 無効でも参照・履歴が無ければ書き込みへ進む", async () => {
    const { repository, service, found, updated } = codeService410();
    repository.findById.mockResolvedValue({ ...found, active: false });
    repository.changeCode.mockResolvedValue({ ...updated, active: false });
    await expect(service.changeCode(actor410, found.id, body)).resolves.toEqual(
      { ...updated, active: false },
    );
    expect(repository.changeCode).toHaveBeenCalledTimes(1);
  });

  it.each(refusals)(
    "#410 AC-2: S-2 更新0件でも再読取して $label を同じ順序で返す",
    async ({ found, lock, code, status, message, details }) => {
      const { repository, service } = codeService410();
      repository.changeCode.mockResolvedValue(null);
      repository.findById
        .mockResolvedValueOnce(current)
        .mockResolvedValue(found);
      repository.findCodeLock
        .mockResolvedValueOnce({
          reserved: false,
          inUse: false,
          numberIssued: false,
        })
        .mockResolvedValue(lock);
      const saving = service.changeCode(actor410, current.id, body);
      await expect(saving).rejects.toMatchObject({
        code,
        status,
        userMessage: message,
      });
      await expect(saving).rejects.toHaveProperty("details", details);
      expect(repository.changeCode).toHaveBeenCalledTimes(1);
      expect(repository.findById).toHaveBeenCalledTimes(2);
    },
  );

  it("#410 AC-3: S-2 更新0件の後に理由が無くなっても版競合の409を返す", async () => {
    const { repository, service } = codeService410();
    repository.changeCode.mockResolvedValue(null);
    const saving = service.changeCode(actor410, current.id, body);
    await expect(saving).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      userMessage: "他の人が先に更新しました。読み込み直してください",
    });
    await expect(saving).rejects.toHaveProperty("details", {});
    expect(repository.findCodeLock).toHaveBeenCalledTimes(2);
  });

  it.each(["code", "name", null] as const)(
    "#410 AC-2: S-3 重複の対象 %s に応じてcode欄か全体の409を返す",
    async (field) => {
      const { repository, service } = codeService410();
      const duplicate = new DuplicateClientError(field);
      repository.changeCode.mockRejectedValue(duplicate);
      const saving = service.changeCode(actor410, current.id, body);
      await expect(saving).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        cause: duplicate,
        userMessage:
          field === "code"
            ? "同じ取引先コードの取引先があります。別のコードを入力してください"
            : "同じ名前またはコードの取引先があります。内容を確かめてください",
      });
      await expect(saving).rejects.toHaveProperty(
        "details",
        field === "code" ? { fields: ["code"] } : {},
      );
    },
  );

  it("#410 AC-2: S-3 同じコードで版一致なら参照・履歴があっても書き込みも監査も行わない", async () => {
    const { repository, service, found } = codeService410();
    repository.findCodeLock.mockResolvedValue({
      reserved: false,
      inUse: true,
      numberIssued: true,
    });
    await expect(
      service.changeCode(actor410, found.id, { code: "AAA", version: 2 }),
    ).resolves.toEqual(found);
    expect(repository.findCodeLock).not.toHaveBeenCalled();
    expect(repository.changeCode).not.toHaveBeenCalled();
  });

  it.each([
    { code: "AAA", version: 1, reason: undefined },
    { code: "INT", version: 2, reason: "reserved_code" },
  ])(
    "#410 AC-2: S-3 同じコード $code でも古い版かINTなら409",
    async ({ code, version, reason }) => {
      const { repository, service, found } = codeService410();
      repository.findById.mockResolvedValue({ ...found, code });
      const saving = service.changeCode(actor410, found.id, { code, version });
      await expect(saving).rejects.toMatchObject({ status: 409 });
      await expect(saving).rejects.toHaveProperty(
        "details",
        reason ? { reason, fields: ["code"] } : {},
      );
      expect(repository.changeCode).not.toHaveBeenCalled();
    },
  );

  it("#410 AC-4: S-5 管理権限が無ければ状態の読み取りも更新も呼ばず403", async () => {
    const { repository } = codeService410();
    const denied = createClientService(repository, {
      async findByUserId() {
        return { user: { isActive: true }, assignments: [] };
      },
    });
    await expect(
      denied.changeCode(actor410, current.id, body),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(repository.findById).not.toHaveBeenCalled();
    expect(repository.findCodeLock).not.toHaveBeenCalled();
    expect(repository.changeCode).not.toHaveBeenCalled();
  });

  it("#410 AC-4: S-5 未知のDB障害を成功や重複に変換しない", async () => {
    const { repository, service } = codeService410();
    const failure = new Error("unit_test_410_database_failure");
    repository.changeCode.mockRejectedValue(failure);
    await expect(service.changeCode(actor410, current.id, body)).rejects.toBe(
      failure,
    );
  });
});
