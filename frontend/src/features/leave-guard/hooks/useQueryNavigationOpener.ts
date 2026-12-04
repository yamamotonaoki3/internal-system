import { useContext } from "react";
import { LeaveGuardContext } from "../leave-guard-context";

export function useQueryNavigationOpener() {
  return useContext(LeaveGuardContext)?.takeQueryNavigationOpener;
}
