// #418: 2-7 の判定の順・0行後の読み直し。Repository は代役、権限の範囲は既存Resolverで確かめる。
// 入口: createChannelFolderService(repository, {authorizer?, roleAssignments})。
// actor={userId,traceId}、scopeはdepartmentId:string|null。再認証の引数は持たない。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChannelFolderConflictError,
  FolderNameTakenError,
  type ChannelFolderRepository,
} from "../db/channel-folder.repository";
import type { UserWithAssignments } from "../db/role-assignment.repository";
import { AppError } from "../lib/app-error";
import { createLogger } from "../lib/logger/logger";
import { ROLE_IDS } from "../lib/permissions";
import type { CursorPayload } from "../lib/cursor";
import { createAppAuthorizer } from "./authorizer";
import { createChannelFolderService } from "./channel-folder.service";

const DEPT = "01J418DEPT0000000000000000";
const OTHER = "01J418DEPT0000000000000001";
const FOLDER = "01J418FXDR0000000000000000";
const NEIGHBOR = "01J418FXDR0000000000000001";
const CHANNEL = "01J418CHAN0000000000000000";
const ACTOR = {
  userId: "01J418USER0000000000000000",
  traceId: "unit-auth-418-service",
};
const PERMISSION = "perm.channel.folder.manage";
const VERSION_MESSAGE = "ほかの人が先に変更しました。読み込み直してください";
type FolderRow = {
  id: string;
  departmentId: string | null;
  name: string;
  sortOrder: number;
  version: number;
};
type ChannelRow = {
  id: string;
  departmentId: string | null;
  purpose:
    "normal" | "department" | "announcement" | "company_general" | "case";
  deletedAt: string | null;
};
const folder = (changes: Partial<FolderRow> = {}): FolderRow => ({
  id: FOLDER,
  departmentId: DEPT,
  name: "[UNIT_TEST_418]単体",
  sortOrder: 1,
  version: 3,
  ...changes,
});
const channel = (changes: Partial<ChannelRow> = {}): ChannelRow => ({
  id: CHANNEL,
  departmentId: DEPT,
  purpose: "normal",
  deletedAt: null,
  ...changes,
});
const facts = (
  role: "owner" | "admin" | "member",
  departmentId = DEPT,
): UserWithAssignments => ({
  user: { isActive: true },
  assignments: [
    {
      roleId:
        role === "owner"
          ? ROLE_IDS.owner
          : role === "admin"
            ? ROLE_IDS.globalAdmin
            : ROLE_IDS.member,
      scopeType: role === "admin" ? "company" : "department",
      departmentId: role === "admin" ? null : departmentId,
    },
  ],
});

function sequence<T>(values: readonly T[], label: string, events: string[]) {
  let count = 0;
  return vi.fn(async () => {
    events.push(label);
    const result = values[Math.min(count, values.length - 1)];
    count += 1;
    if (result === undefined) throw new Error("単体テストの値がありません");
    return result;
  });
}

type Outcome = "success" | "zero" | Error;
function repository(
  options: {
    folders?: (FolderRow | null)[];
    channels?: (ChannelRow | null)[];
    memberships?: ({ folderId: string } | null)[];
    neighbors?: (FolderRow | null)[];
    departmentExists?: boolean;
    departmentActive?: boolean;
    actorActive?: boolean;
    outcome?: Outcome;
    emptyList?: boolean;
    page?: Awaited<ReturnType<ChannelFolderRepository["list"]>>;
  } = {},
) {
  const events: string[] = [];
  const write = <T, Z>(label: string, success: T, zero: Z) =>
    vi.fn(async () => {
      events.push(label);
      if (options.outcome instanceof Error) throw options.outcome;
      return options.outcome === "zero" ? zero : success;
    });
  const page =
    options.page ??
    (options.emptyList
      ? { items: [], unfiledChannels: [], nextCursor: null }
      : {
          items: [
            {
              id: FOLDER,
              name: "[UNIT_TEST_418]単体",
              sortOrder: 1,
              version: 3,
              channels: [],
            },
          ],
          unfiledChannels: [],
          nextCursor: null,
        });
  return {
    events,
    findDepartment: vi.fn(async () => {
      events.push("department");
      return options.departmentExists === false
        ? null
        : { id: DEPT, isActive: options.departmentActive ?? true };
    }),
    findFolder: sequence(options.folders ?? [folder()], "folder", events),
    findChannel: sequence(options.channels ?? [channel()], "channel", events),
    findChannelFolder: sequence(
      options.memberships ?? [{ folderId: FOLDER }],
      "membership",
      events,
    ),
    findNeighbor: sequence(
      options.neighbors ?? [folder({ id: NEIGHBOR, sortOrder: 2 })],
      "neighbor",
      events,
    ),
    isUserActive: vi.fn(async () => {
      events.push("active");
      return options.actorActive ?? true;
    }),
    list: vi.fn(async () => {
      events.push("list");
      return page;
    }),
    create: write(
      "create",
      { id: FOLDER, name: "[UNIT_TEST_418]作成", sortOrder: 1, version: 1 },
      null,
    ),
    rename: write(
      "rename",
      { id: FOLDER, name: "[UNIT_TEST_418]改名", sortOrder: 1, version: 4 },
      null,
    ),
    delete: write("delete", true, false),
    putChannel: write("put", true, false),
    removeChannel: write("remove", true, false),
    move: write(
      "move",
      {
        items: [
          { id: FOLDER, name: "[UNIT_TEST_418]単体", sortOrder: 2, version: 4 },
          { id: NEIGHBOR, name: "[UNIT_TEST_418]隣", sortOrder: 1, version: 4 },
        ],
      },
      null,
    ),
  };
}

function build(
  repo = repository(),
  roles: readonly (UserWithAssignments | null)[] = [facts("owner")],
) {
  const roleAssignments = {
    findByUserId: sequence(roles, "roles", repo.events),
  };
  const authorizer = createAppAuthorizer(roleAssignments, {
    logger: createLogger({ traceId: ACTOR.traceId }),
  });
  const authorize = vi.spyOn(authorizer, "authorize");
  const service = createChannelFolderService(repo, {
    authorizer,
    roleAssignments,
  });
  return { service, authorizer, authorize, roleAssignments, repo };
}
type Service = ReturnType<typeof createChannelFolderService>;
type Operation =
  "list" | "create" | "rename" | "delete" | "put" | "remove" | "move";
const OPERATIONS: readonly Operation[] = [
  "list",
  "create",
  "rename",
  "delete",
  "put",
  "remove",
  "move",
];
const WRITES = [
  "create",
  "rename",
  "delete",
  "putChannel",
  "removeChannel",
  "move",
] as const;
function run(
  service: Service,
  operation: Operation,
  departmentId: string | null = DEPT,
) {
  switch (operation) {
    case "list":
      return service.list(ACTOR, departmentId, { view: "manage", limit: 20 });
    case "create":
      return service.create(ACTOR, departmentId, {
        name: "[UNIT_TEST_418]作成",
      });
    case "rename":
      return service.rename(ACTOR, FOLDER, {
        name: "[UNIT_TEST_418]改名",
        version: 3,
      });
    case "delete":
      return service.delete(ACTOR, FOLDER);
    case "put":
      return service.putChannel(ACTOR, FOLDER, CHANNEL);
    case "remove":
      return service.removeChannel(ACTOR, FOLDER, CHANNEL);
    case "move":
      return service.move(ACTOR, FOLDER, { version: 3, direction: "down" });
  }
}
async function errorOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("想定した失敗が起きませんでした");
}
function noWrites(repo: ReturnType<typeof repository>) {
  for (const key of WRITES) expect(repo[key]).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("#418 2-7 AC-1: Serviceの判定の順と範囲", () => {
  it("#418 2-7 AC-1: SV01 フォルダ・部署の不存在404はauthorizeより先で、書かない", async () => {
    const missingFolder = build(repository({ folders: [null] }));
    expect(
      await errorOf(() => run(missingFolder.service, "rename")),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(missingFolder.authorize).not.toHaveBeenCalled();
    noWrites(missingFolder.repo);
    const missingDepartment = build(repository({ departmentExists: false }));
    expect(
      await errorOf(() => run(missingDepartment.service, "create")),
    ).toMatchObject({ code: "NOT_FOUND" });
    expect(missingDepartment.authorize).not.toHaveBeenCalled();
    noWrites(missingDepartment.repo);
  });

  it("#418 2-7 AC-1: SV01 入れる操作はフォルダ→authorize→チャンネル状態→書込の順", async () => {
    const { service, repo, authorize } = build();
    await run(service, "put");
    expect(authorize).toHaveBeenCalledWith(
      { userId: ACTOR.userId },
      PERMISSION,
      { type: "department", departmentId: DEPT },
    );
    expect(repo.events.indexOf("folder")).toBeLessThan(
      repo.events.indexOf("roles"),
    );
    expect(repo.events.indexOf("roles")).toBeLessThan(
      repo.events.indexOf("channel"),
    );
    expect(repo.events.indexOf("channel")).toBeLessThan(
      repo.events.indexOf("put"),
    );
  });

  it("#418 2-7 AC-1: SV01 権限のない人へ種類・版・端の409を見せずauthorizeの403を伝える", async () => {
    for (const operation of ["put", "rename", "move"] as const) {
      const ctx = build(
        repository({
          channels: [channel({ purpose: "announcement" })],
          folders: [folder({ version: 99 })],
          neighbors: [null],
        }),
        [facts("member")],
      );
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(1);
      noWrites(ctx.repo);
    }
  });

  it("#418 2-7 AC-1・AC-4: SV01 入れる操作の状態404とお知らせ409は認可の後で判定して書かない", async () => {
    for (const invalid of [
      null,
      channel({ departmentId: OTHER }),
      channel({ purpose: "case" }),
      channel({ deletedAt: "2026-12-01T00:00:00.000Z" }),
    ]) {
      const ctx = build(repository({ channels: [invalid] }));
      expect(await errorOf(() => run(ctx.service, "put"))).toMatchObject({
        code: "NOT_FOUND",
        message: "チャンネルが見つかりません",
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(1);
      noWrites(ctx.repo);
    }
    const announcement = build(
      repository({ channels: [channel({ purpose: "announcement" })] }),
    );
    expect(await errorOf(() => run(announcement.service, "put"))).toMatchObject(
      {
        code: "CONFLICT",
        message: "お知らせのチャンネルはフォルダに入れられません",
      },
    );
    expect(announcement.authorize).toHaveBeenCalledTimes(1);
    noWrites(announcement.repo);
  });

  it("#418 2-7 AC-4: SV01 外す操作は所属が残ればチャンネルの状態を理由に拒否しない", async () => {
    for (const changed of [
      null,
      channel({ purpose: "announcement" }),
      channel({ purpose: "case" }),
      channel({ deletedAt: "2026-12-01T00:00:00.000Z" }),
    ]) {
      const ctx = build(repository({ channels: [changed] }));
      await run(ctx.service, "remove");
      expect(ctx.repo.removeChannel).toHaveBeenCalledTimes(1);
    }
    const missing = build(repository({ memberships: [null] }));
    expect(await errorOf(() => run(missing.service, "remove"))).toMatchObject({
      code: "NOT_FOUND",
    });
    noWrites(missing.repo);
  });

  it("#418 2-7 AC-1・AC-2: SV01 版の不一致・移動端は認可の後の409で書かない", async () => {
    for (const operation of ["rename", "move"] as const) {
      const ctx = build(repository({ folders: [folder({ version: 4 })] }));
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "CONFLICT",
        message: VERSION_MESSAGE,
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(1);
      noWrites(ctx.repo);
    }
    const edge = build(repository({ neighbors: [null] }));
    expect(await errorOf(() => run(edge.service, "move"))).toMatchObject({
      code: "CONFLICT",
      message: "これ以上動かせません",
    });
    noWrites(edge.repo);
  });

  it.each(OPERATIONS)(
    "#418 2-7 AC-1: SV02 オーナーの%sは自部署だけ許可、他部署と会社は403",
    async (operation) => {
      await run(build().service, operation);
      for (const departmentId of [OTHER, null]) {
        const ctx = build(
          repository({
            folders: [folder({ departmentId })],
            channels: [channel({ departmentId })],
          }),
        );
        expect(
          await errorOf(() => run(ctx.service, operation, departmentId)),
        ).toMatchObject({ code: "FORBIDDEN" });
        noWrites(ctx.repo);
      }
    },
  );

  it.each(OPERATIONS)(
    "#418 2-7 AC-1: SV03 全体管理者の%sは全部署・会社・無効部署を許可",
    async (operation) => {
      for (const departmentId of [DEPT, OTHER, null]) {
        const ctx = build(
          repository({
            folders: [folder({ departmentId })],
            channels: [channel({ departmentId })],
            departmentActive: false,
          }),
          [facts("admin")],
        );
        await run(ctx.service, operation, departmentId);
        expect(ctx.authorize).toHaveBeenCalledWith(
          { userId: ACTOR.userId },
          PERMISSION,
          departmentId === null
            ? { type: "company" }
            : { type: "department", departmentId },
        );
      }
    },
  );

  it.each(OPERATIONS)(
    "#418 2-7 AC-1: SV04 一般社員の管理%sは403で書き込まない",
    async (operation) => {
      const ctx = build(repository(), [facts("member")]);
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(ctx.authorize).toHaveBeenCalled();
      noWrites(ctx.repo);
    },
  );
});

describe("#418 2-7 AC-1・AC-4: SV05 書き込み0行・前提の競合の後の分類", () => {
  it("#418 2-7 AC-1・AC-2: SV05 作成の並びの競合は資格を読み直して再試行を案内する409", async () => {
    const ctx = build(
      repository({ outcome: new ChannelFolderConflictError() }),
    );
    expect(await errorOf(() => run(ctx.service, "create"))).toMatchObject({
      code: "CONFLICT",
      message: "ほかの操作と重なりました。もう一度お試しください",
    });
    expect(ctx.repo.isUserActive).toHaveBeenCalledWith(ACTOR.userId);
  });
  for (const operation of [
    "rename",
    "delete",
    "put",
    "remove",
    "move",
  ] as const) {
    it(`#418 2-7 AC-1: SV05 ${operation}の0行後は操作者無効401がフォルダ消失・権限喪失より先`, async () => {
      const ctx = build(
        repository({
          outcome: "zero",
          actorActive: false,
          folders: [folder(), null],
        }),
        [facts("owner"), facts("member")],
      );
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "UNAUTHENTICATED",
      });
      expect(ctx.repo.findFolder).toHaveBeenCalledTimes(1);
      expect(ctx.repo.isUserActive).toHaveBeenCalledWith(ACTOR.userId);
    });
    it(`#418 2-7 AC-1: SV05 ${operation}の0行後はフォルダ消失404が権限喪失より先`, async () => {
      const ctx = build(
        repository({ outcome: "zero", folders: [folder(), null] }),
        [facts("owner"), facts("member")],
      );
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "NOT_FOUND",
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(1);
    });
    it(`#418 2-7 AC-1: SV05 ${operation}の0行後に管理資格を失えばauthorizeで403`, async () => {
      const ctx = build(repository({ outcome: "zero" }), [
        facts("owner"),
        facts("member"),
      ]);
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(2);
    });
    it(`#418 2-7 AC-1: SV05 ${operation}の0行後に原因が特定できなければ成功にせず例外`, async () => {
      const ctx = build(repository({ outcome: "zero" }));
      const error = await errorOf(() => run(ctx.service, operation));
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(AppError);
    });
    it(`#418 2-7 AC-1: SV05 ${operation}の未知のDB例外を同じ例外のまま伝える`, async () => {
      const dbError = new Error("[UNIT_TEST_418]未分類のDB障害");
      const ctx = build(repository({ outcome: dbError }));
      expect(await errorOf(() => run(ctx.service, operation))).toBe(dbError);
      expect(ctx.repo.isUserActive).not.toHaveBeenCalled();
    });
    it(`#418 2-7 AC-1: SV05 ${operation}の既知の前提エラーは操作者の再読へ通す`, async () => {
      const ctx = build(
        repository({
          outcome: new ChannelFolderConflictError(),
          actorActive: false,
        }),
      );
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "UNAUTHENTICATED",
      });
      expect(ctx.repo.isUserActive).toHaveBeenCalledTimes(1);
    });
  }

  it.each([
    ["消失", null],
    ["他部署", channel({ departmentId: OTHER })],
    ["案件", channel({ purpose: "case" })],
    ["アーカイブ", channel({ deletedAt: "2026-12-01T00:00:00.000Z" })],
  ] as const)(
    "#418 2-7 AC-1・AC-4: SV05 入れる操作の0行後にチャンネルが%sなら404",
    async (_label, changed) => {
      const ctx = build(
        repository({ outcome: "zero", channels: [channel(), changed] }),
      );
      expect(await errorOf(() => run(ctx.service, "put"))).toMatchObject({
        code: "NOT_FOUND",
      });
      expect(ctx.authorize).toHaveBeenCalledTimes(2);
    },
  );

  it("#418 2-7 AC-4: SV05 入れる操作の0行後にお知らせへ変われば409", async () => {
    const ctx = build(
      repository({
        outcome: "zero",
        channels: [channel(), channel({ purpose: "announcement" })],
      }),
    );
    expect(await errorOf(() => run(ctx.service, "put"))).toMatchObject({
      code: "CONFLICT",
      message: "お知らせのチャンネルはフォルダに入れられません",
    });
  });

  it("#418 2-7 AC-4: SV05 外す操作の0行後に対象フォルダへ所属していなければ404", async () => {
    for (const changed of [null, { folderId: NEIGHBOR }]) {
      const ctx = build(
        repository({
          outcome: "zero",
          memberships: [{ folderId: FOLDER }, changed],
        }),
      );
      expect(await errorOf(() => run(ctx.service, "remove"))).toMatchObject({
        code: "NOT_FOUND",
      });
      expect(ctx.repo.findChannelFolder).toHaveBeenCalledTimes(2);
    }
  });

  it.each(["rename", "move"] as const)(
    "#418 2-7 AC-1・AC-2: SV05 %sの0行後に版が変われば409",
    async (operation) => {
      const ctx = build(
        repository({
          outcome: "zero",
          folders: [folder(), folder({ version: 4 })],
        }),
      );
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "CONFLICT",
        message: VERSION_MESSAGE,
      });
    },
  );

  it("#418 2-7 AC-2: SV05 隣の変更・消失は409、前提エラーも同じ読み直しへ通す", async () => {
    for (const changed of [
      null,
      folder({ id: NEIGHBOR, sortOrder: 2, version: 4 }),
      folder({ id: "01J418FXDR0000000000000002", sortOrder: 2 }),
    ]) {
      const ctx = build(
        repository({
          outcome: new ChannelFolderConflictError(),
          neighbors: [folder({ id: NEIGHBOR, sortOrder: 2 }), changed],
        }),
      );
      expect(await errorOf(() => run(ctx.service, "move"))).toMatchObject({
        code: "CONFLICT",
      });
      expect(ctx.repo.isUserActive).toHaveBeenCalledTimes(1);
    }
  });

  it("#418 2-7 AC-1・AC-9: SV05 重複名は既定の409、作成0行も操作者と資格を読み直す", async () => {
    for (const operation of ["create", "rename"] as const) {
      const ctx = build(repository({ outcome: new FolderNameTakenError() }));
      expect(await errorOf(() => run(ctx.service, operation))).toMatchObject({
        code: "CONFLICT",
        message: "同じ名前のフォルダがあります",
      });
    }
    const inactive = build(repository({ outcome: "zero", actorActive: false }));
    expect(await errorOf(() => run(inactive.service, "create"))).toMatchObject({
      code: "UNAUTHENTICATED",
    });
    const lost = build(repository({ outcome: "zero" }), [
      facts("owner"),
      facts("member"),
    ]);
    expect(await errorOf(() => run(lost.service, "create"))).toMatchObject({
      code: "FORBIDDEN",
    });
    const removedDepartment = build(repository({ outcome: "zero" }));
    removedDepartment.repo.findDepartment
      .mockResolvedValueOnce({ id: DEPT, isActive: true })
      .mockResolvedValueOnce(null);
    expect(
      await errorOf(() => run(removedDepartment.service, "create")),
    ).toMatchObject({ code: "NOT_FOUND" });
    const unchanged = build(repository({ outcome: "zero" }));
    const error = await errorOf(() => run(unchanged.service, "create"));
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AppError);
    const dbError = new Error("[UNIT_TEST_418]作成の未分類DB障害");
    expect(
      await errorOf(() =>
        run(build(repository({ outcome: dbError })).service, "create"),
      ),
    ).toBe(dbError);
  });
});

describe("#418 2-7 AC-1・AC-8: 資格の再読と再認証不要", () => {
  it("#418 2-7 AC-8: SV06 再認証の項目がないactorで全管理操作に成功する", async () => {
    for (const operation of OPERATIONS) {
      const ctx = build();
      await run(ctx.service, operation);
      expect(ctx.authorize).toHaveBeenCalled();
    }
  });

  it("#418 2-7 AC-1: SV07 管理一覧0件なら資格を再読し、失った人は403、有資格なら空200", async () => {
    const lost = build(repository({ emptyList: true }), [
      facts("owner"),
      facts("member"),
    ]);
    expect(await errorOf(() => run(lost.service, "list"))).toMatchObject({
      code: "FORBIDDEN",
    });
    expect(lost.repo.list).toHaveBeenCalledTimes(1);
    expect(lost.roleAssignments.findByUserId).toHaveBeenCalledTimes(2);
    const kept = build(repository({ emptyList: true }));
    expect(await run(kept.service, "list")).toEqual({
      items: [],
      unfiledChannels: [],
      nextCursor: null,
      canManage: true,
    });
    expect(kept.roleAssignments.findByUserId).toHaveBeenCalledTimes(2);
  });

  it.each([
    `${OTHER}:0000000001`,
    `${DEPT}:abcdefghij`,
    `${DEPT}:00000000001`,
    "company:0000000001",
    1,
  ])(
    "#418 2-7 AC-2: SV08 復号済みでも範囲・数値の形が不正なカーソル%jは422 fields=cursor",
    async (v) => {
      const ctx = build();
      const cursor: CursorPayload = { v, id: FOLDER };
      const error = await errorOf(() =>
        ctx.service.list(ACTOR, DEPT, { view: "normal", limit: 20, cursor }),
      );
      expect(error).toMatchObject({
        code: "VALIDATION_ERROR",
        details: { fields: ["cursor"] },
      });
      expect(ctx.repo.list).not.toHaveBeenCalled();
    },
  );
});

describe("#418 2-7: 残った変異の判定に基づくServiceの境界", () => {
  it("#418 2-7 AC-1: 変異 S002 利用者の割り当てが消えた通常一覧はcanManage=falseを返す", async () => {
    const { service } = build(repository(), [null]);
    const page = await service.list(ACTOR, DEPT, { view: "normal", limit: 20 });
    expect(page.canManage).toBe(false);
    expect(page.items.map((item) => item.id)).toEqual([FOLDER]);
  });

  it("#418 2-7 AC-1: 変異 S003 部署の不存在は404と利用者向けの説明を返す", async () => {
    const { service } = build(repository({ departmentExists: false }));
    expect(await errorOf(() => run(service, "create"))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      userMessage: "部署が見つかりません",
    });
  });

  it("#418 2-7 AC-4: 変異 S004 所属しないチャンネルを外す操作は404と説明を返す", async () => {
    const { service } = build(repository({ memberships: [null] }));
    expect(await errorOf(() => run(service, "remove"))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
      userMessage: "チャンネルが見つかりません",
    });
  });

  it("#418 2-7 AC-1: 変異 S005 書き込みの前提を失った無効な操作者に再ログインを案内する", async () => {
    const { service } = build(
      repository({ outcome: "zero", actorActive: false }),
    );
    expect(await errorOf(() => run(service, "rename"))).toMatchObject({
      status: 401,
      code: "UNAUTHENTICATED",
      userMessage: "ログインしてください",
    });
  });

  it("#418 2-7 AC-2: 変異 S007・S008 読み直し時の版が同じでも既知の前提違反は再読を案内する409", async () => {
    const { service } = build(
      repository({ outcome: new ChannelFolderConflictError() }),
    );
    expect(await errorOf(() => run(service, "rename"))).toMatchObject({
      status: 409,
      code: "CONFLICT",
      userMessage: "ほかの人が先に変更しました。読み込み直してください",
    });
  });

  it.each([
    { mutants: "S011・S012・S013", label: "フォルダだけ", hasFolder: true },
    {
      mutants: "S011・S012・S014",
      label: "フォルダなしのチャンネルだけ",
      hasFolder: false,
    },
  ])(
    "#418 2-7 AC-1: 変異 $mutants $labelの取得は空一覧として資格を再読しない",
    async ({ hasFolder }) => {
      const items = [
        {
          id: FOLDER,
          name: "[UNIT_TEST_418]単体",
          sortOrder: 1,
          version: 3,
          channels: [],
        },
      ];
      const unfiledChannels = [
        {
          id: CHANNEL,
          name: "[UNIT_TEST_418]未分類",
          visibility: "public" as const,
          purpose: "normal" as const,
          joined: false,
        },
      ];
      const page = {
        items: hasFolder ? items : [],
        unfiledChannels: hasFolder ? [] : unfiledChannels,
        nextCursor: null,
      };
      const { service, roleAssignments } = build(repository({ page }), [
        facts("owner"),
        facts("member"),
      ]);
      expect(await run(service, "list")).toEqual({ ...page, canManage: true });
      expect(roleAssignments.findByUserId).toHaveBeenCalledTimes(1);
    },
  );

  it("#418 2-7 AC-1: 変異 S015 空一覧の取得後に資格を失った人へ403と説明を返す", async () => {
    const { service } = build(repository({ emptyList: true }), [
      facts("owner"),
      facts("member"),
    ]);
    expect(await errorOf(() => run(service, "list"))).toMatchObject({
      status: 403,
      code: "FORBIDDEN",
      userMessage: "この操作を行う権限がありません",
    });
  });

  it.each([
    { mutants: "S017", label: "消失", latest: null },
    {
      mutants: "S017・S018",
      label: "別の隣",
      latest: folder({ id: "01J418FXDR0000000000000002", sortOrder: 2 }),
    },
    {
      mutants: "S017・S019",
      label: "隣の版",
      latest: folder({ id: NEIGHBOR, sortOrder: 2, version: 4 }),
    },
    {
      mutants: "S017・S020",
      label: "隣の並びの値",
      latest: folder({ id: NEIGHBOR, sortOrder: 3 }),
    },
  ])(
    "#418 2-7 AC-2: 変異 $mutants 0行後の$labelの変化は原因不明の500にせず409",
    async ({ latest }) => {
      const { service } = build(
        repository({
          outcome: "zero",
          neighbors: [folder({ id: NEIGHBOR, sortOrder: 2 }), latest],
        }),
      );
      expect(await errorOf(() => run(service, "move"))).toMatchObject({
        status: 409,
        code: "CONFLICT",
        userMessage: "ほかの人が先に変更しました。読み込み直してください",
      });
    },
  );
});
