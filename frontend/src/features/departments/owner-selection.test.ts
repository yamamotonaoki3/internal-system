import { describe, expect, it } from "vitest";
import {
  ALL_CANDIDATES,
  DEV,
  MEMBER_DEV,
  MEMBER_SALES,
  OWNER_SALES,
  SALES,
} from "../../test/department-harness";
import { filterOwnerCandidates, reviewOwnerChange } from "./owner-selection";

describe("#462 AC-1: オーナー候補の検索", () => {
  it.each(["", "  "])("#462 AC-1: 空の検索語 %j では全員を返す", (keyword) => {
    expect(filterOwnerCandidates(ALL_CANDIDATES, keyword, "")).toEqual(
      ALL_CANDIDATES,
    );
  });

  it("#462 AC-1: 社員IDを大小文字の区別なく部分一致で探し、選択済みの人を残す", () => {
    expect(
      filterOwnerCandidates(ALL_CANDIDATES, "  MEMBER_DEV  ", MEMBER_SALES.id),
    ).toEqual([MEMBER_SALES, MEMBER_DEV]);
  });

  it("#462 AC-1: 表示名の部分一致と、該当者なしを返す", () => {
    expect(filterOwnerCandidates(ALL_CANDIDATES, "開発メンバー", "")).toEqual([
      MEMBER_DEV,
    ]);
    expect(filterOwnerCandidates(ALL_CANDIDATES, "見つからない語", "")).toEqual(
      [],
    );
  });
});

describe("#462 AC-2（D-4）: 確認時の選択の判定", () => {
  const selection = {
    department: DEV,
    candidates: ALL_CANDIDATES,
    ownerUserId: OWNER_SALES.id,
    successorUserId: MEMBER_SALES.id,
  };

  it.each([null, { ...DEV, isActive: false }])(
    "#462 AC-2（D-4）: 部署がないか無効なら確認を閉じる",
    (department) => {
      expect(reviewOwnerChange({ ...selection, department }).status).toBe(
        "target_gone",
      );
    },
  );

  it("#462 AC-2（D-4）: 未選択・候補から外れた人・現オーナーは選べない", () => {
    for (const ownerUserId of ["", "testuser_dept_missing", DEV.ownerUserId]) {
      expect(reviewOwnerChange({ ...selection, ownerUserId }).status).toBe(
        "owner_unavailable",
      );
    }
  });

  it("#462 AC-2（D-4）: 後任が必要なら、未選択や異なる所属の人を求め直す", () => {
    for (const successorUserId of ["", MEMBER_DEV.id]) {
      expect(reviewOwnerChange({ ...selection, successorUserId }).status).toBe(
        "successor_required",
      );
    }
  });

  it("#462 AC-2（D-4）: 後任が不要になったら古い後任を外す", () => {
    expect(
      reviewOwnerChange({
        ...selection,
        department: SALES,
        ownerUserId: MEMBER_SALES.id,
      }),
    ).toEqual({ status: "ok", owner: MEMBER_SALES, successor: null });
  });

  it("#462 AC-2（D-4）: 必要で適格な後任を返す", () => {
    expect(reviewOwnerChange(selection)).toEqual({
      status: "ok",
      owner: OWNER_SALES,
      successor: MEMBER_SALES,
    });
  });
});
