// 資格を失ってホームへ移った理由の知らせ（C-240 の 5。#506）。一度だけ出し、名前や中身は入れない。
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { Alert } from "../../components/Alert";
import { ACCESS_KINDS, accessLostText, type AccessKind } from "./access-kinds";

function lostKind(state: unknown): AccessKind | undefined {
  if (
    typeof state !== "object" ||
    state === null ||
    !("managementAccessLost" in state)
  )
    return undefined;
  const kind = state.managementAccessLost;
  return typeof kind === "string" && Object.hasOwn(ACCESS_KINDS, kind)
    ? (kind as AccessKind)
    : undefined;
}

export function ManagementAccessLostNotice() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const [kind] = useState(() => lostKind(state));
  useEffect(() => {
    if (lostKind(state) !== undefined) {
      void navigate({ pathname, search, hash }, { replace: true, state: null });
    }
  }, [hash, navigate, pathname, search, state]);
  if (kind === undefined) return null;
  return (
    <Alert tone="info" role="status">
      {accessLostText(kind)}
    </Alert>
  );
}
