// #501 PR-B2 AC-3：部屋のメッセージの一覧（EP-1-01 最新・続き）とスレッドの返信の一覧（EP-1-07 最新・続き）は、
// ほかの管理者がアーカイブ前に「待つ」を押している間だけ、書き込める参加者に closeCall: true を付ける（計画 第4版 第4.3節 C-F1、6.2）。
// 印の真偽の境界は DB の試験（channel-close-call.db.test.ts）に置き、ここでは4つの経路すべてで、付く場合と項目そのものがない場合を見る。
// 期待値の根拠：
//   本人の決定（項目226）1 呼びかけは「待つ」から確定かキャンセルまで、2 操作者本人には呼びかけを出さない
//   C-244・計画 6.2（任意の closeCall: true。ないときは項目がない＝false は出ない。archived と同じ形。表示の制御だけで認可には使わない）
//   計画 2.5（呼びかけた人の今の資格を確かめる。見ている人が今も管理できる人として待っている間は隠す。見ている人は今書き込める参加者）
// 実装が前提とする約束（実装前）：PUT /api/channels/:channelId/close-call（本文 { waitId, active }）で待ち、止める。
// データは架空（testuser_501ccf_*、[UNIT_TEST]、@example.com）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "../../test/api-request";
import {
  cleanupCloseCallRows,
  removeOwner,
} from "../../test/channel-composer-fixtures";
import { markArchived } from "../../test/channel-manage-fixtures";
import { cleanupPurgeScenario } from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin, makeOwner } from "../../test/department-fixtures";
import {
  createThreadWorld,
  repliesPath,
  seedParent,
  ZERO,
  type ModifyUser,
} from "../../test/thread-fixtures";

let world: Awaited<ReturnType<typeof createThreadWorld>>;
let parentId: string;
let sequence = 0;
/** 部署のオーナー（参加者） */
let owner: ModifyUser;
/** 全体管理者（参加者） */
let admin: ModifyUser;
/** 書き込める参加者 */
let writer: ModifyUser;
/** 未参加の読み手（公開のチャンネルなので読める） */
let reader: ModifyUser;

const messagesPath = (roomId: string) => `/api/rooms/${roomId}/messages`;
const paths = () => [
  ["EP-1-01 最新", messagesPath(world.channel)],
  ["EP-1-01 続き", `${messagesPath(world.channel)}?after=${ZERO}`],
  ["EP-1-07 最新", repliesPath(parentId)],
  ["EP-1-07 続き", `${repliesPath(parentId)}?after=${ZERO}`],
];

function wait(user: ModifyUser, waitId: string, active = true) {
  return apiRequest("PUT", `/api/channels/${world.channel}/close-call`, {
    token: user.token,
    body: { waitId, active },
  });
}

async function expectStarted(user: ModifyUser, waitId: string) {
  const response = await wait(user, waitId);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ calling: true });
}

/** 4つの経路の成功の応答の本文（200 を確かめる） */
async function pagesFor(user: ModifyUser) {
  const pages: [string, Record<string, unknown>][] = [];
  for (const [label, path] of paths()) {
    const response = await apiRequest("GET", path, { token: user.token });
    expect(response.status, label).toBe(200);
    pages.push([label, (await response.json()) as Record<string, unknown>]);
  }
  return pages;
}

async function expectFlag(user: ModifyUser) {
  for (const [label, page] of await pagesFor(user))
    expect(page.closeCall, label).toBe(true);
}

async function expectNoFlag(user: ModifyUser) {
  for (const [label, page] of await pagesFor(user))
    expect(page, label).not.toHaveProperty("closeCall");
}

beforeEach(async () => {
  world = await createThreadWorld(`501ccf_${++sequence}`);
  owner = world.alice;
  admin = world.dave;
  writer = world.bob;
  reader = world.carol;
  await makeOwner(owner.userId, world.dept.id);
  await makeGlobalAdmin(admin.userId);
  parentId = await seedParent(world.channel, writer.userId, sequence * 10 + 1);
});

afterEach(async () => {
  vi.useRealTimers();
  try {
    expect(await cleanupCloseCallRows()).toEqual({ rows: 0, audits: 0 });
  } finally {
    await cleanupPurgeScenario(new Set());
  }
});

describe("#501 AC-3 一覧の印（C-F1）", () => {
  it("#501 AC-3（C-F1・決定1）: ほかの管理者の待機中は、書き込める参加者の4つの一覧に closeCall: true", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectFlag(writer);
  });

  it("#501 AC-3（C-F1・決定2）: 呼びかけた本人の一覧には項目そのものがない（対照：参加者には付く）", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectNoFlag(owner);
    await expectFlag(writer);
  });

  it("#501 AC-3（C-F1・決定2）: 両方待つ管理者（部署のオーナー・全体管理者）の一覧には項目がない（対照：参加者には付く）", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectStarted(admin, crypto.randomUUID());
    await expectNoFlag(owner);
    await expectNoFlag(admin);
    await expectFlag(writer);
  });

  it("#501 AC-3（C-F1・2.5）: 未参加の読み手の一覧には項目がない（対照：参加者には付く）", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectNoFlag(reader);
    await expectFlag(writer);
  });

  it("#501 AC-3（C-F1・決定1）: 停止の後は項目がない", async () => {
    const waitId = crypto.randomUUID();
    await expectStarted(owner, waitId);
    await expectFlag(writer);
    const stopped = await wait(owner, waitId, false);
    expect(await stopped.json()).toEqual({ calling: false });
    await expectNoFlag(writer);
  });

  it("#501 AC-3（C-F1・決定1）: 期限（最後の開始から30秒）の後は項目がない（時計を固定）", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(start);
    await expectStarted(owner, crypto.randomUUID());
    vi.setSystemTime(start + 29_999);
    await expectFlag(writer);
    vi.setSystemTime(start + 30_000);
    await expectNoFlag(writer);
  });

  it("#501 AC-3（C-F1・2.5）: 呼びかけた人がオーナーを外されると、期限の前でも項目がない", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectFlag(writer);
    await removeOwner(owner.userId, world.dept.id);
    await expectNoFlag(writer);
  });

  it("#501 AC-3（C-F1・C-239）: アーカイブの後は archived: true だけで、closeCall の項目がない", async () => {
    await expectStarted(owner, crypto.randomUUID());
    await expectFlag(writer);
    await markArchived(world.channel, admin.userId);
    for (const [label, page] of await pagesFor(writer)) {
      expect(page.archived, label).toBe(true);
      expect(page, label).not.toHaveProperty("closeCall");
    }
  });
});
