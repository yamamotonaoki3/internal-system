// #483 AC-1・AC-2（7-2 AC-5①②）: 他部署のお知らせの一覧（GET /api/channels?section=otherDepartmentAnnouncements）を、
// 実際のアプリ入口と隔離 D1 で確かめる。見えてはいけないものが出ないこと、本人の有効性と所属を一覧の SQL が正の条件で照合すること。
// データは架空のもの（testuser_od_、[UNIT_TEST]、@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AUTH_TRACE_PREFIX,
  SESSION_COOKIE,
  TEST_IP,
  cleanupAuthTestData,
  insertSession,
  newThrottleKey,
} from "../../test/auth-fixtures";
import {
  TEST_TAG,
  cleanupDepartmentTestData,
  insertChannel,
  insertDepartmentWithChannels,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { newPiiKey, newSetupToken } from "../../test/random-secrets";
import { insertUser } from "../../test/role-fixtures";
import { loadConfig } from "../config";
import { app } from "../index";
import { withChannels } from "./channel.repository";

const ORIGIN = loadConfig(env).allowedOrigins[0] ?? "";
const SECTION = "section=otherDepartmentAnnouncements";

type Item = {
  id: string;
  roomId: string;
  name: string;
  visibility: string;
  departmentId: string | null;
  departmentName: string | null;
  joined: boolean;
  departmentIsActive?: boolean;
};
type Body = { items: Item[]; nextCursor: string | null };

let throttleKey: string;
let own: SeededDepartment;
let dev: SeededDepartment;
let closed: SeededDepartment;
let viewer: string;
let token: string;

async function activeSession(userId: string) {
  const session = await insertSession(userId, {
    createdAt: new Date().toISOString(),
  });
  return session.token;
}

async function request(
  path: string,
  sessionToken: string | null = token,
  database: D1Database = env.DB,
) {
  const headers: Record<string, string> = {
    Origin: ORIGIN,
    "CF-Connecting-IP": TEST_IP,
    "X-Request-Id": `${AUTH_TRACE_PREFIX}${crypto.randomUUID()}`,
  };
  if (sessionToken) headers.Cookie = `${SESSION_COOKIE}=${sessionToken}`;
  return app.request(path, { method: "GET", headers }, {
    ...env,
    DB: database,
    LOGIN_THROTTLE_KEY: throttleKey,
    SETUP_TOKEN: newSetupToken(),
    PII_ENCRYPTION_KEY: newPiiKey(),
  } as unknown as Env);
}

async function others(sessionToken = token, query = "&limit=100") {
  const response = await request(
    `/api/channels?${SECTION}${query}`,
    sessionToken,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Body;
}

// 全社連絡など、ほかのテストの準備に依らないデータだけを比べる
const tagged = (body: Body) =>
  body.items.filter((item) => item.name.startsWith(TEST_TAG));
const names = (body: Body) => tagged(body).map((item) => item.name);

/** 一覧の SQL（channels を読む文）を実行する直前に、差し込みの処理を 1 回だけ走らせる D1 */
function beforeChannelQuery(run: () => Promise<unknown>): D1Database {
  let done = false;
  const once = async (query: string) => {
    if (done || !/from\s+"channels"/i.test(query)) return;
    done = true;
    await run();
  };
  const wrap = (
    statement: D1PreparedStatement,
    query: string,
  ): D1PreparedStatement =>
    new Proxy(statement, {
      get(target, key) {
        if (key === "bind")
          return (...values: unknown[]) => wrap(target.bind(...values), query);
        const value: unknown = Reflect.get(target, key, target);
        if (key === "all" || key === "raw" || key === "first")
          return async (...args: unknown[]) => {
            await once(query);
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (query: string) => wrap(target.prepare(query), query);
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

beforeEach(async () => {
  throttleKey = newThrottleKey();
  own = await insertDepartmentWithChannels("od-a-自部署");
  dev = await insertDepartmentWithChannels("od-b-開発部");
  closed = await insertDepartmentWithChannels("od-c-旧部署", {
    isActive: false,
  });
  viewer = await insertUser("testuser_od_viewer", own.id);
  await env.DB.prepare("UPDATE users SET must_change_password = 0 WHERE id = ?")
    .bind(viewer)
    .run();
  token = await activeSession(viewer);
});

afterEach(async () => {
  await cleanupAuthTestData();
  await cleanupDepartmentTestData();
});

describe("#483 AC-1 他部署のお知らせの一覧", () => {
  it("#483 AC-1: 他部署のお知らせを、参加・未参加の両方とも返し、joined と departmentIsActive（無効な部署は false）が付く", async () => {
    await insertMember(dev.announcementChannelId, viewer);
    const body = await others();
    expect(tagged(body)).toEqual([
      {
        id: dev.announcementChannelId,
        roomId: dev.announcementChannelId,
        name: `${dev.name}のお知らせ`,
        visibility: "public",
        departmentId: dev.id,
        departmentName: dev.name,
        joined: true,
        departmentIsActive: true,
      },
      {
        id: closed.announcementChannelId,
        roomId: closed.announcementChannelId,
        name: `${closed.name}のお知らせ`,
        visibility: "public",
        departmentId: closed.id,
        departmentName: closed.name,
        joined: false,
        departmentIsActive: false,
      },
    ]);
  });

  it("#483 AC-1: 次のページは同じ条件で続き、順番どおりで重複が無い", async () => {
    const first = await others(token, "&limit=1");
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await others(
      token,
      `&limit=100&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(
      names({ items: [...first.items, ...second.items], nextCursor: null }),
    ).toEqual([`${dev.name}のお知らせ`, `${closed.name}のお知らせ`]);
    expect(second.items.every((item) => "departmentIsActive" in item)).toBe(
      true,
    );
  });

  it("#483 AC-1（見えてはいけないもの）: 自部署のお知らせ、部署の専用・通常・非公開（参加中を含む）・全社連絡・案件専用・削除したお知らせは返さない", async () => {
    const normal = await insertChannel({
      name: `${TEST_TAG}od-通常`,
      purpose: "normal",
      departmentId: dev.id,
    });
    const secret = await insertChannel({
      name: `${TEST_TAG}od-非公開`,
      purpose: "normal",
      departmentId: dev.id,
      visibility: "private",
    });
    const caseRoom = await insertChannel({
      name: `${TEST_TAG}od-案件`,
      purpose: "case",
      departmentId: null,
      visibility: "private",
    });
    for (const room of [normal, secret, caseRoom, dev.dedicatedChannelId])
      await insertMember(room, viewer);
    const archivedDept = await insertDepartmentWithChannels("od-d-削除");
    await env.DB.prepare("UPDATE channels SET deleted_at = ? WHERE room_id = ?")
      .bind(new Date().toISOString(), archivedDept.announcementChannelId)
      .run();

    const body = await others();
    expect(names(body)).toEqual([
      `${dev.name}のお知らせ`,
      `${closed.name}のお知らせ`,
    ]);
    const ids = body.items.map((item) => item.id);
    for (const hidden of [
      own.announcementChannelId,
      own.dedicatedChannelId,
      dev.dedicatedChannelId,
      normal,
      secret,
      caseRoom,
      archivedDept.announcementChannelId,
    ])
      expect(ids).not.toContain(hidden);
    expect(body.items.every((item) => item.name.endsWith("のお知らせ"))).toBe(
      true,
    );
  });

  it("#483 AC-1: 他部署のオーナーで全体管理者でも、除くのは所属部署のお知らせだけ", async () => {
    await makeOwner(viewer, dev.id);
    await makeGlobalAdmin(viewer);
    expect(names(await others())).toEqual([
      `${dev.name}のお知らせ`,
      `${closed.name}のお知らせ`,
    ]);
  });

  it.each([
    ["所属が無い", "UPDATE users SET department_id = NULL WHERE id = ?"],
    ["無効化された", "UPDATE users SET is_active = 0 WHERE id = ?"],
  ])(
    "#483 AC-1: 本人が%sときは、一覧を読む SQL が 1 件も返さない",
    async (_label, update) => {
      await env.DB.prepare(update).bind(viewer).run();
      const page = await withChannels(env, (repository) =>
        repository.list(viewer, {
          limit: 100,
          section: "otherDepartmentAnnouncements",
        }),
      );
      expect(page).toEqual({ items: [], nextCursor: null });
    },
  );

  it("#483 AC-1: 本人を有効と確かめた後に無効化が確定しても、対象の ID・名前を返さない", async () => {
    let interrupted = false;
    const database = beforeChannelQuery(async () => {
      interrupted = true;
      await env.DB.prepare("UPDATE users SET is_active = 0 WHERE id = ?")
        .bind(viewer)
        .run();
    });
    const response = await request(`/api/channels?${SECTION}`, token, database);
    expect(interrupted).toBe(true);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [], nextCursor: null });
  });

  it("#483 AC-1（認可）: 未認証と、失効したセッションは 401 で、一覧を返さない", async () => {
    const anonymous = await request(`/api/channels?${SECTION}`, null);
    expect(anonymous.status).toBe(401);
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(viewer)
      .run();
    const revoked = await request(`/api/channels?${SECTION}`);
    expect(revoked.status).toBe(401);
    expect(await revoked.json()).not.toHaveProperty("items");
  });

  it.each([
    ["未知の値", "section=announcements"],
    ["空の値", "section="],
    ["departmentId との併用", `${SECTION}&departmentId=DEPT`],
    ["joined=true との併用", `${SECTION}&joined=true`],
    ["joined=false との併用", `${SECTION}&joined=false`],
  ])("#483 AC-1: %sは 422", async (_label, query) => {
    const response = await request(
      `/api/channels?${query.replace("DEPT", dev.id)}`,
    );
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });
});

describe("#483 AC-2 既存の一覧は変わらない", () => {
  it("#483 AC-2（契約）: section を指定した行は departmentIsActive が増えるだけで、指定しない応答には無い", async () => {
    const section = tagged(await others());
    const response = await request("/api/channels?limit=100");
    expect(response.status).toBe(200);
    const plain = tagged((await response.json()) as Body);
    expect(plain.some((item) => "departmentIsActive" in item)).toBe(false);
    for (const { departmentIsActive, ...rest } of section) {
      expect(typeof departmentIsActive).toBe("boolean");
      expect(plain.find((item) => item.id === rest.id)).toEqual(rest);
    }
    expect(plain.map((item) => item.id)).toContain(own.announcementChannelId);
  });
});

describe("#483 一覧の実行計画と SQL の回数", () => {
  async function recorded() {
    const statements: { sql: string; params: unknown[] }[] = [];
    const database = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare")
          return (query: string) => {
            const entry = { sql: query, params: [] as unknown[] };
            statements.push(entry);
            const statement = target.prepare(query);
            return new Proxy(statement, {
              get(stmt, key) {
                if (key === "bind")
                  return (...values: unknown[]) => {
                    entry.params = values;
                    return stmt.bind(...values);
                  };
                const value: unknown = Reflect.get(stmt, key, stmt);
                return typeof value === "function" ? value.bind(stmt) : value;
              },
            });
          };
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await withChannels({ ...env, DB: database }, (repository) =>
      repository.list(viewer, {
        limit: 20,
        section: "otherDepartmentAnnouncements",
      }),
    );
    return statements;
  }

  it("#483: 本人の照合は主キーを使い、部署が増えても SQL は 1 回", async () => {
    const before = await recorded();
    await insertDepartmentWithChannels("od-e-追加1");
    await insertDepartmentWithChannels("od-f-追加2");
    const after = await recorded();
    expect(before).toHaveLength(1);
    expect(after).toHaveLength(1);
    const query = after[0];
    if (!query) throw new Error("一覧の SELECT がありません");
    // 参加の結合にも別名 u があるため、他部署の条件を含む文を調べていることを確かめる
    expect(query.sql).toContain("u.department_id <> ");
    const plan = (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
        .bind(...query.params)
        .all<{ detail: string }>()
    ).results
      .map((row: { detail: string }) => row.detail)
      .join("\n");
    expect(plan).toMatch(
      /SEARCH u USING .*(sqlite_autoindex_users_1|PRIMARY KEY).*\(id=\?\)/i,
    );
    // 参加の結合の u が上の形に当てはまるため、他部署の条件の側が全件走査になっていないことも確かめる
    expect(plan).not.toMatch(/SCAN u\b/i);
  });
});
