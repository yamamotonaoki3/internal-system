import { describe, expect, it } from "vitest";
import { canReadChannel, canViewChannel } from "./channel-rules";

const archivedAt = "2026-12-12T00:00:00.000Z";
const states = [
  { state: "使用中", deletedAt: null, purging: false },
  { state: "アーカイブ中", deletedAt: archivedAt, purging: false },
  { state: "削除中", deletedAt: archivedAt, purging: true },
] as const;

describe.each([
  { visibility: "public", isMember: false, audience: true },
  { visibility: "public", isMember: true, audience: true },
  { visibility: "private", isMember: false, audience: false },
  { visibility: "private", isMember: true, audience: true },
] as const)(
  "$visibility（参加中 $isMember）",
  ({ visibility, isMember, audience }) => {
    it.each(states)(
      "#499 2-6 AC-6（AC-2）: $state の通常・案件専用チャンネルの閲覧と書き込み",
      ({ state, deletedAt, purging }) => {
        const channel = { visibility, deletedAt, purging };
        expect(
          canReadChannel({ ...channel, purpose: "normal" }, isMember),
        ).toBe(audience && state !== "削除中");
        expect(canReadChannel({ ...channel, purpose: "case" }, isMember)).toBe(
          audience && state === "使用中",
        );
        expect(canViewChannel(channel, isMember)).toBe(
          audience && state === "使用中",
        );
      },
    );
  },
);
