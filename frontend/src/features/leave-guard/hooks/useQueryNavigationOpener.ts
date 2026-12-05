import { useContext } from "react";
import {
  LeaveGuardContext,
  type LeaveGuardContextValue,
} from "../leave-guard-context";

export function useQueryNavigationOpener():
  LeaveGuardContextValue["takeQueryNavigationOpener"] | undefined {
  return useContext(LeaveGuardContext)?.takeQueryNavigationOpener;
}
