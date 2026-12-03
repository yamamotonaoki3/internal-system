import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { expect, it, vi } from "vitest";
import {
  PERSONAL_ITEMS,
  deferredPersonalResponse,
  personalId,
} from "../../test/personal-space-handlers";
import { server } from "../../test/server";
import { RegisterToPersonalSpaceButton } from "./components/RegisterToPersonalSpaceButton";

it.each([
  [201, "登録しました"],
  [200, "登録済みです"],
  [404, "登録できません（見つからないか、閲覧できません）"],
] as const)(
  "#420 2-8 AC-1・AC-7: 登録先が %s を返したときの案内を表示する",
  async (status, text) => {
    const response = deferredPersonalResponse();
    let sent = 0;
    const targetId = personalId(28);
    server.use(
      http.post(PERSONAL_ITEMS, async ({ request }) => {
        expect(await request.json()).toEqual({
          targetType: "channel",
          targetId,
        });
        sent++;
        return response.promise;
      }),
    );
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <RegisterToPersonalSpaceButton
          targetType="channel"
          targetId={targetId}
          targetLabel="チャンネル「テスト対象」"
        />
      </QueryClientProvider>,
    );
    const button = screen.getByRole("button", {
      name: "チャンネル「テスト対象」を整理スペースに登録",
    });
    expect(button.hasAttribute("aria-pressed")).toBe(false);
    expect(sent).toBe(0);
    await user.click(button);
    await waitFor(() => expect(sent).toBe(1));
    expect(button.matches(":disabled")).toBe(true);
    response.release(
      status === 404
        ? HttpResponse.json(
            { code: "NOT_FOUND", message: "見つかりません" },
            { status },
          )
        : HttpResponse.json(
            {
              itemId: personalId(29),
              targetType: "channel",
              targetId,
              folderId: null,
              alreadyRegistered: status === 200,
            },
            { status },
          ),
    );
    expect(
      (await screen.findByRole(status === 404 ? "alert" : "status"))
        .textContent,
    ).toContain(text);
    if (status === 404) expect(invalidate).not.toHaveBeenCalled();
    else
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ["personal-space"] });
  },
);
