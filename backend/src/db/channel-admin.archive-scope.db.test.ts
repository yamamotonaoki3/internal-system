import { env } from "cloudflare:workers";
import { afterEach, expect, it } from "vitest";
import {
  ARCHIVED_AT,
  TEST_TAG,
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin, makeOwner } from "../../test/department-fixtures";
import { deactivateUser } from "../../test/dm-fixtures";
import { insertDepartment, insertUser } from "../../test/role-fixtures";
import { decodeCursor, type CursorPayload } from "../lib/cursor";
import { withChannelAdmin } from "./channel-admin.repository";

const purging = new Set<string>();
const REASON = `${TEST_TAG}499b 統合の理由`;

afterEach(async () => {
  await cleanupPurgeScenario(purging);
  purging.clear();
});

function list(actor: string, cursor?: CursorPayload) {
  return withChannelAdmin(env, (r) =>
    r.listArchived(actor, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    }),
  );
}

it("#499 2-6 AC-6（AC-1）: 異なる部署・公開範囲・状態を同時に置いて S-38 の各行の資格を確かめる", async () => {
  const deptA = await insertDepartment("499b A");
  const deptB = await insertDepartment("499b B");
  const admin = await insertUser("testuser_499b_admin", deptA);
  const owner = await insertUser("testuser_499b_owner", deptA);
  const member = await insertUser("testuser_499b_member", deptA);
  const outsider = await insertUser("testuser_499b_outsider", deptB);
  await makeGlobalAdmin(admin);
  await makeOwner(owner, deptA);

  const publicA = await insertManagedChannel("499b 公開 A", {
    departmentId: deptA,
  });
  const company = await insertManagedChannel("499b 会社直属", {
    departmentId: null,
  });
  await insertManagedChannel("499b 比較用公開", { departmentId: deptB });
  await insertManagedChannel("499b 比較用非公開", {
    departmentId: deptB,
    visibility: "private",
    members: [outsider],
  });
  const publicB = await insertManagedChannel("499b 公開 B", {
    departmentId: deptB,
    members: [outsider],
  });
  await markArchived(publicA, admin, REASON);
  await markArchived(publicB, admin);
  await markArchived(company, admin, REASON);

  const rows = {
    member: [publicA, publicB, company],
    outsider: [publicA, publicB, company],
    owner: [publicA, publicB, company],
    admin: [publicA, publicB, company],
  };
  for (const visibility of ["public", "private"] as const) {
    for (const purpose of ["normal", "case"] as const) {
      for (const state of ["active", "archived", "purging"] as const) {
        const room = await insertManagedChannel(
          `499b ${visibility} ${purpose} ${state}`,
          {
            departmentId: deptA,
            visibility,
            purpose,
            members: [member],
          },
        );
        if (state !== "active") await markArchived(room, admin, REASON);
        if (state === "purging") {
          purging.add(room);
          await markPurging(room, admin);
        }
        if (state === "archived" && purpose === "normal") {
          rows.member.push(room);
          rows.owner.push(room);
          rows.admin.push(room);
          if (visibility === "public") rows.outsider.push(room);
        }
      }
    }
  }
  const otherPrivate = await insertManagedChannel("499b 他部署の参加中非公開", {
    departmentId: deptB,
    visibility: "private",
    members: [owner],
  });
  await markArchived(otherPrivate, admin, REASON);
  rows.owner.push(otherPrivate);
  rows.admin.push(otherPrivate);

  for (const [actor, expected] of [
    [member, rows.member],
    [outsider, rows.outsider],
    [owner, rows.owner],
    [admin, rows.admin],
  ] as const) {
    const page = await list(actor);
    expect(page.items.map(({ roomId }) => roomId).sort()).toEqual(
      expected.sort(),
    );
    expect(page.nextCursor).toBeNull();
  }
  const rowFor = async (actor: string, roomId: string) =>
    (await list(actor)).items.find((item) => item.roomId === roomId);
  expect(await rowFor(outsider, publicA)).toMatchObject({
    manageable: false,
    readable: true,
    reasonVisible: false,
    archiveReason: null,
  });
  expect(await rowFor(outsider, publicB)).toMatchObject({
    manageable: false,
    readable: true,
    reasonVisible: true,
    archiveReason: null,
  });
  expect(await rowFor(owner, otherPrivate)).toMatchObject({
    manageable: false,
    readable: true,
    reasonVisible: true,
    archiveReason: REASON,
  });
  expect(await rowFor(admin, otherPrivate)).toMatchObject({
    manageable: true,
    readable: false,
    reasonVisible: true,
    archiveReason: REASON,
  });

  const boundary = await list(outsider, { id: otherPrivate, v: ARCHIVED_AT });
  expect(boundary.items.map(({ roomId }) => roomId).sort()).toEqual(
    rows.outsider.filter((id) => id < otherPrivate).sort(),
  );
  expect(boundary.nextCursor).toBeNull();
  await env.DB.prepare(
    "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
  )
    .bind(otherPrivate, owner)
    .run();
  expect(await rowFor(owner, otherPrivate)).toBeUndefined();
  await deactivateUser(admin);
  expect(await list(admin)).toMatchObject({ items: [], nextCursor: null });
});

it("#499 2-6 AC-6（AC-1）: 102 部署の公開アーカイブをページ送りで欠落なく取得できる", async () => {
  const dept = await insertDepartment("499b ページ送り");
  const user = await insertUser("testuser_499b_paging", dept);
  const ids = [];
  for (let i = 0; i < 102; i += 1) {
    const departmentId = await insertDepartment(`499b ページ ${i}`);
    const id = await insertManagedChannel(`499b ページ ${i}`, { departmentId });
    await markArchived(id, user);
    ids.push(id);
  }
  const first = await list(user);
  expect(first.items).toHaveLength(100);
  if (first.nextCursor === null) throw new Error("次のページがありません");
  const second = await list(user, decodeCursor(first.nextCursor));
  expect(second.nextCursor).toBeNull();
  expect([...first.items, ...second.items].map(({ roomId }) => roomId)).toEqual(
    ids.sort().reverse(),
  );
});
