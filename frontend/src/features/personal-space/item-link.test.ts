import { expect, it } from "vitest";
import { personalItemLink } from "./item-link";

it("#420・#450 AC-2: チャンネル・案件・DM の元の場所を開く", () => {
  expect(personalItemLink({ channelId: "channel" })).toBe("/channels/channel");
  expect(personalItemLink({ caseId: "case" })).toBe("/cases/case");
  expect(personalItemLink({ roomId: "dm" })).toBe("/dms/dm");
});
