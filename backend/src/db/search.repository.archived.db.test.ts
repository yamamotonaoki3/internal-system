import { afterEach, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import { insertAttachmentRow } from "../../test/attachment-fixtures";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import {
  cleanupPurgeScenario,
  markPurging,
} from "../../test/channel-purge-fixtures";
import { makeGlobalAdmin } from "../../test/department-fixtures";
import {
  attachmentIndexCountsOf,
  buildSearchIndex,
  cleanupSearchIndex,
  indexCountsOf,
} from "../../test/search-fixtures";
import { createThreadWorld, seedParent } from "../../test/thread-fixtures";
import { withSearch } from "./search.repository";

const purging = new Set<string>();
afterEach(async () => {
  try {
    await cleanupSearchIndex();
  } finally {
    await cleanupPurgeScenario(purging);
    purging.clear();
  }
});

function search(userId: string, term: string, roomId?: string) {
  return withSearch(env, (repository) =>
    repository.searchMessages(userId, {
      term,
      limit: 1,
      includeDirect: true,
      includeCase: true,
      ...(roomId === undefined ? {} : { roomId }),
    }),
  );
}

it("#499 2-6 AC-6（AC-2）: 読めるアーカイブの本文と添付名だけが検索に出る", async () => {
  const { dept, alice, bob, carol, dave, channel } =
    await createThreadWorld("499_search");
  await makeGlobalAdmin(dave.userId);
  const privateRoom = await insertManagedChannel("499 検索の非公開", {
    departmentId: dept.id,
    visibility: "private",
    members: [bob.userId],
  });
  const deletingRoom = await insertManagedChannel("499 検索の削除中", {
    departmentId: dept.id,
  });
  const scenarios = [
    { room: channel, word: "公開桔梗", reader: carol, refused: [] },
    {
      room: privateRoom,
      word: "非公開朝顔",
      reader: bob,
      refused: [carol, dave],
    },
    {
      room: deletingRoom,
      word: "削除中撫子",
      reader: null,
      refused: [bob, carol, dave],
    },
  ];
  const posts = [];
  for (const [index, scenario] of scenarios.entries()) {
    const { room, word } = scenario;
    const message = await seedParent(
      room,
      bob.userId,
      index + 1,
      `[E2E_TEST] ${word}本文`,
    );
    const attachment = await insertAttachmentRow({
      roomId: room,
      uploaderId: bob.userId,
      messageId: message,
      originalName: `${word}資料.txt`,
    });
    await markArchived(room, alice.userId);
    posts.push({ ...scenario, message, attachment });
  }
  await buildSearchIndex();
  purging.add(deletingRoom);
  await markPurging(deletingRoom, alice.userId);
  for (const { room, word, reader, refused, message, attachment } of posts) {
    expect(await indexCountsOf(message)).toMatchObject({ documents: 1 });
    expect(await attachmentIndexCountsOf(attachment)).toEqual({
      documents: 1,
      fts: 1,
    });
    for (const filter of [undefined, room]) {
      if (reader !== null) {
        expect(
          await search(reader.userId, `${word}本文`, filter),
        ).toMatchObject({
          items: [{ messageId: message, matchedIn: ["body"] }],
          nextCursor: null,
        });
        expect(
          await search(reader.userId, `${word}資料`, filter),
        ).toMatchObject({
          items: [
            {
              messageId: message,
              matchedIn: ["attachment"],
              matchedAttachments: [{ id: attachment }],
            },
          ],
          nextCursor: null,
        });
      }
      for (const viewer of refused) {
        const absent = await search(viewer.userId, "存在しない梔子", filter);
        expect(absent).toEqual({ items: [], nextCursor: null });
        expect(await search(viewer.userId, `${word}本文`, filter)).toEqual(
          absent,
        );
        expect(await search(viewer.userId, `${word}資料`, filter)).toEqual(
          absent,
        );
      }
    }
  }
});
