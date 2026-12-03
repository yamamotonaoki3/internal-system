import { expect, it } from "vitest";
import { primaryNavItems } from "./navigation";

it("#420 2-8 AC-4: 全員のメニューで案件の直後に整理スペースが一つだけある", () => {
  const index = primaryNavItems.findIndex((item) => item.id === "cases");
  expect(index).toBeGreaterThanOrEqual(0);
  expect(primaryNavItems[index + 1]).toEqual({
    id: "personal-space",
    label: "自分専用の整理スペース",
    to: "/personal-space",
  });
  expect(
    primaryNavItems.filter((item) => item.to === "/personal-space"),
  ).toHaveLength(1);
});
