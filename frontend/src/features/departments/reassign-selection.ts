import { REASSIGNMENT_OVERRIDE_LIMIT } from "../../../../shared/department-rules";
import type { ReassignInput, ReassignmentChoice } from "./department-api";

type ReassignmentSelection =
  { kind: "ready"; input: ReassignInput } | { kind: "too_many_overrides" };

export function buildReassignInput(
  base: Omit<ReassignInput, "overrides">,
  choices: readonly ReassignmentChoice[],
): ReassignmentSelection {
  const overrides = choices.filter(
    (choice) => choice.toDepartmentId !== base.toDepartmentId,
  );
  if (overrides.length > REASSIGNMENT_OVERRIDE_LIMIT)
    return { kind: "too_many_overrides" };
  return { kind: "ready", input: { ...base, overrides } };
}
