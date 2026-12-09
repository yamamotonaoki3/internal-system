import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ROLE_IDS } from "../lib/permissions";
import type { Database } from "./database";

const activeGlobalAdmins = sql`SELECT DISTINCT r.user_id FROM user_role_assignments r
  JOIN users u ON u.id = r.user_id
  WHERE r.role_id = ${ROLE_IDS.globalAdmin} AND r.scope_type = 'company' AND u.is_active = 1`;

export async function findGlobalAdminIds(db: Database): Promise<string[]> {
  const rows = await db.all(sql`${activeGlobalAdmins} ORDER BY r.user_id`);
  return z
    .array(z.object({ user_id: z.string() }))
    .parse(rows)
    .map(({ user_id }) => user_id);
}

/** 読み取りの後に宛先が変わっていたら、その顔ぶれでの書き込みを止める。 */
export function globalAdminRecipientsUnchanged(
  actorId: string,
  recipientIds: readonly string[],
): SQL {
  const ids = [...new Set(recipientIds)];
  const total = sql`(SELECT COUNT(*) FROM (${activeGlobalAdmins}) a WHERE a.user_id <> ${actorId}) = ${ids.length}`;
  if (ids.length === 0) return total;
  return sql`${total} AND (SELECT COUNT(*) FROM (${activeGlobalAdmins}) a
    WHERE a.user_id IN (${sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    )})) = ${ids.length}`;
}
