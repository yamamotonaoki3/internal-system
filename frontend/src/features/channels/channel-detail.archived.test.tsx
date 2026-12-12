import { act, screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, expect, it, vi } from "vitest";
import {
  message,
  reply,
  respondMessages,
  respondReplies,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { ChannelDetailView } from "./index";

const ROOM = "01JTESTROOM000000000000499";
const NAME = "[E2E_TEST] #499 チャンネル";
const NOTICE = "このチャンネルはアーカイブされています。読むことだけできます";
const PARENT = message(1, {
  roomId: ROOM,
  body: "[E2E_TEST] #499 本文",
  replyCount: 1,
});
const REPLY = reply(PARENT, 1, { body: "[E2E_TEST] #499 返信" });
const DETAIL_PATH = `/api/channels/${ROOM}`;

function respondDetail(options: {
  archived?: boolean | undefined;
  joined: boolean;
  manager?: boolean;
  visibility?: "public" | "private";
}) {
  const { archived, joined, manager = false, visibility = "public" } = options;
  let name = NAME;
  let version = 2;
  const reads = vi.fn();
  server.use(
    http.get(DETAIL_PATH, () => {
      reads();
      return HttpResponse.json({
        id: ROOM,
        roomId: ROOM,
        name,
        description: "",
        visibility,
        departmentId: null,
        joined,
        canPost: joined && archived !== true,
        readOnly: false,
        archived,
        isCaseChannel: false,
        caseId: null,
        moderation: null,
        version,
        manage: {
          canRename: manager,
          canEditDescription: manager,
          canArchive: manager && archived !== true,
        },
        ...(joined
          ? {
              memberCount: 1,
              members: [{ id: SELF.id, displayName: "testuser_499_member" }],
            }
          : {}),
      });
    }),
    http.patch(DETAIL_PATH, async ({ request }) => {
      const submitted = (await request.json()) as { name: string };
      name = submitted.name;
      version += 1;
      return HttpResponse.json({
        id: ROOM,
        name,
        description: "",
        version,
        updatedAt: "2026-12-12T00:00:00.000Z",
      });
    }),
  );
  return reads;
}

beforeEach(() => {
  respondSelf();
  respondMessages([PARENT]);
});

it.each([
  ["公開チャンネル", "public", true],
  ["公開チャンネル", "public", false],
  ["非公開のチャンネル", "private", true],
] as const)(
  "#499 AC-2: アーカイブ中の%sは読むだけ（%s、参加中 %s）",
  async (label, visibility, joined) => {
    respondDetail({ archived: true, joined, visibility });
    const seen = vi.fn();
    server.use(
      http.put(`/api/rooms/${ROOM}/read-position`, () => {
        seen();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderInApp(<ChannelDetailView channelId={ROOM} />, {
      path: `/channels/${ROOM}`,
    });
    await screen.findByText("[E2E_TEST] #499 本文");
    expect(screen.getByText(`${label}（アーカイブ中）`)).toBeDefined();
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
    for (const control of [
      /参加する/,
      /招待/,
      /整理スペースに登録/,
      /編集/,
      /削除/,
      /リアクション/,
    ]) {
      expect(screen.queryByRole("button", { name: control })).toBeNull();
    }
    await act(async () => {});
    expect(seen).not.toHaveBeenCalled();
    if (joined)
      expect(
        screen.getByRole("heading", { name: "参加者（1人）" }),
      ).toBeDefined();
  },
);

it.each([true, false])(
  "#499 AC-2: S-05 とスレッドの既読は使用中にだけ送る（アーカイブ中 %s）",
  async (archived) => {
    respondDetail({ archived, joined: true });
    respondReplies({
      parent: PARENT,
      replies: [REPLY],
      roomWritable: !archived,
      replyBlockedReason: archived ? "read_only" : null,
    });
    const threadReads = respondThreadReadOnly();
    const roomRead = vi.fn();
    server.use(
      http.put(`/api/rooms/${ROOM}/read-position`, () => {
        roomRead();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderInApp(<ChannelDetailView channelId={ROOM} />, {
      path: `/channels/${ROOM}?thread=${PARENT.id}`,
    });
    const thread = await screen.findByRole("region", { name: "スレッド" });
    await within(thread).findByText("[E2E_TEST] #499 返信");
    if (archived) {
      expect(
        within(thread).getByText(
          "このチャンネルは読み取り専用のため、返信できません",
        ),
      ).toBeDefined();
      await act(async () => {});
      expect(roomRead).not.toHaveBeenCalled();
      expect(threadReads).toEqual([]);
    } else {
      await waitFor(() => {
        expect(roomRead).toHaveBeenCalledTimes(1);
        expect(threadReads).toEqual([
          { parentMessageId: PARENT.id, lastReadMessageId: REPLY.id },
        ]);
      });
    }
  },
);

it("#499 AC-3: アーカイブ中の管理者は名前を変えると、その場で見出しが変わる", async () => {
  const reads = respondDetail({ archived: true, joined: true, manager: true });
  const { user } = renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
  });
  await user.click(
    await screen.findByRole("button", { name: `${NAME}の操作` }),
  );
  const menu = screen.getByRole("menu");
  const menuItems = within(menu).getAllByRole("menuitem");
  expect(menuItems).toHaveLength(1);
  expect(menuItems[0]).toBe(
    within(menu).getByRole("menuitem", { name: "名前・説明を編集" }),
  );
  await user.click(
    within(menu).getByRole("menuitem", { name: "名前・説明を編集" }),
  );
  const dialog = await screen.findByRole("dialog", { name: /編集/ });
  const name = within(dialog).getByRole("textbox", { name: /名前/ });
  await user.clear(name);
  await user.type(name, "E2E_TEST_499_新しい名前");
  await user.click(within(dialog).getByRole("button", { name: "保存" }));
  expect(
    await screen.findByRole("heading", { name: "E2E_TEST_499_新しい名前" }),
  ).toBeDefined();
  expect(reads.mock.calls.length).toBeGreaterThan(1);
});

it("#499 AC-2: 詳細の archived がない応答を表示しない", async () => {
  respondDetail({ joined: true });
  renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
  });
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(screen.queryByRole("heading", { name: NAME })).toBeNull();
  expect(screen.queryByText("[E2E_TEST] #499 本文")).toBeNull();
});
