import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { UserAvatar } from "./UserAvatar";

it("#141 AC-1・AC-2: 表示名を代替テキストにし、ID と版を URL に組み込む", () => {
  render(
    <UserAvatar
      userId="test/avatar"
      displayName="テスト画像"
      avatarVersion="test+version"
      size="lg"
    />,
  );
  expect(
    screen.getByRole("img", { name: "テスト画像" }).getAttribute("src"),
  ).toBe("/api/users/test%2Favatar/avatar?v=test%2Bversion");
});

it("#141 AC-2: 画像が無い場合はサロゲートペアを含めて頭文字だけを出す", () => {
  render(
    <UserAvatar
      userId="test"
      displayName="𠮷テスト"
      avatarVersion={null}
      size="sm"
    />,
  );
  expect(screen.getByText("𠮷")).toBeDefined();
});

it("#141 AC-1: 名前を持つボタンでは代替テキストを空にできる", () => {
  const { container } = render(
    <UserAvatar
      userId="test"
      displayName="テスト画像"
      avatarVersion="test-version"
      size="sm"
      decorative
    />,
  );
  expect(container.querySelector("img")?.getAttribute("alt")).toBe("");
});
