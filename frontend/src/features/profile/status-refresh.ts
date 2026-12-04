import { isApiError } from "./describe-error";

const STATUS_REFRESH_INTERVAL_MS = 30_000;
const STOP_REFRESH_STATUSES: readonly number[] = [401, 403, 404];

function stopsRefresh(error: unknown): boolean {
  return isApiError(error) && STOP_REFRESH_STATUSES.includes(error.status);
}

export function statusRefreshInterval(error: unknown): number | false {
  return stopsRefresh(error) ? false : STATUS_REFRESH_INTERVAL_MS;
}

export function isTemporaryRefreshError(error: unknown): boolean {
  return error !== null && error !== undefined && !stopsRefresh(error);
}
