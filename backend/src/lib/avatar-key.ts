import { newUlid } from "./ulid";

export const AVATAR_KEY_PREFIX = "avatars/";

export function newAvatarKey() {
  const version = newUlid();
  return { key: AVATAR_KEY_PREFIX + version, version };
}

export function avatarVersionOf(key: string | null): string | null {
  return key === null ? null : key.slice(AVATAR_KEY_PREFIX.length);
}
