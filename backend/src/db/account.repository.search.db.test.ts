import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  cleanupRoleTestData,
  insertDepartment,
  insertUser,
} from "../../test/role-fixtures";
import { decodeCursor } from "../lib/cursor";
import { withAccounts, type AccountListOptions } from "./account.repository";

const PREFIX = "testuser_463_";
let department: string;
let anotherDepartment: string;

beforeEach(async () => {
  department = await insertDepartment("463検索部署");
  anotherDepartment = await insertDepartment("463別部署");
});
afterEach(cleanupRoleTestData);

async function add(
  suffix: string,
  name: string,
  departmentId: string | null = department,
  active = true,
) {
  const id = await insertUser(
    `${PREFIX}${suffix}`,
    departmentId ?? department,
    {
      isActive: active,
    },
  );
  const email = `zzmailonly463_${suffix.toLowerCase()}@example.com`;
  await env.DB.prepare(
    "UPDATE users SET display_name = ?, legal_name = ?, email = ?, email_normalized = ?, department_id = ? WHERE id = ?",
  )
    .bind(
      name,
      "v1:AAAAAAAAAAAAAAAA:legalonly463AAAAAAAAAAAA",
      email,
      email,
      departmentId,
      id,
    )
    .run();
  return id;
}

function list(filters: Omit<AccountListOptions, "limit"> = {}) {
  return withAccounts(env, (repository) =>
    repository.listAdmin({ limit: 100, ...filters }),
  );
}

it("#463 AC-1: IDと表示名の途中に一致し、メールや本名では一致しない", async () => {
  const id = await add("midcase", "一部に検索表示を含む");
  await add("other", "別の表示名");
  for (const q of ["463_MIDC", "検索表示"]) {
    const { items } = await list({ q });
    expect(items.map((item) => item.id)).toEqual([id]);
    expect(Object.keys(items[0] ?? {}).sort()).toEqual([
      "active",
      "createdAt",
      "department",
      "displayName",
      "email",
      "extension",
      "id",
      "jobTitle",
      "loginId",
      "mustChangePassword",
    ]);
  }
  for (const q of ["mailonly463", "legalonly463"]) {
    expect(await list({ q })).toEqual({ items: [], nextCursor: null });
  }
});

it.each([
  ["a_b", "一a_b二", "一axb二"],
  ["a%b", "一a%b二", "一aXYZb二"],
  ["a\\b", "一a\\b二", "一ab二"],
  ["長".repeat(100), `一${"長".repeat(100)}二`, "短い表示名"],
])("#463 AC-1: %s は文字どおりに照合する", async (q, name, neighbor) => {
  const id = await add("match", name);
  await add("neighbor", neighbor);
  expect((await list({ q })).items.map((item) => item.id)).toEqual([id]);
});

it.each(["'", ";", "--", "OR 1=1"])(
  "#463 AC-1: SQLに使われる文字 %s を検索語として処理する",
  async (q) => {
    await add("literal", "表示名");
    expect(await list({ q })).toEqual({ items: [], nextCursor: null });
  },
);

it("#463 AC-2: 部署・所属なし・状態に合う利用者を返す", async () => {
  const a = await add("filter_a", "照合対象");
  const b = await add("filter_b", "照合対象", anotherDepartment);
  const c = await add("filter_c", "照合対象", null);
  const d = await add("filter_d", "照合対象", null, false);
  const cases = [
    [{ departmentId: department }, [a]],
    [{ departmentId: null }, [c, d]],
    [{ state: "active" }, [a, b, c]],
    [{ state: "inactive" }, [d]],
    [{ state: "all" }, [a, b, c, d]],
    [{}, [a, b, c, d]],
  ] as const;
  for (const [filter, ids] of cases) {
    const { items } = await list(filter);
    expect(
      items
        .filter((item) => item.loginId.startsWith(PREFIX))
        .map((item) => item.id),
    ).toEqual(ids);
  }
});

it("#463 AC-2: 複数の条件を同時に満たす行だけをIDの順で1件ずつ取得する", async () => {
  const last = await add("page_z", "照合対象", null);
  await add("page_b", "照合対象", anotherDepartment);
  await add("page_c", "照合対象", null, false);
  await add("page_d", "別の表示名", null);
  const first = await add("PAGE_A", "照合対象", null);
  const filter = {
    q: "照合対象",
    departmentId: null,
    state: "active",
    limit: 1,
  } as const;
  await withAccounts(env, async (repository) => {
    const a = await repository.listAdmin(filter);
    expect(a.items.map((item) => item.id)).toEqual([first]);
    if (a.nextCursor === null) throw new Error("次のカーソルがありません");
    const cursor = decodeCursor(a.nextCursor);
    expect(cursor).toEqual({ v: "testuser_463_page_a", id: first });
    const z = await repository.listAdmin({ ...filter, cursor });
    expect(z.items.map((item) => item.id)).toEqual([last]);
    expect(z.nextCursor).toBeNull();
  });
});
