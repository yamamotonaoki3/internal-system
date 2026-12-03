import { expect, it } from "vitest";
import { personalItemLink } from "./item-link";

it("#420 2-8 AC-3: 種類に応じて元の場所を開き、添付と返信の位置を URL に渡す", () => {
  expect(personalItemLink({ channelId: "channel" })).toBe("/channels/channel");
  expect(personalItemLink({ caseId: "case" })).toBe("/cases/case");
  expect(personalItemLink({ roomId: "dm" })).toBe("/dms/dm");
  expect(
    personalItemLink({
      roomKind: "channel",
      roomId: "c",
      messageId: "m",
      parentMessageId: null,
    }),
  ).toBe("/channels/c?thread=m&focus=m");
  expect(
    personalItemLink({
      roomKind: "direct",
      roomId: "d",
      messageId: "r",
      parentMessageId: "p",
    }),
  ).toBe("/dms/d?thread=p&focus=r");
  expect(
    personalItemLink({
      roomKind: "case",
      roomId: "c",
      messageId: "r",
      parentMessageId: "p",
      attachmentId: "a",
    }),
  ).toBe("/channels/c?thread=p&focus=r&file=a");
});
