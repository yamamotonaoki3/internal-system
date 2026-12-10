import { act, fireEvent, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { dmDetail, respondDms } from "../../test/dm-handlers";
import {
  apiErrorResponse,
  message,
  respondMessages,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { renderInApp } from "../../test/thread-harness";
import { DmView } from "./components/DmView";

const detail = dmDetail(1);
const body = "[UNIT_TEST_505]受け取った DM";
const input = () => screen.getByRole("textbox", { name: "メッセージ" });

function showDm() {
  return renderInApp(<DmView roomId={detail.roomId} />, {
    path: `/dms/${detail.roomId}`,
  });
}

it("#505 C-240-2: S-06 のメッセージ取得の失敗では本文を隠し、相手と入力欄を残す", async () => {
  respondDms({ details: [detail] });
  respondMessages([message(1, { roomId: detail.roomId, body })]);
  const { client } = showDm();
  await screen.findByText(body);
  const composer = input();
  fireEvent.change(composer, { target: { value: "[UNIT_TEST_505]下書き" } });
  server.use(
    http.get("/api/rooms/:roomId/messages", () =>
      apiErrorResponse(500, "INTERNAL"),
    ),
  );
  await act(() =>
    client.refetchQueries({
      queryKey: ["messages", "room", detail.roomId],
      exact: true,
    }),
  );
  await screen.findByRole("button", { name: "もう一度読み込む" });
  expect(screen.queryByText(body)).toBeNull();
  expect(screen.getByRole("heading", { name: /テスト相手001/ })).toBeTruthy();
  expect(input()).toBe(composer);
  expect(composer).toHaveProperty("value", "[UNIT_TEST_505]下書き");
});

it.each([500, 404])(
  "#505 C-240-2: S-06 の初回取得に失敗した場合は一時的な失敗だけ取り直せる（%s）",
  async (status) => {
    respondMessages([message(1, { roomId: detail.roomId, body })]);
    let recovery = false;
    server.use(
      http.get("/api/dms/:roomId", () =>
        recovery
          ? HttpResponse.json(detail)
          : apiErrorResponse(status, "TEST_ERROR"),
      ),
    );
    const { user } = showDm();
    if (status === 404) {
      await screen.findByText("この DM は見つかりません");
      expect(
        screen.queryByRole("button", { name: "もう一度読み込む" }),
      ).toBeNull();
      return;
    }
    expect((await screen.findByRole("alert")).textContent).toContain(
      "DM を読み込めませんでした。",
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    recovery = true;
    await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    await screen.findByText(body);
    expect(screen.getByRole("heading", { name: /テスト相手001/ })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
