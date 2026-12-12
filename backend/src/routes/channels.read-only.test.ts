// #134 AC-1（1-3 AC-6・C-143(1)・改訂1 指摘2）: チャンネルの詳細（EP-2-06 GET /api/channels/:channelId）の readOnly。
// readOnly は「チャンネルの部署が無効（C-143(1)：読み取り専用）」なら true。部署のない会社直属のチャンネルは false（計画レビュー2回目の補足：
// 部署は外部結合で読み、会社直属のチャンネルを落とさない）。参加の有無にかかわらず返す（項目の追加で互換を保つ）。
// #154 AC-1: 部署の有効性を投稿・自分での参加に適用する。データは架空。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest, insertReadyUser } from "../../test/api-request";
import {
  AUTH_TRACE_PREFIX,
  cleanupAuthTestData,
} from "../../test/auth-fixtures";
import { setDepartmentActive } from "../../test/case-request-fixtures";
import { companyGeneralRoomId } from "../../test/company-general-fixtures";
import {
  TEST_TAG,
  cleanupDepartmentTestData,
  insertChannel,
  insertDepartmentWithChannels,
  insertMember,
  membersOf,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { deactivateDepartment } from "../../test/message-modify-fixtures";
import { withChannels } from "../db/channel.repository";
import { createChannelService } from "../services/channel.service";

type User = { userId: string; token: string };
type Detail = { readOnly?: unknown; canPost?: boolean; joined?: boolean };

let dept: SeededDepartment;
let member: User;
let stranger: User;

async function detailOf(roomId: string, user: User): Promise<Detail> {
  const response = await apiRequest("GET", `/api/channels/${roomId}`, {
    token: user.token,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Detail;
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  dept = await insertDepartmentWithChannels("読み取り専用");
  member = await insertReadyUser("testuser_154a_channel_member", dept.id);
  stranger = await insertReadyUser("testuser_154a_channel_stranger", dept.id);
  await insertMember(dept.dedicatedChannelId, member.userId);
  await insertMember(dept.announcementChannelId, member.userId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

describe("#134 AC-1（1-3 AC-6）EP-2-06 の readOnly", () => {
  it.each(["dedicatedChannelId", "announcementChannelId"] as const)(
    "#134 AC-1（1-3 AC-6）: 部署が有効なチャンネル（%s）の readOnly は false（真偽値）",
    async (key) => {
      expect((await detailOf(dept[key], member)).readOnly).toBe(false);
    },
  );

  it.each(["dedicatedChannelId", "announcementChannelId"] as const)(
    "#134 AC-1（1-3 AC-6・C-143(1)）: 部署が無効なチャンネル（%s）の readOnly は true",
    async (key) => {
      await deactivateDepartment(dept.id);
      expect((await detailOf(dept[key], member)).readOnly).toBe(true);
    },
  );

  it("#134 AC-1（1-3 AC-6）: 部署が無効な通常のチャンネル（normal）も readOnly は true", async () => {
    const roomId = await insertChannel({
      name: `${TEST_TAG}無効の部署の通常`,
      purpose: "normal",
      departmentId: dept.id,
    });
    await deactivateDepartment(dept.id);
    expect((await detailOf(roomId, member)).readOnly).toBe(true);
  });

  it("#134 AC-1（1-3 AC-6）: 未参加の公開チャンネルの詳細にも readOnly が付く（部署が無効なら true）", async () => {
    await deactivateDepartment(dept.id);
    const detail = await detailOf(dept.dedicatedChannelId, stranger);
    expect(detail.joined).toBe(false);
    expect(detail.readOnly).toBe(true);
  });

  it("#134 AC-1（計画レビュー2回目）: 部署のない会社直属のチャンネル（全社連絡）の readOnly は false で、詳細は落ちない", async () => {
    const general = (await companyGeneralRoomId()) ?? "";
    expect(general).not.toBe("");
    await insertMember(general, member.userId);
    expect((await detailOf(general, member)).readOnly).toBe(false);
    expect((await detailOf(general, stranger)).readOnly).toBe(false);
  });

  it("#154 AC-1 A-9: 部署が無効なら参加者の canPost は false、有効な状態では true", async () => {
    const roomId = dept.dedicatedChannelId;
    await deactivateDepartment(dept.id);
    expect(await detailOf(roomId, member)).toMatchObject({
      readOnly: true,
      canPost: false,
    });
    await setDepartmentActive(dept.id, true);
    expect(await detailOf(roomId, member)).toMatchObject({
      readOnly: false,
      canPost: true,
    });
  });
});

async function expectNoJoinAudit(roomId: string) {
  const audit = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM audit_logs WHERE action = 'channel.join' AND target_id = ?",
  )
    .bind(roomId)
    .first<{ count: number }>();
  expect(audit?.count).toBe(0);
}

async function expectNoNewJoin(roomId: string) {
  expect(await membersOf(roomId)).toEqual([member.userId]);
  await expectNoJoinAudit(roomId);
}

function joinAt(roomId: string, userId: string) {
  return env.DB.prepare(
    "SELECT joined_at FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(roomId, userId)
    .first<string>("joined_at");
}

function joinWithBatchChange(
  before: () => Promise<void>,
  after?: () => Promise<void>,
) {
  const db = new Proxy(env.DB, {
    get(target, property) {
      if (property === "batch")
        return async <T>(statements: D1PreparedStatement[]) => {
          await before();
          const result = await target.batch<T>(statements);
          await after?.();
          return result;
        };
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return (roomId: string, user: User) =>
    withChannels({ ...env, DB: db }, (repository) =>
      createChannelService(repository).join(
        { userId: user.userId, traceId: `${AUTH_TRACE_PREFIX}154a` },
        roomId,
      ),
    );
}

it("#154 AC-1 A-12（U-7）: 無効な部署の公開チャンネルに参加できず、参加と成功監査の行は増えない", async () => {
  const roomId = dept.dedicatedChannelId;
  await deactivateDepartment(dept.id);
  const response = await apiRequest("POST", `/api/channels/${roomId}/join`, {
    token: stranger.token,
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    code: "CONFLICT",
    message: "部署が無効になっているため、参加できません",
  });
  await expectNoNewJoin(roomId);
});

it("#154 AC-1（コードレビュー1回目 5）: 無効な部署の既存参加者も409になり、参加日時が変わらない", async () => {
  const roomId = dept.dedicatedChannelId;
  const joinedAt = await joinAt(roomId, member.userId);
  expect(joinedAt).not.toBeNull();
  await deactivateDepartment(dept.id);
  const response = await apiRequest("POST", `/api/channels/${roomId}/join`, {
    token: member.token,
  });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({
    code: "CONFLICT",
    message: "部署が無効になっているため、参加できません",
  });
  expect(await joinAt(roomId, member.userId)).toBe(joinedAt);
  await expectNoNewJoin(roomId);
});

it.each(["batch の前", "batch の直後"] as const)(
  "#154 AC-1（コードレビュー1回目 1）: 部署の無効化と重なり別の処理の参加行が%sにあっても409",
  async (timing) => {
    const roomId = dept.dedicatedChannelId;
    const addMember = () => insertMember(roomId, stranger.userId);
    const join = joinWithBatchChange(
      async () => {
        if (timing === "batch の前") await addMember();
        await deactivateDepartment(dept.id);
      },
      timing === "batch の直後" ? addMember : undefined,
    );
    await expect(join(roomId, stranger)).rejects.toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    expect(await joinAt(roomId, stranger.userId)).not.toBeNull();
    await expectNoJoinAudit(roomId);
  },
);

it("#154 AC-1（コードレビュー1回目 1）: 有効な公開チャンネルでは、先に確定した参加日時を返し成功監査を重ねない", async () => {
  const roomId = dept.dedicatedChannelId;
  const join = joinWithBatchChange(() => insertMember(roomId, stranger.userId));
  const result = await join(roomId, stranger);
  expect(result).toMatchObject({ channelId: roomId });
  expect(result.joinedAt).toBe(await joinAt(roomId, stranger.userId));
  await expectNoJoinAudit(roomId);
});

it("#154 AC-1 A-12（U-7）: 参加先の部署が確認時点で無効なら参加の書き込みを呼ばない", async () => {
  await deactivateDepartment(dept.id);
  await withChannels(env, async (repository) => {
    const join = vi.fn(repository.join);
    const service = createChannelService({ ...repository, join });
    await expect(
      service.join(
        { userId: stranger.userId, traceId: `${AUTH_TRACE_PREFIX}154a` },
        dept.dedicatedChannelId,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(join).not.toHaveBeenCalled();
  });
});

it.each([
  ["部署の無効化", "CONFLICT", 409],
  ["非公開化と部署の無効化", "NOT_FOUND", 404],
  ["本人と部署の無効化", "UNAUTHENTICATED", 401],
] as const)(
  "#154 AC-1 A-12（計画レビュー重大2）: 参加の確認後に%sが確定した場合は %s %i で、参加行と成功監査は増えない",
  async (change, code, status) => {
    const roomId = await insertChannel({
      name: `${TEST_TAG}154a 参加の競合`,
      purpose: "normal",
      departmentId: dept.id,
    });
    await insertMember(roomId, member.userId);
    await withChannels(env, async (repository) => {
      const service = createChannelService({
        ...repository,
        async join(input) {
          await deactivateDepartment(dept.id);
          if (change === "非公開化と部署の無効化")
            await env.DB.prepare(
              "UPDATE channels SET visibility = 'private' WHERE room_id = ?",
            )
              .bind(roomId)
              .run();
          if (change === "本人と部署の無効化")
            await deactivateUser(stranger.userId);
          return repository.join(input);
        },
      });
      await expect(
        service.join(
          {
            userId: stranger.userId,
            traceId: `${AUTH_TRACE_PREFIX}154a`,
          },
          roomId,
        ),
      ).rejects.toMatchObject({ code, status });
    });
    await expectNoNewJoin(roomId);
    if (change === "部署の無効化")
      expect(await detailOf(roomId, stranger)).toMatchObject({
        joined: false,
        readOnly: true,
      });
  },
);

it("#154 AC-1 A-12（競合）: 参加の書き込みが0行になった後、招待で非公開チャンネルを読めるようになっても、自分での参加は404", async () => {
  const roomId = await insertChannel({
    name: `${TEST_TAG}154a 非公開化と招待`,
    purpose: "normal",
    departmentId: dept.id,
  });
  await withChannels(env, async (repository) => {
    const service = createChannelService({
      ...repository,
      async join(input) {
        await env.DB.prepare(
          "UPDATE channels SET visibility = 'private' WHERE room_id = ?",
        )
          .bind(roomId)
          .run();
        const joinedAt = await repository.join(input);
        expect(joinedAt).toBeNull();
        // 自分での参加が失敗した後、招待による参加と部署の無効化が確定する。
        await insertMember(roomId, stranger.userId);
        await deactivateDepartment(dept.id);
        return joinedAt;
      },
    });
    await expect(
      service.join(
        { userId: stranger.userId, traceId: `${AUTH_TRACE_PREFIX}154a` },
        roomId,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
  expect(await detailOf(roomId, stranger)).toMatchObject({
    joined: true,
    readOnly: true,
  });
});
