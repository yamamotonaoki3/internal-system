import { env } from "cloudflare:workers";
import { testId } from "./role-fixtures";

export async function insertCodeClient(code = "QWA", active = true) {
  const id = testId("C410");
  const name = `[UNIT_TEST_410]${code}`;
  await env.DB.prepare(
    "INSERT INTO clients (id, code, name, name_normalized, is_active, version) VALUES (?, ?, ?, ?, ?, 1)",
  )
    .bind(id, code, name, name.toLowerCase(), active ? 1 : 0)
    .run();
  return { id, code, name, active, version: 1 };
}

export async function codeClientSnapshot(id: string) {
  return {
    client: await env.DB.prepare("SELECT * FROM clients WHERE id = ?")
      .bind(id)
      .first(),
    audits: (
      await env.DB.prepare(
        "SELECT * FROM audit_logs WHERE target_type = 'client' AND target_id = ? ORDER BY id",
      )
        .bind(id)
        .all()
    ).results,
  };
}

export async function codeChangeAudits(id: string) {
  return (
    await env.DB.prepare(
      "SELECT actor_id, trace_id, action, target_type, target_id, result, detail FROM audit_logs WHERE target_id = ? AND action = 'client.code_change' ORDER BY id",
    )
      .bind(id)
      .all<{
        actor_id: string | null;
        trace_id: string;
        action: string;
        target_type: string;
        target_id: string | null;
        result: string;
        detail: string | null;
      }>()
  ).results;
}

/** この Issue の識別子を起点に、案件・履歴・監査を取引先より先に消す。 */
export async function cleanupCodeChangeData() {
  const tagged =
    "SELECT id FROM clients WHERE substr(name, 1, 15) = '[UNIT_TEST_410]'";
  const caseIds = `SELECT id FROM cases WHERE client_id IN (${tagged}) OR number_client_id IN (${tagged})`;
  const requests = `SELECT id FROM case_creation_requests WHERE client_id IN (${tagged})`;
  const rooms = (
    await env.DB.prepare(
      `SELECT channel_id FROM cases WHERE id IN (${caseIds})`,
    ).all<{ channel_id: string }>()
  ).results.map((r: { channel_id: string }) => r.channel_id);
  const roomJson = JSON.stringify(rooms);
  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM search_fts WHERE rowid IN (SELECT id FROM search_documents WHERE kind = 'case_title' AND ref_id IN (${caseIds}))`,
    ),
    env.DB.prepare(
      `DELETE FROM search_documents WHERE kind = 'case_title' AND ref_id IN (${caseIds})`,
    ),
    env.DB.prepare(
      `DELETE FROM case_todo_events WHERE case_id IN (${caseIds})`,
    ),
    env.DB.prepare(`DELETE FROM case_todos WHERE case_id IN (${caseIds})`),
    env.DB.prepare(
      "DELETE FROM read_positions WHERE room_id IN (SELECT value FROM json_each(?))",
    ).bind(roomJson),
    env.DB.prepare(
      "DELETE FROM notifications WHERE room_id IN (SELECT value FROM json_each(?))",
    ).bind(roomJson),
    env.DB.prepare(
      "DELETE FROM channel_members WHERE channel_id IN (SELECT value FROM json_each(?))",
    ).bind(roomJson),
    env.DB.prepare(
      `DELETE FROM case_departments WHERE case_id IN (${caseIds})`,
    ),
    env.DB.prepare(
      `DELETE FROM audit_logs WHERE target_id IN (${caseIds}) OR target_id IN (${tagged})`,
    ),
    env.DB.prepare(`DELETE FROM cases WHERE id IN (${caseIds})`),
    env.DB.prepare(
      "DELETE FROM channels WHERE room_id IN (SELECT value FROM json_each(?))",
    ).bind(roomJson),
    env.DB.prepare(
      "DELETE FROM rooms WHERE id IN (SELECT value FROM json_each(?))",
    ).bind(roomJson),
    env.DB.prepare(
      `DELETE FROM case_number_sequences WHERE client_id IN (${tagged})`,
    ),
    env.DB.prepare(
      `DELETE FROM notifications WHERE target_id IN (${requests})`,
    ),
    env.DB.prepare(`DELETE FROM audit_logs WHERE target_id IN (${requests})`),
    env.DB.prepare(
      `DELETE FROM case_creation_request_candidates WHERE request_id IN (${requests})`,
    ),
    env.DB.prepare(
      `DELETE FROM case_creation_request_departments WHERE request_id IN (${requests})`,
    ),
    env.DB.prepare(
      `UPDATE case_creation_requests SET resubmitted_from = NULL WHERE id IN (${requests})`,
    ),
    env.DB.prepare(
      `DELETE FROM case_creation_requests WHERE id IN (${requests})`,
    ),
    env.DB.prepare(`DELETE FROM clients WHERE id IN (${tagged})`),
  ]);
}
