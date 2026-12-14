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

it("#499 2-6 AC-6（AC-1）: 見えない行は limit の境目と次のページの有無に影響しない", async () => {
  const dept = await insertDepartment("499b 境目");
  const viewer = await insertUser("testuser_499b_edge_viewer", dept);
  const actor = await insertUser("testuser_499b_edge_actor", dept);
  const insertAt = async (
    label: string,
    deletedAt: string,
    visibility: "public" | "private" = "public",
  ) => {
    const id = await insertManagedChannel(label, {
      departmentId: dept,
      visibility,
    });
    await markArchived(id, actor);
    await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
      .bind(deletedAt, id)
      .run();
    return id;
  };
  // 新しい順に、見えない行 → 見える行 → 見えない行 → 見える行 → 見えない行
  await insertAt("499b 境目 非公開 前", "2026-11-19T00:00:00.000Z", "private");
  const newer = await insertAt("499b 境目 公開 新", "2026-11-18T00:00:00.000Z");
  const purged = await insertAt(
    "499b 境目 削除中 中",
    "2026-11-17T00:00:00.000Z",
  );
  purging.add(purged);
  await markPurging(purged, actor);
  const older = await insertAt("499b 境目 公開 旧", "2026-11-16T00:00:00.000Z");
  await insertAt("499b 境目 非公開 後", "2026-11-15T00:00:00.000Z", "private");

  const page = (limit: number, cursor?: CursorPayload) =>
    withChannelAdmin(env, (r) =>
      r.listArchived(viewer, {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    );

  // 見える行がちょうど limit 件なら、次のページはない
  const exact = await page(2);
  expect(exact.items.map(({ roomId }) => roomId)).toEqual([newer, older]);
  expect(exact.nextCursor).toBeNull();

  // 次のカーソルは返した行からだけ作る。続きは見える行だけ
  const first = await page(1);
  expect(first.items.map(({ roomId }) => roomId)).toEqual([newer]);
  if (first.nextCursor === null) throw new Error("次のページがありません");
  expect(decodeCursor(first.nextCursor)).toEqual({
    v: "2026-11-18T00:00:00.000Z",
    id: newer,
  });
  const second = await page(1, decodeCursor(first.nextCursor));
  expect(second.items.map(({ roomId }) => roomId)).toEqual([older]);
  expect(second.nextCursor).toBeNull();
});
