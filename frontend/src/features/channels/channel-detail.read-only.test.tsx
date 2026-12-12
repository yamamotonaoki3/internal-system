import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { expect, it, vi } from "vitest";
import { message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import { SELF, renderInApp, respondSelf } from "../../test/thread-harness";
import { channelKeys } from "./api/query-keys";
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
  const state = { readOnly, canPost: joined };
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
        ...state,
        archived,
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
  const { user, client } = renderInApp(<ChannelDetailView channelId={ROOM} />, {
    path: `/channels/${ROOM}`,
  });
  return {
    user,
    client,
    disableDepartment() {
      state.readOnly = true;
      state.canPost = false;
    },
  };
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

it.each([
  [403, "FORBIDDEN"],
  [404, "NOT_FOUND"],
] as const)(
  "#154 AC-1（コードレビュー1回目 2）: 投稿が %i なら従来のエラーを表示し、詳細を取り直さない",
  async (status, code) => {
    const { user, client } = showChannel({
      joined: true,
      readOnly: false,
    });
    const errorText = "[UNIT_TEST] 投稿を受け付けられません";
    server.use(
      http.post(`/api/rooms/${ROOM}/messages`, () =>
        HttpResponse.json({ code, message: errorText }, { status }),
      ),
    );
    await screen.findByText(BODY);
    await user.type(
      screen.getByRole("textbox", { name: "メッセージ" }),
      "[UNIT_TEST] 送信前の本文",
    );
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await user.click(screen.getByRole("button", { name: "送信" }));
    expect(await screen.findByText(errorText)).toBeDefined();
    expect(
      invalidate.mock.calls.filter(
        ([filters]) =>
          filters?.queryKey === undefined ||
          filters.queryKey[0] === channelKeys.all[0],
      ),
    ).toHaveLength(0);
  },
);

it.each([
  ["投稿", `/api/rooms/${ROOM}/messages`, "投稿"],
  ["投稿用の添付", `/api/rooms/${ROOM}/attachments`, "添付"],
  ["参加", `/api/channels/${ROOM}/join`, "参加"],
] as const)(
  "#154 AC-1（C-240、コードレビュー1回目 2）: 開いたまま部署が無効になり%sが409なら、再取得して操作の位置に読み取り専用の案内が出る",
  async (operation, writePath, action) => {
    const { user, disableDepartment } = showChannel({
      joined: operation !== "参加",
      readOnly: false,
    });
    let attempts = 0;
    server.use(
      http.post(writePath, () => {
        attempts += 1;
        disableDepartment();
        return HttpResponse.json(
          {
            code: "CONFLICT",
            message: `部署が無効になっているため、${action}できません`,
          },
          { status: 409 },
        );
      }),
    );
    await screen.findByText(BODY);
    if (operation === "参加") {
      await user.click(screen.getByRole("button", { name: "参加する" }));
    } else {
      await user.type(
        screen.getByRole("textbox", { name: "メッセージ" }),
        "[UNIT_TEST] 送信前の本文",
      );
      if (operation === "投稿用の添付")
        await user.upload(
          screen.getByLabelText("ファイルを添付"),
          new File(["[UNIT_TEST] 添付"], "test154a.txt", {
            type: "text/plain",
          }),
        );
      await user.click(screen.getByRole("button", { name: "送信" }));
    }
    expect(await screen.findByText(DEPARTMENT_NOTICE)).toBeDefined();
    expect(screen.getByText(BODY)).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "メッセージ" })).toBeNull();
    expect(screen.queryByRole("button", { name: "参加する" })).toBeNull();
    expect(screen.getByTestId("url").textContent).toBe(`/channels/${ROOM}`);
    expect(attempts).toBe(1);
  },
);
