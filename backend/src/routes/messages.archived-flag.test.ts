// #500 AC-1：部屋のメッセージの一覧（EP-1-01）は、アーカイブ中のチャンネルのときだけ archived: true を付ける。
// 画面はこれを合図に詳細を取り直す（表示の制御だけで、認可には使わない）。データは架空。
import { beforeEach, expect, it } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import { insertDm } from "../../test/dm-fixtures";
import { testId } from "../../test/role-fixtures";
import {
  createThreadWorld,
  seedParent,
  ZERO,
} from "../../test/thread-fixtures";

let world: Awaited<ReturnType<typeof createThreadWorld>>;
let privateRoom: string;
let sequence = 0;
// 投稿の ID は番号で決まり、同じファイルのテストは DB を共有するため、テストごとに番号をずらす
const messageNo = (n: number) => sequence * 10 + n;
const messages = (roomId: string) => `/api/rooms/${roomId}/messages`;
const get = (path: string, token: string) => apiRequest("GET", path, { token });
const paths = (roomId: string) => [
  messages(roomId),
  `${messages(roomId)}?after=${ZERO}`,
];

beforeEach(async () => {
  world = await createThreadWorld(`500_flag_${++sequence}`);
  privateRoom = await insertManagedChannel(`500 非公開${sequence}`, {
    departmentId: world.dept.id,
    visibility: "private",
    members: [world.bob.userId],
  });
});

it("#500 AC-1: アーカイブ中のチャンネルの一覧（最新・after）は、読める人に archived: true を返す", async () => {
  const { alice, bob, carol, channel } = world;
  await seedParent(channel, bob.userId, messageNo(1));
  await seedParent(privateRoom, bob.userId, messageNo(2));
  await markArchived(channel, alice.userId);
  await markArchived(privateRoom, alice.userId);
  for (const [room, actor] of [
    [channel, bob],
    [channel, carol],
    [privateRoom, bob],
  ] as const) {
    for (const path of paths(room)) {
      const response = await get(path, actor.token);
      expect(response.status, path).toBe(200);
      expect(await response.json(), path).toMatchObject({ archived: true });
    }
  }
});

it("#500 AC-1: 使用中のチャンネルと DM の一覧（最新・after）には、archived の項目がない", async () => {
  const { alice, bob, channel } = world;
  const dm = await insertDm(alice.userId, bob.userId);
  await seedParent(channel, bob.userId, messageNo(1));
  for (const [room, actor] of [
    [channel, bob],
    [dm, alice],
  ] as const) {
    for (const path of paths(room)) {
      const response = await get(path, actor.token);
      expect(response.status, path).toBe(200);
      expect(await response.json(), path).not.toHaveProperty("archived");
    }
  }
});

it("#500 AC-1: 参加していない非公開のアーカイブは、存在しない部屋と同じ 404 で、archived を含まない", async () => {
  const { alice, carol } = world;
  await markArchived(privateRoom, alice.userId);
  const missing = testId("500MISSING");
  for (const [index, path] of paths(privateRoom).entries()) {
    const response = await get(path, carol.token);
    const absent = await get(paths(missing)[index] ?? "", carol.token);
    expect(response.status, path).toBe(404);
    expect(absent.status).toBe(404);
    const body = await response.json();
    expect(body).toEqual(await absent.json());
    expect(body).not.toHaveProperty("archived");
  }
});
