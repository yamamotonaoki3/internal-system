import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caseIdOf,
  cleanupCaseTestData,
  seedCase,
} from "../../test/case-fixtures";
import {
  caseRequestAudits,
  caseRequestNotifications,
  caseRequestRow,
  insertCaseRequest,
  insertClient,
  removeOwner,
  requestDepartments,
  setDepartmentActive,
  setUserActive,
} from "../../test/case-request-fixtures";
import {
  departmentAudits,
  departmentRow,
  departmentSnapshot,
  deptTraceId,
  insertDepartmentWithChannels,
  makeGlobalAdmin,
  makeOwner,
  membersOf,
} from "../../test/department-fixtures";
import { insertUser } from "../../test/role-fixtures";
import { decodeCursor } from "../lib/cursor";
import { ROLE_IDS } from "../lib/permissions";
import { isUlid, newUlid } from "../lib/ulid";
import { createCaseRequestRepository } from "./case-request.repository";
import { withDatabase } from "./database";
import { createDepartmentDeactivationRepository } from "./department-deactivation.repository";
import { createNotificationRepository } from "./notification.repository";

const now = "2026-12-12T09:00:00.000Z";
let world: Awaited<ReturnType<typeof setup>>;
let caseNumber: number;

async function setup() {
  const source = await insertDepartmentWithChannels("担当元154c", {
    version: 3,
  });
  const destination = await insertDepartmentWithChannels("付け替え先154c");
  const alternate = await insertDepartmentWithChannels("個別の付け替え先154c");
  const admin = await insertUser("testuser_154c_admin", alternate.id);
  const requester = await insertUser("testuser_154c_requester", alternate.id);
  const owner = await insertUser("testuser_154c_owner", destination.id);
  await makeGlobalAdmin(admin);
  await makeOwner(admin, source.id);
  await makeOwner(owner, destination.id);
  const client = await insertClient("担当部署付け替え154c", { code: "QZC" });
  return { source, destination, alternate, admin, requester, owner, client };
}

function addCase(
  departmentIds: string[],
  options: { closed?: boolean; members?: string[] } = {},
) {
  return seedCase({
    n: ++caseNumber,
    clientId: world.client.id,
    code: world.client.code,
    title: "[UNIT_TEST]案件154c",
    departmentIds,
    createdBy: world.admin,
    status: options.closed ? "closed" : "active",
    members: options.members?.map((userId) => ({ userId, joinedAt: now })),
  });
}

function addRequest(
  overrides: Partial<Parameters<typeof insertCaseRequest>[0]> = {},
) {
  return insertCaseRequest({
    clientId: world.client.id,
    title: "[UNIT_TEST]案件の申請154c",
    departmentIds: [world.source.id],
    requestedBy: world.requester,
    ...overrides,
  });
}

type ReassignRepository = ReturnType<
  typeof createDepartmentDeactivationRepository
>;
type WriteInput = Parameters<ReassignRepository["reassign"]>[0];

function withReassignment<T>(work: (repo: ReassignRepository) => Promise<T>) {
  return withDatabase(env, (db) =>
    work(createDepartmentDeactivationRepository(db)),
  );
}

async function readInput(
  expectedCaseCount: number,
  expectedRequestCount: number,
): Promise<WriteInput> {
  const result = await withReassignment((repo) =>
    repo.reassignmentTargets(world.source.id, world.admin, { limit: 20 }),
  );
  if (result.kind !== "found")
    throw new Error("付け替え対象を確認できませんでした");
  return {
    id: world.source.id,
    actorId: world.admin,
    toDepartmentId: world.destination.id,
    version: 3,
    expectedCaseCount,
    expectedRequestCount,
    targetToken: result.page.targetToken,
    overrides: [],
    now,
    traceId: deptTraceId(),
  };
}

function reassign(input: WriteInput) {
  return withReassignment((repo) => repo.reassign(input));
}

async function caseDepartments(id: string) {
  const { results } = await env.DB.prepare(
    "SELECT department_id FROM case_departments WHERE case_id = ? ORDER BY department_id",
  )
    .bind(id)
    .all<{ department_id: string }>();
  return results.map((row) => row.department_id);
}

async function allCaseDepartments() {
  return (
    await env.DB.prepare(
      "SELECT case_id, department_id FROM case_departments ORDER BY case_id, department_id",
    ).all()
  ).results;
}

async function snapshot() {
  return {
    departments: await departmentSnapshot(),
    cases: await allCaseDepartments(),
    requests: (
      await env.DB.prepare(
        "SELECT request_id, department_id FROM case_creation_request_departments ORDER BY request_id, department_id",
      ).all()
    ).results,
    notifications: await caseRequestNotifications(),
  };
}

beforeEach(async () => {
  world = await setup();
  caseNumber = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupCaseTestData();
});

describe("#154 AC-1 担当部署の付け替え", () => {
  it("進行中・終了・審査中だけを移し、個別指定は種類とIDの組で適用する。重複の担当先は1件にする", async () => {
    const { source, destination, alternate, admin, owner } = world;
    const active = await addCase([source.id, destination.id], {
      members: [admin, owner],
    });
    const closed = await addCase([source.id], {
      closed: true,
      members: [admin],
    });
    const other = await addCase([alternate.id]);
    const pending = await addRequest({ id: active.id });
    const duplicate = await addRequest({
      departmentIds: [source.id, destination.id],
    });
    const history = await Promise.all(
      (["approved", "rejected", "withdrawn", "auto_cancelled"] as const).map(
        (status) => addRequest({ status }),
      ),
    );
    const input = await readInput(2, 2);
    await expect(
      reassign({
        ...input,
        overrides: [
          { kind: "case_request", id: pending, toDepartmentId: alternate.id },
        ],
      }),
    ).resolves.toMatchObject({
      departmentId: source.id,
      version: 4,
      caseCount: 2,
      requestCount: 2,
      caseJoinCount: 1,
      notifiedRequestCount: 0,
    });
    expect(await caseDepartments(active.id)).toEqual([destination.id]);
    expect(await caseDepartments(closed.id)).toEqual([destination.id]);
    expect(await caseDepartments(other.id)).toEqual([alternate.id]);
    expect(await requestDepartments(pending)).toEqual([alternate.id]);
    expect(await requestDepartments(duplicate)).toEqual([destination.id]);
    for (const id of history)
      expect(await requestDepartments(id)).toEqual([source.id]);
    expect(await membersOf(active.roomId)).toEqual([admin, owner].sort());
    expect(await membersOf(closed.roomId)).toEqual([admin, owner].sort());
    expect(await departmentRow(source.id)).toMatchObject({
      version: 4,
      is_active: 1,
    });
    const audits = (await departmentAudits()).filter(
      (row) => row.target_id === source.id,
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "department.reassign",
      target_type: "department",
      result: "success",
    });
    expect(JSON.parse(audits[0]?.detail ?? "null")).toEqual({
      toDepartmentId: destination.id,
      overrideCount: 1,
      caseCount: 2,
      requestCount: 2,
      caseJoinCount: 1,
      notifiedRequestCount: 0,
      previousVersion: 3,
      nextVersion: 4,
    });
  });

  it("無効なオーナーは案件に参加させない", async () => {
    const target = await addCase([world.source.id]);
    await setUserActive(world.owner, false);
    await reassign(await readInput(1, 0));
    expect(await membersOf(target.roomId)).toEqual([]);
  });

  it("同じ件数で案件が入れ替わると、個別指定が残っていても全体を取り消す", async () => {
    const retained = await addCase([world.source.id]);
    const removed = await addCase([world.source.id]);
    const added = await addCase([world.alternate.id]);
    const request = await addRequest();
    const input = await readInput(2, 1);
    const batch = env.DB.batch.bind(env.DB);
    let afterInterleave: Awaited<ReturnType<typeof snapshot>> | undefined;
    const spy = vi
      .spyOn(env.DB, "batch")
      .mockImplementationOnce(async (statements) => {
        await batch([
          env.DB.prepare(
            "DELETE FROM case_departments WHERE case_id = ? AND department_id = ?",
          ).bind(removed.id, world.source.id),
          env.DB.prepare(
            "INSERT INTO case_departments (case_id, department_id) VALUES (?, ?), (?, ?)",
          ).bind(removed.id, world.alternate.id, added.id, world.source.id),
        ]);
        afterInterleave = await snapshot();
        return batch(statements);
      });
    await expect(
      reassign({
        ...input,
        overrides: [
          { kind: "case", id: retained.id, toDepartmentId: world.alternate.id },
        ],
      }),
    ).rejects.toMatchObject({ reason: "state_changed" });
    expect(spy).toHaveBeenCalledOnce();
    expect(await snapshot()).toEqual(afterInterleave);
    expect(await requestDepartments(request)).toEqual([world.source.id]);
    expect(await departmentRow(world.source.id)).toMatchObject({ version: 3 });
  });

  it.each([
    "申請の追加",
    "付け替え先の無効化",
    "元部署の更新",
    "元部署の無効化",
    "操作者の資格喪失",
  ] as const)(
    "書き込み直前に%sがあっても、付け替えの一部を確定しない",
    async (change) => {
      await addCase([world.source.id]);
      await addRequest();
      const input = await readInput(1, 1);
      const batch = env.DB.batch.bind(env.DB);
      let before: Awaited<ReturnType<typeof snapshot>> | undefined;
      vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
        switch (change) {
          case "申請の追加":
            await addRequest();
            break;
          case "付け替え先の無効化":
            await setDepartmentActive(world.destination.id, false);
            break;
          case "元部署の更新":
            await env.DB.prepare(
              "UPDATE departments SET version = 4 WHERE id = ?",
            )
              .bind(world.source.id)
              .run();
            break;
          case "元部署の無効化":
            await setDepartmentActive(world.source.id, false);
            break;
          case "操作者の資格喪失":
            await env.DB.prepare(
              "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
            )
              .bind(world.admin, ROLE_IDS.globalAdmin)
              .run();
            break;
        }
        before = await snapshot();
        return batch(statements);
      });
      await expect(reassign(input)).rejects.toMatchObject({
        reason: "state_changed",
        cause: expect.any(Error),
      });
      expect(await snapshot()).toEqual(before);
    },
  );

  it("事実の読み取りの前に操作者が資格を失うと、拒否して何も変えない", async () => {
    await addCase([world.source.id]);
    const input = await readInput(1, 0);
    let before: Awaited<ReturnType<typeof snapshot>> | undefined;
    await withDatabase(env, async (db) => {
      const read = db.get.bind(db);
      vi.spyOn(db, "get")
        .mockImplementationOnce(read as typeof db.get)
        .mockImplementationOnce(((query: Parameters<typeof db.get>[0]) =>
          env.DB.prepare(
            "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ?",
          )
            .bind(world.admin, ROLE_IDS.globalAdmin)
            .run()
            .then(async () => {
              before = await snapshot();
              return read(query);
            })) as typeof db.get);
      const repo = createDepartmentDeactivationRepository(db);
      await expect(repo.reassign(input)).resolves.toBe("forbidden");
    });
    expect(await snapshot()).toEqual(before);
  });

  it.each([
    "接続に失敗しました",
    "NOT NULL constraint failed: channel_members.user_id",
    "UNIQUE constraint failed: departments.is_active",
    "UNIQUE constraint failed: channel_members.channel_id",
  ])("想定しないDBエラー（%s）は、変えずに呼び出し元へ伝える", async (text) => {
    await addCase([world.source.id]);
    const input = await readInput(1, 0);
    const failure = new Error(text);
    vi.spyOn(env.DB, "batch").mockRejectedValueOnce(failure);
    await expect(reassign(input)).rejects.toBe(failure);
  });

  it("通知 ID の割り当て後に新しい審査者が変わると全体を取り消す", async () => {
    const { destination, owner } = world;
    const successor = await insertUser(
      "testuser_154c_successor",
      destination.id,
    );
    await addCase([world.source.id]);
    await addRequest();
    const input = await readInput(1, 1);
    const batch = env.DB.batch.bind(env.DB);
    let confirmed: Awaited<ReturnType<typeof snapshot>> | undefined;
    vi.spyOn(env.DB, "batch").mockImplementationOnce(async (statements) => {
      await removeOwner(owner, destination.id);
      await makeOwner(successor, destination.id);
      confirmed = await snapshot();
      return batch(statements);
    });
    await expect(reassign(input)).rejects.toMatchObject({
      reason: "state_changed",
    });
    expect(confirmed).toBeDefined();
    expect(await snapshot()).toEqual(confirmed);
  });

  it.each(["approve", "reject"] as const)(
    "決裁の事前読み取り後に担当部署が2件から1件になっても、%s の監査は確定時の1件を記録する",
    async (operation) => {
      const requestId = await addRequest({
        departmentIds: [world.source.id, world.destination.id],
      });
      const input = await readInput(0, 1);
      const batch = env.DB.batch.bind(env.DB);
      const spy = vi
        .spyOn(env.DB, "batch")
        .mockImplementationOnce(async (statements) => {
          await reassign(input);
          return batch(statements);
        });
      await withDatabase(env, async (db) => {
        const repo = createCaseRequestRepository(db);
        const args = {
          requestId,
          deciderId: world.admin,
          version: 1,
          now,
          traceId: deptTraceId(),
        };
        if (operation === "approve") {
          const result = await repo.approve({
            ...args,
            additionalCandidateIds: [],
          });
          expect(await caseDepartments(result.caseId)).toEqual([
            world.destination.id,
          ]);
        } else {
          await repo.reject({ ...args, reason: "[UNIT_TEST]却下理由" });
        }
      });
      expect(spy).toHaveBeenCalledTimes(2);
      expect(await requestDepartments(requestId)).toEqual([
        world.destination.id,
      ]);
      expect(await caseRequestRow(requestId)).toMatchObject({
        status: operation === "approve" ? "approved" : "rejected",
      });
      const audit = (await caseRequestAudits()).find(
        (row) =>
          row.target_id === requestId &&
          row.action === `case_request.${operation}`,
      );
      expect(JSON.parse(audit?.detail ?? "null")).toMatchObject({
        departmentCount: 1,
      });
    },
  );

  it.each([false, true])(
    "付け替え先のオーナーが申請者本人の場合、審査から外れる人がいるときだけ通知する（%s）",
    async (removesReviewer) => {
      const { source, owner, admin } = world;
      if (removesReviewer) {
        const oldOwner = await insertUser("testuser_154c_old_owner", source.id);
        await env.DB.prepare(
          "DELETE FROM user_role_assignments WHERE user_id = ? AND role_id = ? AND department_id = ?",
        )
          .bind(admin, ROLE_IDS.owner, source.id)
          .run();
        await makeOwner(oldOwner, source.id);
      }
      const id = await addRequest({ requestedBy: owner });
      await reassign(await readInput(0, 1));
      expect(
        (await caseRequestNotifications()).filter(
          (notice) => notice.target_id === id,
        ),
      ).toEqual(
        removesReviewer
          ? [
              {
                user_id: owner,
                kind: "case_request.reviewer_changed",
                target_id: id,
                room_id: null,
                message_id: null,
              },
            ]
          : [],
      );
    },
  );

  it.each([
    {
      kind: "元のオーナーが審査から外れ、付け替え先のオーナーは全体管理者",
      expected: ["case_request.reviewer_changed"],
    },
    { kind: "申請者が操作者", expected: ["case_request.review_assigned"] },
    { kind: "付け替え先と別の担当部署を全体管理者が兼任", expected: [] },
  ])(
    "$kind のとき、変わった審査者と申請者にだけ通知する",
    async ({ kind, expected }) => {
      const { source, destination, alternate, admin, owner } = world;
      if (kind !== "申請者が操作者") {
        await removeOwner(owner, destination.id);
        await makeOwner(admin, destination.id);
      }
      if (
        kind === "元のオーナーが審査から外れ、付け替え先のオーナーは全体管理者"
      ) {
        const oldOwner = await insertUser("testuser_154c_old_owner", source.id);
        await removeOwner(admin, source.id);
        await makeOwner(oldOwner, source.id);
      }
      if (kind === "付け替え先と別の担当部署を全体管理者が兼任")
        await makeOwner(admin, alternate.id);
      const request = await addRequest({
        requestedBy: kind === "申請者が操作者" ? admin : world.requester,
        departmentIds: [source.id, alternate.id],
      });
      await reassign(await readInput(0, 1));
      expect(
        (await caseRequestNotifications())
          .filter((notice) => notice.target_id === request)
          .map((notice) => notice.kind),
      ).toEqual(expected);
    },
  );

  it.each([1, 30, 100])(
    "通知の各行は既存通知と一緒にページ送り・既読にでき、%i件の申請でも更新は10文",
    async (count) => {
      const { destination, alternate, requester, owner } = world;
      const ids: string[] = [];
      for (let index = 0; index < count; index += 1) {
        ids.push(await addRequest({ id: caseIdOf(index + 1) }));
      }
      await env.DB.batch(
        [requester, owner].map((recipient) =>
          env.DB.prepare(
            "INSERT INTO notifications (id, user_id, kind, target_id, created_at) VALUES (?, ?, 'case_request.submitted', ?, ?)",
          ).bind(newUlid(), recipient, ids[0], now),
        ),
      );
      const input = await readInput(0, count);
      const spy = vi.spyOn(env.DB, "batch");
      // 最大100件の個別指定でも、通知先の割り当てと書き込みの文数は変わらない。
      if (count > 1) {
        input.toDepartmentId = alternate.id;
        input.overrides = ids.map((id) => ({
          kind: "case_request",
          id,
          toDepartmentId: destination.id,
        }));
      }
      await expect(reassign(input)).resolves.toMatchObject({
        notifiedRequestCount: count,
      });
      expect(spy).toHaveBeenCalledOnce();
      expect(spy.mock.calls[0]?.[0]).toHaveLength(10);
      await withDatabase(env, async (db) => {
        const repo = createNotificationRepository(db);
        for (const [recipient, kind] of [
          [requester, "case_request.reviewer_changed"],
          [owner, "case_request.review_assigned"],
        ] as const) {
          const seen = new Set<string>();
          const targets: (string | null)[] = [];
          let cursor: string | null = null;
          do {
            const page = await repo.listForRecipient(recipient, {
              limit: count === 1 ? 1 : 20,
              ...(cursor === null ? {} : { cursor: decodeCursor(cursor) }),
            });
            for (const item of page.items) {
              expect(isUlid(item.id)).toBe(true);
              expect(seen.has(item.id)).toBe(false);
              seen.add(item.id);
              if (item.kind === kind) targets.push(item.targetId);
              else expect(item.kind).toBe("case_request.submitted");
              expect(await repo.markRead(recipient, item.id, now)).toBe(true);
            }
            cursor = page.nextCursor;
          } while (cursor !== null);
          expect(targets.sort()).toEqual([...ids].sort());
          expect(seen.size).toBe(count + 1);
          expect(await repo.countUnread(recipient)).toBe(0);
        }
      });
    },
  );
});
