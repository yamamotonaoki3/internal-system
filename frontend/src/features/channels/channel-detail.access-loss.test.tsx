import { act, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { message, respondMessages } from "../../test/message-handlers";
import { server } from "../../test/server";
import { renderInApp, respondSelf } from "../../test/thread-harness";
import { channelKeys } from "./api/query-keys";
import { ChannelDetailView } from "./index";

const POST = message(1, { body: "[UNIT_TEST] チャンネルの投稿" });
const ROOM = POST.roomId;
const DETAIL = {
  id: ROOM,
  roomId: ROOM,
  name: "[UNIT_TEST] チャンネル",
  description: "",
  visibility: "public",
  departmentId: null,
  isCaseChannel: false,
  moderation: null,
  caseId: null,
  version: 1,
  readOnly: false,
  joined: true,
  canPost: true,
  manage: { canRename: false, canEditDescription: false, canArchive: false },
  members: [],
  memberCount: 0,
};

it.each([true, false])(
  "#505 C-240-2: 詳細の500は読み込み直せる。表示中なら一覧と入力欄を保つ（既読込: %s）",
  async (loaded) => {
    respondSelf();
    respondMessages([POST]);
    let available = loaded;
    server.use(
      http.get(`/api/channels/${ROOM}`, () =>
        available
          ? HttpResponse.json(DETAIL)
          : HttpResponse.json(
              { code: "TEST_ERROR", message: "[UNIT_TEST] 読み込み失敗" },
              { status: 500 },
            ),
      ),
    );
    const { client, user } = renderInApp(
      <ChannelDetailView channelId={ROOM} />,
      { path: `/channels/${ROOM}` },
    );
    const input = loaded
      ? await screen.findByRole("textbox", { name: "メッセージ" })
      : null;
    if (loaded) {
      await screen.findByText(POST.body);
      available = false;
      await act(async () => {
        await client.refetchQueries({ queryKey: channelKeys.detail(ROOM) });
      });
    }
    expect((await screen.findByRole("alert")).textContent).toContain(
      "チャンネルの情報を読み込めませんでした",
    );
    if (input !== null) {
      expect(screen.getByRole("textbox", { name: "メッセージ" })).toBe(input);
      expect(screen.getByText(POST.body)).toBeDefined();
      expect(screen.getByRole("heading", { name: DETAIL.name })).toBeDefined();
    }
    available = true;
    await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    expect(await screen.findByText(POST.body)).toBeDefined();
    expect(
      screen.queryByText(/チャンネルの情報を読み込めませんでした/),
    ).toBeNull();
  },
);
