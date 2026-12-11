import { act, screen } from "@testing-library/react";
import { http } from "msw";
import { expect, it } from "vitest";
import {
  apiErrorResponse,
  message,
  respondReplies,
} from "../../test/message-handlers";
import { server } from "../../test/server";
import { renderInApp, respondSelf } from "../../test/thread-harness";
import { messageKeys } from "../messages";
import { ThreadLayout } from "./components/ThreadLayout";

const PARENT = message(1, { body: "[UNIT_TEST] 部屋内の親" });

it.each([false, true])(
  "#505 C-240-5・7: 部屋内の拒否で親を隠し、案件のキャッシュは既存の資格判定に渡す（案件: %s）",
  async (caseRoom) => {
    respondSelf();
    respondReplies({
      parent: PARENT,
      joined: false,
      caseRoom,
      caseId: caseRoom ? "testuser_505_case" : null,
    });
    let allowed = true;
    server.use(
      http.get(`/api/messages/${PARENT.id}/replies`, () =>
        allowed
          ? undefined
          : apiErrorResponse(404, "NOT_FOUND", "[UNIT_TEST] 拒否"),
      ),
    );
    const path = `/channels/${PARENT.roomId}?thread=${PARENT.id}`;
    const { client } = renderInApp(
      <ThreadLayout roomId={PARENT.roomId}>
        <p>部屋を表示中</p>
      </ThreadLayout>,
      { path },
    );
    await screen.findByText(PARENT.body);
    const key = messageKeys.thread(PARENT.id);
    allowed = false;
    await act(async () => {
      await client.refetchQueries({ queryKey: key });
    });
    expect(await screen.findByText("スレッドが見つかりません")).toBeDefined();
    expect(screen.queryByText(PARENT.body)).toBeNull();
    expect(screen.getByTestId("url").textContent).toBe(path);
    if (caseRoom) expect(client.getQueryData(key)).toBeDefined();
    else expect(client.getQueryState(key)).toBeUndefined();
  },
);
