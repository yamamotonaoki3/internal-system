// オーナーの選択で、元部署の後任が要るか・誰が後任の候補かを決める（0-8 AC-10）。画面の補助であり、最終の確認はサーバーが行う。
import type { Department, OwnerCandidate } from "./department-api";

export function filterOwnerCandidates(
  candidates: readonly OwnerCandidate[],
  keyword: string,
  selectedId: string,
): readonly OwnerCandidate[] {
  const query = keyword.trim().toLowerCase();
  if (query === "") return candidates;
  return candidates.filter(
    (candidate) =>
      candidate.id === selectedId ||
      candidate.displayName.toLowerCase().includes(query) ||
      candidate.loginId.toLowerCase().includes(query),
  );
}

/** 全体管理者でない現オーナーを選んだとき、その人の元部署の後任が要る */
export function needsSuccessor(owner: OwnerCandidate | undefined): boolean {
  return (
    owner !== undefined &&
    !owner.isGlobalAdmin &&
    owner.ownedDepartmentId !== null
  );
}

/** 後任の候補：元部署の有効な一般社員（全体管理者・オーナー・他部署の社員は含めない） */
export function successorCandidates(
  owner: OwnerCandidate | undefined,
  candidates: readonly OwnerCandidate[],
): OwnerCandidate[] {
  if (owner === undefined || !needsSuccessor(owner)) return [];
  return candidates.filter(
    (candidate) =>
      candidate.departmentId === owner.ownedDepartmentId &&
      !candidate.isGlobalAdmin &&
      candidate.ownedDepartmentId === null &&
      candidate.id !== owner.id,
  );
}

type OwnerChangeSelection = {
  department: Department | null;
  candidates: readonly OwnerCandidate[];
  ownerUserId: string;
  successorUserId: string;
};

type OwnerChangeReview =
  | { status: "target_gone" | "owner_unavailable" | "successor_required" }
  | { status: "ok"; owner: OwnerCandidate; successor: OwnerCandidate | null };

export function reviewOwnerChange({
  department,
  candidates,
  ownerUserId,
  successorUserId,
}: OwnerChangeSelection): OwnerChangeReview {
  if (department === null || !department.isActive)
    return { status: "target_gone" };
  const owner = candidates.find((candidate) => candidate.id === ownerUserId);
  if (owner === undefined || owner.id === department.ownerUserId)
    return { status: "owner_unavailable" };
  if (!needsSuccessor(owner)) return { status: "ok", owner, successor: null };

  const successor = successorCandidates(owner, candidates).find(
    (candidate) => candidate.id === successorUserId,
  );
  if (successor === undefined) return { status: "successor_required" };
  return { status: "ok", owner, successor };
}
