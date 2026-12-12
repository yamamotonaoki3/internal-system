import { sql, type SQL } from "drizzle-orm";

/** チャンネルが会社直属か、所属する部署が有効であることを、書き込み時に確かめる。 */
export function departmentWritable(departmentId: SQL): SQL {
  return sql`(${departmentId} IS NULL OR EXISTS (
    SELECT 1 FROM departments d WHERE d.id = ${departmentId} AND d.is_active = 1
  ))`;
}
