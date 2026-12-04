import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { apiClient } from "../../services/api-client";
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

it("#141 AC-1: 画像を丸い枠いっぱいに表示し、枠からはみ出す部分を隠す", () => {
  render(
    <UserAvatar
      userId="testuser_avatar_display"
      displayName="テスト画像"
      avatarVersion="test-version"
      size="lg"
    />,
  );
  const image = screen.getByRole("img", { name: "テスト画像" });
  expect(image.classList.contains("object-cover")).toBe(true);
  expect(image.parentElement?.classList.contains("rounded-full")).toBe(true);
  expect(image.parentElement?.classList.contains("overflow-hidden")).toBe(true);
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
  const image = container.querySelector("img");
  if (!image) throw new Error("画像がありません");
  expect(image.getAttribute("alt")).toBe("");
  fireEvent.error(image);
  expect(screen.getByText("テ").getAttribute("aria-hidden")).toBe("true");
});

it("#141 AC-1: 配信エラーで頭文字に戻り、版や社員が変われば再び画像を読み込む", () => {
  const avatar = (id: string, version: string) => (
    <UserAvatar
      userId={id}
      displayName="𠮷テスト"
      avatarVersion={version}
      size="sm"
    />
  );
  const { rerender } = render(avatar("test1", "version1"));
  fireEvent.error(screen.getByRole("img", { name: "𠮷テスト" }));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("𠮷").getAttribute("aria-hidden")).toBeNull();
  rerender(avatar("test1", "version2"));
  const updated = screen.getByRole("img", { name: "𠮷テスト" });
  expect(updated.getAttribute("src")).toBe(
    "/api/users/test1/avatar?v=version2",
  );
  fireEvent.error(updated);
  rerender(avatar("test2", "version2"));
  expect(
    screen.getByRole("img", { name: "𠮷テスト" }).getAttribute("src"),
  ).toBe("/api/users/test2/avatar?v=version2");
});

it("#141 AC-1: 配信の URL はクライアントに設定した API の起点を使う", () => {
  const original = apiClient.defaults.baseURL;
  try {
    apiClient.defaults.baseURL = "/test-api";
    render(
      <UserAvatar
        userId="test"
        displayName="テスト画像"
        avatarVersion="version"
        size="sm"
      />,
    );
    expect(
      screen.getByRole("img", { name: "テスト画像" }).getAttribute("src"),
    ).toBe("/test-api/users/test/avatar?v=version");
  } finally {
    apiClient.defaults.baseURL = original;
  }
});
