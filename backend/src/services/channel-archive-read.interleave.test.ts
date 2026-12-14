import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import { fakeAuthorizer } from "../../test/dm-fixtures";
import {
  createThreadWorld,
  seedParent,
  ZERO,
} from "../../test/thread-fixtures";
import { withChannels } from "../db/channel.repository";
import { withMessages } from "../db/message.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { createChannelService } from "./channel.service";
import { createMessageService } from "./message.service";

let world: Awaited<ReturnType<typeof createThreadWorld>>;
const purging = new Set<string>();
const actor = (userId: string) => ({ userId, traceId: "testuser_499_read" });

async function startPurge(roomId: string) {
  await markPurging(roomId, world.alice.userId);
  purging.add(roomId);
}

beforeEach(async () => {
  world = await createThreadWorld("499_read_review");
  await markArchived(world.channel, world.alice.userId);
});

afterEach(async () => {
  await cleanupPurgeScenario(purging);
  purging.clear();
});

it("#499 レビュー1: 認証後に無効になった社員には公開アーカイブの詳細を返さない", async () => {
  const viewer = actor(world.carol.userId);
  await withChannels(env, (repository) =>
    withRoleAssignments(env, async (roles) => {
      const service = createChannelService(repository, roles);
      await expect(service.get(viewer, world.channel)).resolves.toMatchObject({
        archived: true,
        joined: false,
      });
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(viewer.userId)
        .run();
      await expect(service.get(viewer, world.channel)).rejects.toMatchObject({
        code: "NOT_FOUND",
        status: 404,
      });
    }),
  );
});

it("#499 レビュー2: 詳細の取得後に削除が確定したら名簿を返さず削除を伝える", async () => {
  await withChannels(env, (repository) =>
    withRoleAssignments(env, async (roles) => {
      const service = createChannelService(
        {
          ...repository,
          async findForViewer(...args) {
            const detail = await repository.findForViewer(...args);
            await startPurge(world.channel);
            return detail;
          },
        },
        roles,
      );
      await expect(
        service.get(actor(world.bob.userId), world.channel),
      ).rejects.toMatchObject({ code: "CHANNEL_DELETED", status: 404 });
    }),
  );
});

it("#499 レビュー2: 削除を伝えてよい社員も参加操作では通常の404を受ける", async () => {
  await startPurge(world.channel);
  await withChannels(env, async (repository) => {
    await expect(
      createChannelService(repository).join(
        actor(world.bob.userId),
        world.channel,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});

it.each([
  ["非公開の資格を失ったときの最新", { limit: 10 }, false],
  ["非公開の資格を失ったときの差分", { after: ZERO, limit: 10 }, false],
  ["削除が確定したときの最新", { limit: 10 }, true],
  ["削除が確定したときの差分", { after: ZERO, limit: 10 }, true],
] as const)(
  "#499 レビュー3: %sを空のページと区別する",
  async (_name, query, deleted) => {
    const roomId = deleted
      ? world.channel
      : await insertManagedChannel("499 非公開 資格確認", {
          departmentId: world.dept.id,
          visibility: "private",
          members: [world.bob.userId],
        });
    if (!deleted) await markArchived(roomId, world.alice.userId);
    await seedParent(roomId, world.bob.userId, 1);
    await withMessages(env, async (repository) => {
      const service = createMessageService(
        {
          ...repository,
          async findRoomForViewer(...args) {
            const room = await repository.findRoomForViewer(...args);
            if (deleted) await startPurge(roomId);
            else
              await env.DB.prepare(
                "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
              )
                .bind(roomId, world.bob.userId)
                .run();
            return room;
          },
        },
        { authorizer: fakeAuthorizer() },
      );
      await expect(
        service.list(actor(world.bob.userId), roomId, query),
      ).rejects.toMatchObject({
        code: deleted ? "CHANNEL_DELETED" : "NOT_FOUND",
        status: 404,
      });
    });
  },
);

it("#499 レビュー4: 親を読んだ後に資格を失ったら返信ページと親を返さない", async () => {
  const viewer = world.bob.userId;
  const roomId = await insertManagedChannel("499 返信取得時の資格", {
    departmentId: world.dept.id,
    visibility: "private",
    members: [viewer],
  });
  await markArchived(roomId, world.alice.userId);
  const parentId = await seedParent(roomId, viewer, 1);
  await withMessages(env, async (repository) => {
    const service = createMessageService(
      {
        ...repository,
        async findItem(...args) {
          const parent = await repository.findItem(...args);
          await env.DB.prepare(
            "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
          )
            .bind(roomId, viewer)
            .run();
          return parent;
        },
      },
      { authorizer: fakeAuthorizer() },
    );
    await expect(
      service.listReplies(actor(viewer), parentId, { after: ZERO, limit: 10 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});

it("#499 レビュー3: 読めるアーカイブの空の最新・差分ページは成功する", async () => {
  await withMessages(env, async (repository) => {
    const service = createMessageService(repository, {
      authorizer: fakeAuthorizer(),
    });
    const viewer = actor(world.carol.userId);
    await expect(
      service.list(viewer, world.channel, { limit: 10 }),
    ).resolves.toEqual({ items: [], nextCursor: null, archived: true });
    await expect(
      service.list(viewer, world.channel, { after: ZERO, limit: 10 }),
    ).resolves.toEqual({ items: [], hasMore: false, archived: true });
  });
});

it.each([
  ["最新", { limit: 10 }],
  ["差分", { after: ZERO, limit: 10 }],
] as const)(
  "#499 レビュー4: 返信の%sでは親を読んだ後に確定したアーカイブを伝える",
  async (_name, query) => {
    const roomId = await insertManagedChannel("499 返信取得の途中", {
      departmentId: world.dept.id,
      members: [world.bob.userId],
    });
    const parentId = await seedParent(roomId, world.bob.userId, 1);
    await withMessages(env, async (repository) => {
      const service = createMessageService(
        {
          ...repository,
          async findItem(...args) {
            const parent = await repository.findItem(...args);
            await markArchived(roomId, world.alice.userId);
            return parent;
          },
        },
        { authorizer: fakeAuthorizer() },
      );
      await expect(
        service.listReplies(actor(world.bob.userId), parentId, query),
      ).resolves.toMatchObject({
        archived: true,
        joined: true,
        roomWritable: false,
        replyBlockedReason: "read_only",
      });
    });
  },
);

it("#500: 読めると判定した直後に社員が無効になったら、一覧を返さず削除中なら削除を伝える", async () => {
  const viewer = actor(world.bob.userId);
  await seedParent(world.channel, world.bob.userId, 1);
  await withMessages(env, async (repository) => {
    const service = createMessageService(
      {
        ...repository,
        async listLatest(...args) {
          await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
            .bind(viewer.userId)
            .run();
          return repository.listLatest(...args);
        },
      },
      { authorizer: fakeAuthorizer() },
    );
    await expect(
      service.list(viewer, world.channel, { limit: 50 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND", status: 404 });
  });
});
