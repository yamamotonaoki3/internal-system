import { afterEach, beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  archiveEvents,
  archiveNotifications,
  channelVersion,
  insertManagedChannel,
  manageAudits,
  managedChannelRow,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
  purgeRecord,
} from "../../test/channel-purge-fixtures";
import {
  insertChannel,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
} from "../../test/department-fixtures";
import {
  insertModifyUser,
  newSessionFor,
} from "../../test/message-modify-fixtures";
import { testId } from "../../test/role-fixtures";
import { createThreadWorld } from "../../test/thread-fixtures";

let world: Awaited<ReturnType<typeof createThreadWorld>>;
const purging = new Set<string>();
const detail = (room: string) => `/api/channels/${room}`;
const patch = (room: string, token: string, body: Record<string, unknown>) =>
  apiRequest("PATCH", detail(room), { token, body });

beforeEach(async () => {
  world = await createThreadWorld("499_manage");
  await makeOwner(world.alice.userId, world.dept.id);
  await makeGlobalAdmin(world.dave.userId);
});
afterEach(async () => {
  await cleanupPurgeScenario(purging);
  purging.clear();
});

it.each(["owner", "admin"] as const)(
  "#499 2-6 AC-6（AC-3）: %s は名前・説明を変更してもアーカイブの状態を保つ",
  async (role) => {
    const { alice, bob, dave, channel } = world;
    const actor = role === "owner" ? alice : dave;
    await markArchived(channel, alice.userId);
    const before = await managedChannelRow(channel);
    const events = await archiveEvents(channel);
    const version = await channelVersion(channel);
    const name = "E2E_TEST_499_変更後";
    const description = "[E2E_TEST] #499 説明";
    const result = await patch(channel, actor.token, {
      version,
      name,
      description,
    });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({
      id: channel,
      name,
      description,
      version: version + 1,
    });
    expect(await managedChannelRow(channel)).toMatchObject({
      name,
      description,
      version: version + 1,
      deleted_at: before?.deleted_at,
      deleted_by: before?.deleted_by,
    });
    expect(await archiveEvents(channel)).toEqual(events);
    expect(await archiveNotifications(channel)).toEqual([]);
    const audits = await manageAudits(channel, "channel.update");
    expect(audits).toEqual([
      expect.objectContaining({ actor_id: actor.userId, result: "success" }),
    ]);
    expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
      fields: "name,description",
    });
    for (const [path, token] of [
      [detail(channel), bob.token],
      [`/api/admin/channels/${channel}`, actor.token],
    ] as const) {
      const updated = await apiRequest("GET", path, { token });
      expect(updated.status).toBe(200);
      expect(await updated.json()).toMatchObject({ name, description });
    }
  },
);

it("#499 2-6 AC-6（AC-3）: 読める一般社員の変更・アーカイブ・復元は403で、非公開の未参加者は404", async () => {
  const { channel, alice, carol } = world;
  const otherDept = await insertDepartmentWithChannels("499 別部署の管理");
  const otherOwner = await insertModifyUser(
    "testuser_499_otherowner",
    otherDept.id,
  );
  await makeOwner(otherOwner.userId, otherDept.id);
  const privateRoom = await insertManagedChannel("499 管理非公開", {
    departmentId: world.dept.id,
    visibility: "private",
  });
  for (const room of [channel, privateRoom])
    await markArchived(room, alice.userId);
  for (const [room, status, code] of [
    [channel, 403, "FORBIDDEN"],
    [privateRoom, 404, "NOT_FOUND"],
    [testId("499NONE"), 404, "NOT_FOUND"],
  ] as const) {
    const version =
      room === channel || room === privateRoom ? await channelVersion(room) : 2;
    for (const actor of [carol, otherOwner]) {
      const response = await patch(room, actor.token, {
        version,
        description: "[E2E_TEST] #499",
      });
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject({ code });
    }
    for (const command of ["delete", "restore"]) {
      const result = await apiRequest("POST", `${detail(room)}/${command}`, {
        token: carol.token,
        body: { version },
      });
      expect(result.status).toBe(status);
      expect(await result.json()).toMatchObject({ code });
    }
  }
  expect(await manageAudits(channel)).toEqual([]);
  expect(await manageAudits(privateRoom)).toEqual([]);
});

it("#499 2-6 AC-6・AC-7（AC-3）: 説明を変更した後に古い版で削除・復元しようとすると409", async () => {
  const { channel, alice, dave } = world;
  await markArchived(channel, alice.userId);
  const version = await channelVersion(channel);
  const description = "[E2E_TEST] #499 版を進める";
  expect(
    (await patch(channel, alice.token, { version, description })).status,
  ).toBe(200);
  const result = await apiRequest(
    "POST",
    `/api/admin/channels/${channel}/purge`,
    {
      token: await newSessionFor(dave.userId, 0),
      body: { version, reason: "[E2E_TEST] #499 削除の確認" },
    },
  );
  expect(result.status).toBe(409);
  expect(await result.json()).toMatchObject({
    code: "CONFLICT",
    reason: "version",
  });
  const restore = await apiRequest("POST", `${detail(channel)}/restore`, {
    token: await newSessionFor(alice.userId, 0),
    body: { version },
  });
  expect(restore.status).toBe(409);
  expect(await restore.json()).toMatchObject({ code: "CONFLICT" });
  expect(await purgeRecord(channel)).toBeNull();
  expect(await managedChannelRow(channel)).toMatchObject({
    version: version + 1,
    description,
    deleted_at: expect.any(String),
  });
  expect(await manageAudits(channel, "channel.purge")).toEqual([]);
  expect(await archiveNotifications(channel)).toEqual([]);
});

it("#499 2-6 AC-6（AC-3）: 使用中・アーカイブ中の別のチャンネル名との重複は409", async () => {
  const { channel, dept, alice } = world;
  const name = "E2E_TEST_499_同名";
  const other = await insertChannel({
    departmentId: dept.id,
    purpose: "normal",
    name,
  });
  await markArchived(channel, alice.userId);
  const version = await channelVersion(channel);
  for (const archiveOther of [false, true]) {
    if (archiveOther) await markArchived(other, alice.userId);
    const response = await patch(channel, alice.token, {
      version,
      name,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      message: "同じ名前のチャンネルがあります",
    });
  }
  expect(await manageAudits(channel)).toEqual([]);
});

it("#499 2-6 AC-6・AC-7（AC-3）: 削除中は説明を変えられず、アーカイブ中の部署専用も変更不可", async () => {
  const { channel, dept, alice } = world;
  for (const room of [channel, dept.dedicatedChannelId])
    await markArchived(room, alice.userId);
  purging.add(channel);
  await markPurging(channel, alice.userId);
  for (const room of [channel, dept.dedicatedChannelId]) {
    const version = await channelVersion(room);
    const response = await patch(room, alice.token, {
      version,
      description: "[E2E_TEST] #499 説明",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject(
      room === channel
        ? { code: "CONFLICT", message: "削除中です" }
        : { code: "CONFLICT" },
    );
    expect(await managedChannelRow(room)).toMatchObject({
      version,
      description: "",
    });
    expect(await manageAudits(room)).toEqual([]);
  }
});
