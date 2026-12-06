import { describe, expect, it } from "vitest";
import {
  ADMIN,
  DEV,
  MEMBER_DEV,
  MEMBER_SALES,
  OWNER_SALES,
  SALES,
} from "../../test/department-harness";
import { describeOwnerChange } from "./owner-change-summary";

describe("#462 AC-2: オーナー交代の影響の確認", () => {
  const selection = { department: SALES, owner: MEMBER_SALES, successor: null };

  it("#462 AC-2: 同じ部署の社員への交代と、常に出す案件・監査の説明", () => {
    expect(describeOwnerChange(selection)).toEqual([
      "[UNIT_TEST]営業のオーナーが テスト営業メンバー さんに替わります",
      "前のオーナー（テスト営業オーナー さん）は、この部署のオーナーから外れます。所属は変わりません",
      "[UNIT_TEST]営業の専用チャンネルとお知らせチャンネルに自動で参加します",
      "[UNIT_TEST]営業が担当する案件（進行中・終了）にも自動で参加します（参加済みの案件は変わりません）",
      "この操作は監査ログに残ります",
    ]);
  });

  it("#462 AC-2: 別部署の一般社員は所属が移り、元の部署の自動参加から外れる", () => {
    expect(describeOwnerChange({ ...selection, owner: MEMBER_DEV })).toEqual(
      expect.arrayContaining([
        "所属が[UNIT_TEST]営業に移ります",
        "元の部署の自動参加のチャンネル（専用・お知らせ）に参加していれば、そこから外れます",
      ]),
    );
  });

  it("#462 AC-2: 所属なしの社員について、元の部署のチャンネルから外れる案内は出さない", () => {
    const summary = describeOwnerChange({
      ...selection,
      owner: { ...MEMBER_DEV, departmentId: null },
    });
    expect(summary).toContain("所属が[UNIT_TEST]営業に移ります");
    expect(summary.join(" ")).not.toContain("そこから外れます");
  });

  it("#462 AC-2: 全体管理者は所属を保ってオーナーを兼ねる", () => {
    const summary = describeOwnerChange({ ...selection, owner: ADMIN });
    expect(summary).toContain(
      "所属は変わらず、[UNIT_TEST]営業のオーナーを兼ねます",
    );
    expect(summary.join(" ")).not.toContain("所属が[UNIT_TEST]営業に移ります");
  });

  it("#462 AC-2: 元部署の後任の任命と案件への参加を知らせる", () => {
    const summary = describeOwnerChange({
      department: DEV,
      owner: OWNER_SALES,
      successor: MEMBER_SALES,
    });
    expect(summary).toContain(
      "テスト営業オーナー さんがオーナーを務めていた部署では、テスト営業メンバー さんが後任のオーナーになり、その部署が担当する案件に自動で参加します",
    );
  });

  it("#462 AC-2: 現オーナーがいなければ前任者の案内を出さない", () => {
    const summary = describeOwnerChange({
      ...selection,
      department: { ...SALES, ownerDisplayName: null },
    });
    expect(summary.join(" ")).not.toContain("前のオーナー");
  });

  it.each([
    [
      "専用だけ",
      "test_room_dedicated",
      null,
      "[UNIT_TEST]営業の専用チャンネルに自動で参加します",
    ],
    [
      "お知らせだけ",
      null,
      "test_room_announcement",
      "[UNIT_TEST]営業のお知らせチャンネルに自動で参加します",
    ],
    [
      "どちらもない",
      null,
      null,
      "[UNIT_TEST]営業には自動参加のチャンネルがないため、チャンネルへの参加は増えません",
    ],
  ])(
    "#462 AC-2: チャンネルが%s場合は存在に合った説明を出す",
    (_label, dedicatedChannelId, announcementChannelId, sentence) => {
      const summary = describeOwnerChange({
        ...selection,
        department: { ...SALES, dedicatedChannelId, announcementChannelId },
      });
      expect(summary.filter((line) => line.includes("チャンネル"))).toEqual([
        sentence,
      ]);
    },
  );
});
