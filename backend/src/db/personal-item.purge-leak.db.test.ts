import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  AT,
  cleanupPersonalSpace,
  makeItem,
  seedPeople,
  seedTargets,
} from "../../test/personal-space-fixtures";
import { markAttachmentDeleted } from "../../test/attachment-delete-fixtures";
import { deletePurgedRow } from "./attachment-delete.sql";
import { withDatabase } from "./database";
import { createPersonalSpaceRepository } from "./personal-space.repository";

let people: Awaited<ReturnType<typeof seedPeople>>;
beforeEach(async () => {
  people = await seedPeople();
});
afterEach(cleanupPersonalSpace);

it.each(["lose-first", "purge-first"])(
  "#420 2-8 AC-6: 資格の喪失と添付の後始末が %s の順でも削除を明かさない",
  async (order) => {
    const { a } = people;
    const t = await seedTargets(people);
    await makeItem(a.token, "file", t.file);
    const removeMember = () =>
      env.DB.prepare(
        "DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?",
      )
        .bind(t.privateRoom, a.userId)
        .run();
    const list = () =>
      withDatabase(env, (db) =>
        createPersonalSpaceRepository(db).listItems(a.userId, {
          folder: "none",
          limit: 20,
          includeCase: true,
          includeDirect: true,
        }),
      );
    if (order === "lose-first") await removeMember();
    await markAttachmentDeleted(t.file, a.userId, AT);
    const state = order === "lose-first" ? "inaccessible" : "deleted";
    expect(await list()).toMatchObject({
      items: [{ sourceStatus: state, display: null, destination: null }],
    });
    expect(await withDatabase(env, (db) => deletePurgedRow(db, t.file))).toBe(
      1,
    );
    expect(await list()).toMatchObject({
      items: [{ sourceStatus: state, display: null, destination: null }],
    });
    if (order === "purge-first") await removeMember();
    expect(await list()).toMatchObject({
      items: [
        { sourceStatus: "inaccessible", display: null, destination: null },
      ],
    });
  },
);
