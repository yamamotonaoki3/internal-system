// #501 PR-B1 AC-1・AC-2・AC-4：書き込み中の報告と人数の Repository（channel-composer.repository.ts・channel-composer.sql.ts）を、
// マイグレーション済みの一時 D1 で確かめる（計画 第2版 第3.3節 B1-D1〜D12、統括の判断の訂正 B1-D11）。
// 境界（30秒・10分）と人数の真偽は、この DB の層だけで確かめる（Service・ルートで重ねない）。時刻は試験が決めて Repository に渡す。
// 期待値の根拠：
//   本人の決定（1文字以上の人だけ数える・最後の確認から30秒は数える・操作者本人は数えない・別のタブも数える）
//   統括の判断 T1（30秒の両側・別タブ・別人・古い番号の拒否をサーバーに置く）・T3（古い入力だけの終了は状態を変えない）
//   計画の設計（報告の資格・人数の資格・番号が進んだ時だけ書く・書き込みの機会の10分の掃除・主キーの索引）
//   ADR-0052 の案（30秒以内に参加し直すと報告なしで数え直す。既知の挙動として記録する）
// 実装が前提とする約束（実装前。名前は計画 第3.2節(4)。報告に一覧を書いた）：
//   withChannelComposers(env, run)・createChannelComposerRepository(db)
//   repository.report({ channelId, userId, tabId, seq, state, nowMs, staleBeforeMs }): Promise<number>（2文目の変更行数。1 か 0）
//   repository.count({ channelId, actorId, countedAfterMs }): Promise<number | null>（管理の資格がなければ null）
//   数えるのは reported_at_ms > countedAfterMs の行。掃除で消すのは reported_at_ms <= staleBeforeMs の行。
// 相関の条件を確かめるため、対象でない行（別のチャンネルの参加・別の部署のオーナー）を必ず用意する（docs/project-rules.md の #294）。
// データは架空（testuser_501db_、[UNIT_TEST]、@example.com）。
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BASE_MS,
  RETENTION_MS,
  cleanupComposerRows,
  composerRow,
  composerRowsOf,
  countInput,
  insertComposerRow,
  markPurgingOnly,
  newTabId,
  removeOwner,
  reportInput,
  type ComposerState,
} from "../../test/channel-composer-fixtures";
import {
  insertManagedChannel,
  markArchived,
} from "../../test/channel-manage-fixtures";
import { cleanupPurgeScenario } from "../../test/channel-purge-fixtures";
import { companyGeneralRoomId } from "../../test/company-general-fixtures";
import {
  insertDepartmentWithChannels,
  insertMember,
  makeGlobalAdmin,
  makeOwner,
  type SeededDepartment,
} from "../../test/department-fixtures";
import { deactivateUser, insertDm } from "../../test/dm-fixtures";
import {
  deactivateDepartment,
  leaveChannel,
} from "../../test/message-modify-fixtures";
import { insertUser, testId } from "../../test/role-fixtures";
import {
  createChannelComposerRepository,
  withChannelComposers,
} from "./channel-composer.repository";
import { withDatabase } from "./database";

const T = BASE_MS;

let deptA: SeededDepartment;
let deptB: SeededDepartment;
let admin: string;
let ownerA: string;
let ownerB: string;
let x: string;
let y: string;
let z: string;
/** 部署 A の公開の通常のチャンネル（参加：ownerA・admin・x・y） */
let room: string;
/** 部署 A の別の通常のチャンネル（参加：ownerA・x・y・z。相関の条件が崩れたときに当たる行） */
let other: string;
const purgeRooms = new Set<string>();
/** 試験の中で足した部署（後始末で部署・オーナーの割り当て・チャンネルが消えたことを確かめる） */
const extraDepartments: string[] = [];

async function departmentLeftovers(departmentId: string) {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM departments WHERE id = ?1) AS departments,
            (SELECT COUNT(*) FROM user_role_assignments WHERE department_id = ?1) AS assignments,
            (SELECT COUNT(*) FROM channels WHERE department_id = ?1) AS channels`,
  )
    .bind(departmentId)
    .first<{ departments: number; assignments: number; channels: number }>();
  if (row === null) throw new Error("部署の残りを読めませんでした");
  return row;
}

type Report = {
  channelId?: string;
  userId: string;
  tabId: string;
  seq: number;
  state?: ComposerState;
  nowMs: number;
  staleBeforeMs?: number;
};

function report(input: Report): Promise<number> {
  return withChannelComposers(env, (r) =>
    r.report(reportInput({ channelId: room, ...input })),
  );
}

function count(
  actorId: string,
  nowMs: number,
  channelId: string = room,
): Promise<number | null> {
  return withChannelComposers(env, (r) =>
    r.count(countInput(channelId, actorId, nowMs)),
  );
}

beforeEach(async () => {
  deptA = await insertDepartmentWithChannels("501書き込みDB_A");
  deptB = await insertDepartmentWithChannels("501書き込みDB_B");
  admin = await insertUser("testuser_501db_admin", deptA.id);
  ownerA = await insertUser("testuser_501db_ownera", deptA.id);
  ownerB = await insertUser("testuser_501db_ownerb", deptB.id);
  x = await insertUser("testuser_501db_x", deptA.id);
  y = await insertUser("testuser_501db_y", deptA.id);
  z = await insertUser("testuser_501db_z", deptA.id);
  await makeGlobalAdmin(admin);
  await makeOwner(ownerA, deptA.id);
  await makeOwner(ownerB, deptB.id);
  room = await insertManagedChannel("501書き込み", {
    departmentId: deptA.id,
    members: [ownerA, admin, x, y],
  });
  other = await insertManagedChannel("501書き込み別", {
    departmentId: deptA.id,
    members: [ownerA, x, y, z],
  });
});

afterEach(async () => {
  const added = extraDepartments.splice(0);
  try {
    expect(await cleanupComposerRows()).toBe(0);
  } finally {
    await cleanupPurgeScenario(purgeRooms);
    purgeRooms.clear();
  }
  for (const id of added)
    expect(await departmentLeftovers(id)).toEqual({
      departments: 0,
      assignments: 0,
      channels: 0,
    });
});

describe("#501 AC-1・AC-4 30秒の両側と番号（B1-D1〜D5）", () => {
  it("#501 AC-1・AC-4（B1-D1）: 時刻 T に採用した報告は T+29,999 で1人、T+30,000 で0人。その後に番号を進めた報告が採用されれば、すぐ1人に戻る", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    expect(await count(ownerA, T + 29_999)).toBe(1);
    expect(await count(ownerA, T + 30_000)).toBe(0);
    expect(
      await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 30_001 }),
    ).toBe(1);
    expect(await count(ownerA, T + 30_001)).toBe(1);
  });

  it("#501 AC-1・AC-4（B1-D2）: T+20,000 に番号2で再報告すると、期限はそこから30秒（T+49,999 で1人、T+50,000 で0人）", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    expect(
      await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 20_000 }),
    ).toBe(1);
    expect(await composerRow(room, x, tab)).toEqual({
      channel_id: room,
      user_id: x,
      tab_id: tab,
      seq: 2,
      state: "composing",
      reported_at_ms: T + 20_000,
    });
    expect(await count(ownerA, T + 49_999)).toBe(1);
    expect(await count(ownerA, T + 50_000)).toBe(0);
  });

  it("#501 AC-4（B1-D3・T1）: 同じ番号・小さい番号の再送は0行で、期限を延ばさない（T+30,000 で0人）", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 2, nowMs: T })).toBe(1);
    expect(
      await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 10_000 }),
    ).toBe(0);
    expect(
      await report({ userId: x, tabId: tab, seq: 1, nowMs: T + 10_000 }),
    ).toBe(0);
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 2,
      state: "composing",
      reported_at_ms: T,
    });
    expect(await count(ownerA, T + 29_999)).toBe(1);
    expect(await count(ownerA, T + 30_000)).toBe(0);
  });

  it("#501 AC-1（B1-D4）: 終了（番号2）でそのタブはすぐ数えない。同じ人の別タブの入力中は残り、両方を終えると0人", async () => {
    const tab1 = newTabId();
    const tab2 = newTabId();
    expect(await report({ userId: x, tabId: tab1, seq: 1, nowMs: T })).toBe(1);
    expect(await report({ userId: x, tabId: tab2, seq: 1, nowMs: T })).toBe(1);
    expect(await count(ownerA, T)).toBe(1);
    expect(
      await report({
        userId: x,
        tabId: tab1,
        seq: 2,
        state: "ended",
        nowMs: T + 1,
      }),
    ).toBe(1);
    expect(await composerRow(room, x, tab1)).toMatchObject({
      seq: 2,
      state: "ended",
      reported_at_ms: T + 1,
    });
    expect(await count(ownerA, T + 1)).toBe(1);
    expect(
      await report({
        userId: x,
        tabId: tab2,
        seq: 2,
        state: "ended",
        nowMs: T + 2,
      }),
    ).toBe(1);
    expect(await count(ownerA, T + 2)).toBe(0);
  });

  it("#501 AC-1（B1-D5①・T3）: 入力中1 → 終了3 → 遅れた入力中2 は0行で、終了のまま（0人）", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    expect(
      await report({
        userId: x,
        tabId: tab,
        seq: 3,
        state: "ended",
        nowMs: T + 1,
      }),
    ).toBe(1);
    expect(await report({ userId: x, tabId: tab, seq: 2, nowMs: T + 2 })).toBe(
      0,
    );
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 3,
      state: "ended",
      reported_at_ms: T + 1,
    });
    expect(await count(ownerA, T + 2)).toBe(0);
  });

  it("#501 AC-1（B1-D5②・T3）: 入力中4 → 遅れた終了3 は0行で、入力中のまま（1人）", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 4, nowMs: T })).toBe(1);
    expect(
      await report({
        userId: x,
        tabId: tab,
        seq: 3,
        state: "ended",
        nowMs: T + 1,
      }),
    ).toBe(0);
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 4,
      state: "composing",
      reported_at_ms: T,
    });
    expect(await count(ownerA, T + 1)).toBe(1);
  });

  it("#501 AC-1（B1-D5③・T3）: 行がない所へ終了2が先に届くと終了の行ができ、後から届いた入力中1は0行（0人）", async () => {
    const tab = newTabId();
    expect(
      await report({ userId: x, tabId: tab, seq: 2, state: "ended", nowMs: T }),
    ).toBe(1);
    expect(await composerRow(room, x, tab)).toEqual({
      channel_id: room,
      user_id: x,
      tab_id: tab,
      seq: 2,
      state: "ended",
      reported_at_ms: T,
    });
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T + 1 })).toBe(
      0,
    );
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 2,
      state: "ended",
    });
    expect(await count(ownerA, T + 1)).toBe(0);
  });
});

describe("#501 AC-1・AC-4 数え方（B1-D6・D7）", () => {
  it("#501 AC-1（B1-D6・決定3）: 同じ人の2タブは1人、別の2人は2人", async () => {
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(await count(ownerA, T)).toBe(1);
    expect(
      await report({ userId: y, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(await count(ownerA, T)).toBe(2);
  });

  it("#501 AC-2（B1-D7・決定2）: 操作者本人の入力中は本人の人数に入らず、ほかの管理者の人数には入る", async () => {
    expect(
      await report({ userId: ownerA, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(await count(ownerA, T)).toBe(1);
    expect(await count(admin, T)).toBe(2);
  });
});

describe("#501 AC-4 書き込み時の資格（B1-D8）", () => {
  type Case = [label: string, prepare: () => Promise<string>];
  const cases: Case[] = [
    ["未参加（別のチャンネルには参加している）", async () => room],
    [
      "無効な本人",
      async () => {
        await deactivateUser(z);
        await insertMember(room, z);
        return room;
      },
    ],
    [
      "アーカイブ済み",
      async () => {
        await insertMember(room, z);
        await markArchived(room, ownerA);
        return room;
      },
    ],
    [
      "削除中",
      async () => {
        await insertMember(room, z);
        purgeRooms.add(room);
        await markPurgingOnly(room, admin);
        return room;
      },
    ],
    [
      "部署の専用",
      async () => {
        await insertMember(deptA.dedicatedChannelId, z);
        return deptA.dedicatedChannelId;
      },
    ],
    [
      "お知らせ専用",
      async () => {
        await insertMember(deptA.announcementChannelId, z);
        return deptA.announcementChannelId;
      },
    ],
    [
      "全社連絡",
      async () => {
        const general = await companyGeneralRoomId();
        if (general === null)
          throw new Error("全社連絡のチャンネルがありません");
        await insertMember(general, z);
        return general;
      },
    ],
    [
      "案件",
      () =>
        insertManagedChannel("501書き込み案件", {
          departmentId: deptA.id,
          purpose: "case",
          members: [z],
        }),
    ],
    [
      "部署が無効",
      async () => {
        await insertMember(room, z);
        await deactivateDepartment(deptA.id);
        return room;
      },
    ],
    ["DM の部屋", () => insertDm(z, x)],
    ["存在しない ID", async () => testId("501NOROOM")],
  ];

  it.each(cases)(
    "#501 AC-4（B1-D8）: %s の報告は0行で、行を作らない",
    async (_label, prepare) => {
      const target = await prepare();
      expect(
        await report({
          channelId: target,
          userId: z,
          tabId: newTabId(),
          seq: 1,
          nowMs: T,
        }),
      ).toBe(0);
      expect(await composerRowsOf(target)).toEqual([]);
    },
  );

  it("#501 AC-4（B1-D8 対照）: 同じ人が参加している通常のチャンネルでは1行", async () => {
    expect(
      await report({
        channelId: other,
        userId: z,
        tabId: newTabId(),
        seq: 1,
        nowMs: T,
      }),
    ).toBe(1);
    expect(await composerRowsOf(other)).toHaveLength(1);
  });
});

describe("#501 AC-1・AC-4 数える時点の資格（B1-D9）", () => {
  it("#501 AC-4（B1-D9）: 報告 → 外される の順では行は残るが0人。別のチャンネルの参加では数えない", async () => {
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    await leaveChannel(room, x);
    expect(await composerRow(room, x, tab)).not.toBeNull();
    expect(await count(ownerA, T + 1)).toBe(0);
  });

  it("#501 AC-4（B1-D9）: 外される → 報告 の順では0行", async () => {
    await leaveChannel(room, x);
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(0);
    expect(await composerRowsOf(room)).toEqual([]);
  });

  it("#501 AC-4（B1-D9）: 報告の後に本人が無効化されると0人", async () => {
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    await deactivateUser(x);
    expect(await count(ownerA, T + 1)).toBe(0);
  });

  it("#501 AC-4（B1-D9）: 報告の後に部署が無効化されると0人（管理の資格は部署の有効性を見ないので NULL ではない）", async () => {
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    await deactivateDepartment(deptA.id);
    expect(await count(ownerA, T + 1)).toBe(0);
  });

  it("#501 AC-4（B1-D9・ADR-0052 の残る場面2）: 報告 → 外される → 30秒以内に参加し直すと、報告なしで1人に戻る", async () => {
    expect(
      await report({ userId: x, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    await leaveChannel(room, x);
    expect(await count(ownerA, T + 5_000)).toBe(0);
    await insertMember(room, x);
    expect(await count(ownerA, T + 10_000)).toBe(1);
    expect(await count(ownerA, T + 30_000)).toBe(0);
  });
});

describe("#501 AC-2 人数の管理の資格（B1-D10）", () => {
  type Case = [
    label: string,
    prepare: () => Promise<{
      channelId: string;
      actorId: string;
      /** 部屋がないので行を入れられない */
      noRow?: boolean;
    }>,
  ];
  const cases: Case[] = [
    [
      "操作者が一般社員（参加者）",
      async () => ({ channelId: room, actorId: x }),
    ],
    [
      "オーナーを外された（別の部署のオーナーのまま）",
      async () => {
        // 部署ごとにオーナーは1人（user_role_assignments_owner_department_unique）なので、オーナーのいない部署を足して使う
        const deptC = await insertDepartmentWithChannels("501書き込みDB_C");
        extraDepartments.push(deptC.id);
        await makeOwner(ownerA, deptC.id);
        await removeOwner(ownerA, deptA.id);
        return { channelId: room, actorId: ownerA };
      },
    ],
    ["別の部署のオーナー", async () => ({ channelId: room, actorId: ownerB })],
    [
      "無効化された全体管理者",
      async () => {
        await deactivateUser(admin);
        return { channelId: room, actorId: admin };
      },
    ],
    [
      "アーカイブ済み",
      async () => {
        await markArchived(room, ownerA);
        return { channelId: room, actorId: ownerA };
      },
    ],
    [
      "削除中",
      async () => {
        purgeRooms.add(room);
        await markPurgingOnly(room, admin);
        return { channelId: room, actorId: admin };
      },
    ],
    [
      "部署の専用",
      async () => ({ channelId: deptA.dedicatedChannelId, actorId: ownerA }),
    ],
    [
      "お知らせ専用",
      async () => ({ channelId: deptA.announcementChannelId, actorId: ownerA }),
    ],
    [
      "全社連絡",
      async () => {
        const general = await companyGeneralRoomId();
        if (general === null)
          throw new Error("全社連絡のチャンネルがありません");
        return { channelId: general, actorId: admin };
      },
    ],
    [
      "案件",
      async () => ({
        channelId: await insertManagedChannel("501人数案件", {
          departmentId: deptA.id,
          purpose: "case",
          members: [x],
        }),
        actorId: admin,
      }),
    ],
    [
      "存在しない ID",
      async () => ({
        channelId: testId("501NOROOM"),
        actorId: admin,
        noRow: true,
      }),
    ],
  ];

  it.each(cases)(
    "#501 AC-2（B1-D10）: %s なら人数の文は NULL（入力中の行があっても）",
    async (_label, prepare) => {
      // 状態を変える前に、対象の部屋の入力中の行を作る（room は報告で、ほかの部屋は直接入れる。存在しない ID には入れられない）
      expect(
        await report({ userId: y, tabId: newTabId(), seq: 1, nowMs: T }),
      ).toBe(1);
      const { channelId, actorId, noRow } = await prepare();
      if (channelId !== room && noRow !== true)
        await insertComposerRow({
          channel_id: channelId,
          user_id: y,
          tab_id: newTabId(),
          seq: 1,
          state: "composing",
          reported_at_ms: T,
        });
      expect(await count(actorId, T + 1, channelId)).toBeNull();
    },
  );

  it("#501 AC-2（B1-D10 対照）: 部署のオーナー・全体管理者は数（入力中の y で1人）", async () => {
    expect(
      await report({ userId: y, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(1);
    expect(await count(ownerA, T + 1)).toBe(1);
    expect(await count(admin, T + 1)).toBe(1);
  });
});

describe("#501 AC-4 書き込みの機会の掃除（B1-D11）", () => {
  it("#501 AC-4（B1-D11）: 資格のある人の報告で、そのチャンネルの now − 600,000 以前の行が消え、1ミリ秒新しい行とほかのチャンネルの行は残る", async () => {
    const oldTab = newTabId();
    const newerTab = newTabId();
    const otherTab = newTabId();
    await insertComposerRow({
      channel_id: room,
      user_id: y,
      tab_id: oldTab,
      seq: 7,
      state: "ended",
      reported_at_ms: T - RETENTION_MS,
    });
    await insertComposerRow({
      channel_id: room,
      user_id: y,
      tab_id: newerTab,
      seq: 7,
      state: "ended",
      reported_at_ms: T - RETENTION_MS + 1,
    });
    await insertComposerRow({
      channel_id: other,
      user_id: y,
      tab_id: otherTab,
      seq: 7,
      state: "ended",
      reported_at_ms: T - 2 * RETENTION_MS,
    });
    const tab = newTabId();
    expect(await report({ userId: x, tabId: tab, seq: 1, nowMs: T })).toBe(1);
    expect(await composerRow(room, y, oldTab)).toBeNull();
    expect(await composerRow(room, y, newerTab)).not.toBeNull();
    expect(await composerRow(other, y, otherTab)).not.toBeNull();
    expect(await composerRow(room, x, tab)).not.toBeNull();
  });

  it("#501 AC-4（B1-D11）: 資格のない人（未参加）の報告では、古い行も消えない", async () => {
    const oldTab = newTabId();
    await insertComposerRow({
      channel_id: room,
      user_id: y,
      tab_id: oldTab,
      seq: 1,
      state: "ended",
      reported_at_ms: T - 2 * RETENTION_MS,
    });
    expect(
      await report({ userId: z, tabId: newTabId(), seq: 1, nowMs: T }),
    ).toBe(0);
    expect(await composerRow(room, y, oldTab)).not.toBeNull();
  });

  it("#501 AC-4（B1-D11・統括の訂正）: 掃除で1件消え、古い番号で2文目が0件のとき、返す行数は2文目の0", async () => {
    const oldTab = newTabId();
    const tab = newTabId();
    await insertComposerRow({
      channel_id: room,
      user_id: y,
      tab_id: oldTab,
      seq: 1,
      state: "ended",
      reported_at_ms: T - RETENTION_MS,
    });
    await insertComposerRow({
      channel_id: room,
      user_id: x,
      tab_id: tab,
      seq: 5,
      state: "composing",
      reported_at_ms: T - 1_000,
    });
    expect(await report({ userId: x, tabId: tab, seq: 3, nowMs: T })).toBe(0);
    expect(await composerRow(room, y, oldTab)).toBeNull();
    expect(await composerRow(room, x, tab)).toMatchObject({
      seq: 5,
      state: "composing",
      reported_at_ms: T - 1_000,
    });
  });
});

type Recorded = { sql: string; params: unknown[] };

/** 実際に発行した文と値を記録する D1（元の D1 の動作は変えない。batch の文も prepare を通るので記録される） */
function recordingDb(statements: Recorded[]): D1Database {
  return new Proxy(env.DB, {
    get(target, prop) {
      if (prop === "prepare")
        return (query: string) => {
          const entry: Recorded = { sql: query, params: [] };
          statements.push(entry);
          return new Proxy(target.prepare(query), {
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
}

async function planOf(entry: Recorded): Promise<string> {
  const { results } = await env.DB.prepare(`EXPLAIN QUERY PLAN ${entry.sql}`)
    .bind(...entry.params)
    .all<{ detail: string }>();
  return results.map((row) => row.detail).join("\n");
}

// 別名を付けた表は EXPLAIN に別名で出るため、索引の名前（表の名前を含む主キーの自動の索引）で判定する
const USES_PRIMARY_KEY =
  /SEARCH \w+ USING (?:COVERING )?INDEX sqlite_autoindex_channel_composers_1 \(channel_id=\?/;
const TOUCHES_TABLE = /channel_composers/i;

describe("#501 AC-4 実行計画（B1-D12）", () => {
  it("#501 AC-4（B1-D12）: 人数の文と掃除の文は、channel_composers の主キーの索引で channel_id から探す", async () => {
    const statements: Recorded[] = [];
    await withDatabase({ ...env, DB: recordingDb(statements) }, async (db) => {
      const repository = createChannelComposerRepository(db);
      await repository.report(
        reportInput({
          channelId: room,
          userId: x,
          tabId: newTabId(),
          seq: 1,
          nowMs: T,
        }),
      );
      await repository.count(countInput(room, ownerA, T));
    });
    const cleanup = statements.filter(
      (entry) =>
        /^\s*delete\b/i.test(entry.sql) && TOUCHES_TABLE.test(entry.sql),
    );
    const counting = statements.filter(
      (entry) =>
        /^\s*select\b/i.test(entry.sql) && TOUCHES_TABLE.test(entry.sql),
    );
    expect(cleanup).toHaveLength(1);
    expect(counting).toHaveLength(1);
    for (const entry of [...cleanup, ...counting])
      expect(await planOf(entry)).toMatch(USES_PRIMARY_KEY);
  });
});
