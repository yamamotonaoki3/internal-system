import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { expect, it } from "vitest";
import { message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import { SELF, renderInApp, respondSelf } from "../../test/thread-harness";
import { ChannelDetailView } from "./index";

const ROOM = "01JTESTROOM000000000000154";
const BODY = "[E2E_TEST] 154a 読める本文";
const DEPARTMENT_NOTICE = "部署が無効のため、このチャンネルは読み取り専用です";
const ARCHIVED_NOTICE =
  "このチャンネルはアーカイブされています。読むことだけできます";

function showChannel({
  joined,
  readOnly,
  archived = false,
}: {
  joined: boolean;
  readOnly: boolean;
  archived?: boolean;
}) {
  respondSelf();
  respondMessages([message(1, { roomId: ROOM, body: BODY, author: SELF })]);
  server.use(
    http.get(`/api/channels/${ROOM}`, () =>
      HttpResponse.json({
        id: ROOM,
        roomId: ROOM,
        name: "[E2E_TEST] 154a チャンネル",
        description: "",
        visibility: "public",
        departmentId: "01JTESTDEPT000000000000154",
        joined,
        readOnly,
        archived,
        canPost: joined,
        isCaseChannel: false,
        caseId: null,
        moderation: null,
        version: 1,
        manage: {
          canRename: false,
          canEditDescription: false,
          canArchive: false,
        },
        ...(joined ? { memberCount: 1, members: [SELF] } : {}),
      }),
    ),
    http.put(
      `/api/rooms/${ROOM}/read-position`,
      () => new HttpResponse(null, { status: 204 }),
    ),
  );
  renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
  });
}

it("#154 AC-1 A-10（S-05）: readOnly なら canPost が真でも本文と案内を表示し、投稿や編集などの操作を隠す", async () => {
  showChannel({ joined: true, readOnly: true });
  await screen.findByText(BODY);
  expect(screen.getAllByText(DEPARTMENT_NOTICE)).toHaveLength(1);
  expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
  for (const name of [/リアクションを付ける/, /^編集$/, /^削除$/])
    expect(screen.queryByRole("button", { name })).toBeNull();
});

it("#154 AC-1 A-10（S-05）: readOnly が偽で canPost が真なら入力欄を表示する", async () => {
  showChannel({ joined: true, readOnly: false });
  expect(
    await screen.findByRole("textbox", { name: "メッセージ" }),
  ).toBeDefined();
  expect(screen.queryByText(DEPARTMENT_NOTICE)).toBeNull();
});

it("#154 AC-1 A-12（U-7）: 未参加で readOnly なら『参加する』を案内に置き換える", async () => {
  showChannel({ joined: false, readOnly: true });
  await screen.findByText(BODY);
  expect(screen.getAllByText(DEPARTMENT_NOTICE)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "参加する" })).toBeNull();
});

it.each([true, false])(
  "#154 AC-1（#499-a）: 部署が無効でもアーカイブ中の案内を優先する（参加中 %s）",
  async (joined) => {
    showChannel({ joined, readOnly: true, archived: true });
    await screen.findByText(BODY);
    expect(screen.getAllByText(ARCHIVED_NOTICE)).toHaveLength(1);
    expect(screen.queryByText(DEPARTMENT_NOTICE)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
    expect(screen.queryByRole("button", { name: "参加する" })).toBeNull();
  },
);
