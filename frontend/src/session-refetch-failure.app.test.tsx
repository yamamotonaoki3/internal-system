// #355 T4：本番と同じ App の木で、検索・投稿・再認証の入力を保つ。
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installSessionTrust } from "./features/auth";
import {
  installDomStubs,
  renderApp,
  respondShellUser,
  SHELL_USER,
  type DomStubs,
} from "./test/app-shell-harness";
import { channelItem, respondChannels } from "./test/channel-handlers";
import { message, respondMessages } from "./test/message-handlers";
import { respondSearch } from "./test/search-handlers";
import { server } from "./test/server";
import {
  sessionResponse355,
  type SessionAnswer355,
} from "./test/session-refetch-harness";

const BODY = "[UNIT_TEST]355再認証の前の投稿";
const room = channelItem("1", { name: "[UNIT_TEST]355全社連絡", joined: true });
const TEXT =
  "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。";
const clients: QueryClient[] = [];
const stops: (() => void)[] = [];
let stubs: DomStubs;

beforeEach(() => {
  stubs = installDomStubs();
  respondShellUser();
  respondChannels([room]);
  respondSearch([]);
  respondMessages([
    message(1, {
      roomId: room.id,
      author: { id: SHELL_USER.id, displayName: SHELL_USER.displayName },
      body: BODY,
    }),
  ]);
  server.use(
    http.get("/api/channels/:channelId", ({ params }) =>
      HttpResponse.json({
        id: params.channelId,
        roomId: params.channelId,
        name: room.name,
        description: "[UNIT_TEST]355チャンネル",
        visibility: "public",
        departmentId: null,
        joined: true,
        isCaseChannel: false,
        moderation: null,
        caseId: null,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        canPost: true,
        readOnly: false,
        archived: false,
        memberCount: 1,
        members: [{ id: SHELL_USER.id, displayName: SHELL_USER.displayName }],
      }),
    ),
  );
});
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) {
    await client.cancelQueries();
    client.clear();
  }
  for (const stop of stops.splice(0)) stop();
  stubs.restore();
});

async function openChannel() {
  const app = renderApp(`/channels/${room.id}`);
  clients.push(app.client);
  stops.push(installSessionTrust(app.client));
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "メッセージ",
  });
  await waitFor(() => expect(app.client.isFetching()).toBe(0));
  return { ...app, composer };
}

async function failSession(client: QueryClient, answer: SessionAnswer355) {
  server.use(http.get("/api/auth/session", () => sessionResponse355(answer)));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["auth", "session"] });
  });
  expect(client.getQueryState(["auth", "session"])?.status).toBe("error");
  await screen.findByText(TEXT);
}

describe("#355 T4 本番と同じ画面の入力", () => {
  it("#355 AC-2: チャンネルの画面で、ヘッダーの検索欄とメッセージの入力欄に入力した後、セッションの取り直しが通信の失敗で終わっても、同じ 2 つの入力要素と値が残り、知らせが 1 つ出る。「確認し直す」で成功すると、知らせが消え、入力はそのまま", async () => {
    const { client, user, composer } = await openChannel();
    const banner = screen.getByRole("banner");
    const search = within(banner).getByRole<HTMLInputElement>("searchbox", {
      name: "検索する言葉",
    });
    await user.type(search, "[[UNIT_TEST]355検索語");
    await user.type(composer, "[[UNIT_TEST]355書きかけの投稿");
    await failSession(client, "network");
    expect(screen.getByRole("banner")).toBe(banner);
    expect(search.isConnected).toBe(true);
    expect(screen.getByRole("searchbox", { name: "検索する言葉" })).toBe(
      search,
    );
    expect(search.value).toBe("[UNIT_TEST]355検索語");
    expect(composer.isConnected).toBe(true);
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toBe(composer);
    expect(composer.value).toBe("[UNIT_TEST]355書きかけの投稿");
    expect(document.activeElement).toBe(composer);
    expect(
      screen.queryByText("ログイン状態を確認できませんでした。"),
    ).toBeNull();
    const notices = screen
      .getAllByRole("status")
      .filter((node) => node.textContent?.includes(TEXT));
    expect(notices).toHaveLength(1);
    respondShellUser();
    await user.click(screen.getByRole("button", { name: "確認し直す" }));
    await waitFor(() => expect(screen.queryByText(TEXT)).toBeNull());
    expect(client.getQueryState(["auth", "session"])?.status).toBe("success");
    expect(screen.getByRole("banner")).toBe(banner);
    expect(screen.getByRole("searchbox", { name: "検索する言葉" })).toBe(
      search,
    );
    expect(search.value).toBe("[UNIT_TEST]355検索語");
    expect(screen.getByRole("textbox", { name: "メッセージ" })).toBe(composer);
    expect(composer.value).toBe("[UNIT_TEST]355書きかけの投稿");
  });

  it("#355 AC-2: 再認証のダイアログにパスワードを入れた状態で、セッションの取り直しが 500 で終わっても、ダイアログと入力が残る", async () => {
    const { client, user } = await openChannel();
    const row = within(await screen.findByRole("log"))
      .getAllByRole("listitem")
      .find((node) => node.textContent?.includes(BODY));
    if (row === undefined)
      throw new Error("[UNIT_TEST]355投稿の行がありません");
    await user.click(within(row).getByRole("button", { name: "削除" }));
    const confirm = await screen.findByRole("dialog", {
      name: "メッセージの削除",
    });
    await user.click(within(confirm).getByRole("button", { name: "削除する" }));
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    const password = within(reauth).getByLabelText<HTMLInputElement>(
      "パスワード",
      { exact: true },
    );
    await user.type(password, "TestPass123!");
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await failSession(client, 500);
    expect(reauth.isConnected).toBe(true);
    expect(screen.getByRole("dialog", { name: "再認証" })).toBe(reauth);
    expect(reauth.hasAttribute("open")).toBe(true);
    expect(within(reauth).getByLabelText("パスワード", { exact: true })).toBe(
      password,
    );
    expect(password.value).toBe("TestPass123!");
    expect(document.activeElement).toBe(password);
  });
});
