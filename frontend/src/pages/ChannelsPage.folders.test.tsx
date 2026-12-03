import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it } from "vitest";
import { ChannelsPage } from "./ChannelsPage";
import {
  FOLDER_DEPARTMENT,
  OTHER_FOLDER_DEPARTMENT,
  channelFolder,
  deferredFolderResponse,
  folderFailure,
  folderPage,
  respondFolderLists,
  respondFolderSession,
} from "../test/channel-folder-handlers";
import {
  DISPLAY_PRIVATE,
  DISPLAY_PUBLIC,
  DISPLAY_SECRET,
  chooseScope,
  renderFolderDisplay,
  rowOf,
  sectionOf,
} from "../test/channel-folder-display-harness";
import { channelItem, respondChannels } from "../test/channel-handlers";
import { server } from "../test/server";

beforeEach(() => respondFolderSession());
const flatOwn = channelItem("4191", {
  departmentId: FOLDER_DEPARTMENT.id,
  departmentName: FOLDER_DEPARTMENT.name,
  name: "[UNIT_TEST]平らな自部署",
});
const flatOther = channelItem("4192", {
  departmentId: OTHER_FOLDER_DEPARTMENT.id,
  departmentName: OTHER_FOLDER_DEPARTMENT.name,
  name: "[UNIT_TEST]平らな他部署",
});

it("#419 2-7 AC-2: FE-12 すべて／会社直属／部署を選び、範囲を選んだらフォルダ別だけを出しcompanyをチャンネルAPIへ渡さない（AC-3・AC-6）", async () => {
  const flat = respondChannels([flatOwn, flatOther]);
  const reads = respondFolderLists({
    normal: (url) =>
      folderPage([
        channelFolder(4191, {
          name: url.pathname.startsWith("/api/company/")
            ? "[UNIT_TEST]会社のフォルダ"
            : "[UNIT_TEST]部署のフォルダ",
          channels: [DISPLAY_PUBLIC, DISPLAY_PRIVATE],
        }),
        channelFolder(4192, { name: "[UNIT_TEST]空" }),
      ]),
    manage: () => folderPage([], [DISPLAY_SECRET]),
  });
  const { user, container } = renderFolderDisplay(<ChannelsPage />);
  await screen.findByRole("link", { name: flatOwn.name });
  const selectField = screen.getByRole("combobox", { name: "部署" });
  if (!(selectField instanceof HTMLSelectElement))
    throw new Error("部署の欄が select ではありません");
  const select = selectField;
  expect(
    [...select.options].map((option) => [option.textContent, option.value]),
  ).toEqual([
    ["すべて", ""],
    ["会社直属", "company"],
    [FOLDER_DEPARTMENT.name, FOLDER_DEPARTMENT.id],
    [OTHER_FOLDER_DEPARTMENT.name, OTHER_FOLDER_DEPARTMENT.id],
  ]);
  await chooseScope(user, "company");
  await screen.findByRole("heading", {
    level: 2,
    name: "[UNIT_TEST]会社のフォルダ",
  });
  expect(
    within(sectionOf("[UNIT_TEST]空")).getByText("チャンネルがありません"),
  ).toBeTruthy();
  expect(screen.queryByRole("link", { name: flatOwn.name })).toBeNull();
  expect(screen.queryByRole("link", { name: flatOther.name })).toBeNull();
  expect(
    within(rowOf(DISPLAY_PUBLIC.name)).getByRole("button", {
      name: /参加する/,
    }),
  ).toBeTruthy();
  expect(
    within(rowOf(DISPLAY_PRIVATE.name)).getByText("参加済み"),
  ).toBeTruthy();
  expect(within(rowOf(DISPLAY_PRIVATE.name)).getByText("非公開")).toBeTruthy();
  const before = flat.listRequests.length;
  await chooseScope(user, OTHER_FOLDER_DEPARTMENT.id);
  await screen.findByRole("heading", {
    level: 2,
    name: "[UNIT_TEST]部署のフォルダ",
  });
  expect(screen.queryByText("[UNIT_TEST]会社のフォルダ")).toBeNull();
  expect(flat.listRequests).toHaveLength(before);
  expect(reads.at(-1)?.pathname).toBe(
    `/api/departments/${OTHER_FOLDER_DEPARTMENT.id}/channel-folders`,
  );
  expect(container.textContent).not.toContain(DISPLAY_SECRET.name);
  expect(container.innerHTML).not.toContain(DISPLAY_SECRET.id);
  await chooseScope(user, "");
  await screen.findByRole("link", { name: flatOwn.name });
  expect(screen.queryByText("[UNIT_TEST]部署のフォルダ")).toBeNull();
  expect(
    flat.listRequests.every((url) => !url.searchParams.has("departmentId")),
  ).toBe(true);
  expect(reads.every((url) => url.searchParams.get("view") !== "manage")).toBe(
    true,
  );
});

it("#419 2-7 AC-2: FE-13 未参加の公開に1回だけ参加し、送信中は押せず、再読み込みなしで参加済みになる", async () => {
  respondChannels([flatOwn]);
  let joined = false;
  const gate = deferredFolderResponse();
  const posts: string[] = [];
  respondFolderLists({
    normal: () => folderPage([], [{ ...DISPLAY_PUBLIC, joined }]),
    manage: () => folderPage(),
  });
  server.use(
    http.post("/api/channels/:channelId/join", async ({ params }) => {
      posts.push(String(params.channelId));
      await gate.promise;
      joined = true;
      return HttpResponse.json({
        channelId: DISPLAY_PUBLIC.id,
        roomId: DISPLAY_PUBLIC.id,
        joinedAt: "2026-12-03T00:00:00.000Z",
      });
    }),
  );
  const { user } = renderFolderDisplay(<ChannelsPage />);
  await screen.findByRole("option", { name: "会社直属" });
  await chooseScope(user, "company");
  await screen.findByRole("link", { name: DISPLAY_PUBLIC.name });
  const button = within(rowOf(DISPLAY_PUBLIC.name)).getByRole("button", {
    name: /参加する/,
  });
  try {
    await user.click(button);
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    await user.click(button);
    expect(posts).toEqual([DISPLAY_PUBLIC.id]);
  } finally {
    gate.release();
  }
  await within(rowOf(DISPLAY_PUBLIC.name)).findByText("参加済み");
  expect(
    within(rowOf(DISPLAY_PUBLIC.name)).queryByRole("button", {
      name: /参加する/,
    }),
  ).toBeNull();
  expect(posts).toEqual([DISPLAY_PUBLIC.id]);
});

it("#419 2-7 AC-2: FE-13 参加の失敗はその行のalertで知らせ、参加済みに変えない", async () => {
  respondChannels([flatOwn]);
  respondFolderLists({
    normal: () => folderPage([], [DISPLAY_PUBLIC]),
    manage: () => folderPage(),
  });
  server.use(
    http.post("/api/channels/:channelId/join", () =>
      folderFailure(403, "[UNIT_TEST]参加できません"),
    ),
  );
  const { user } = renderFolderDisplay(<ChannelsPage />);
  await screen.findByRole("option", { name: "会社直属" });
  await chooseScope(user, "company");
  await screen.findByRole("link", { name: DISPLAY_PUBLIC.name });
  await user.click(
    within(rowOf(DISPLAY_PUBLIC.name)).getByRole("button", {
      name: /参加する/,
    }),
  );
  expect(
    (await within(rowOf(DISPLAY_PUBLIC.name)).findByRole("alert")).textContent,
  ).toContain("[UNIT_TEST]参加できません");
  expect(within(rowOf(DISPLAY_PUBLIC.name)).queryByText("参加済み")).toBeNull();
  expect(
    within(rowOf(DISPLAY_PUBLIC.name)).getByRole("button", {
      name: /参加する/,
    }),
  ).toHaveProperty("disabled", false);
});
