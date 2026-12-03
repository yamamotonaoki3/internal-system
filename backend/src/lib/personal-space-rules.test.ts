import { expect, it } from "vitest";
import { PERSONAL_TARGET_TYPES } from "../../../shared/personal-space-rules";

it("#420 2-8 AC-1: 登録対象の種類は合意した 5 種類だけ", () => {
  expect([...PERSONAL_TARGET_TYPES].sort()).toEqual([
    "case",
    "channel",
    "dm",
    "file",
    "message",
  ]);
});
