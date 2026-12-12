import { screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { message, reply, respondReplies } from "../../test/message-handlers";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf } from "../../test/thread-harness";
import { ThreadLayout } from "./components/ThreadLayout";

it("#499 AC-2: DMのスレッドは markRead の指定がなくても既読にする", async () => {
  const parent = message(1);
  const child = reply(parent, 1, { body: "[E2E_TEST] #499 DMの返信" });
  respondSelf();
  respondReplies({ parent, replies: [child] });
  const read = respondThreadReadOnly();
  renderInApp(
    <ThreadLayout roomId={parent.roomId}>
      <p>DM</p>
    </ThreadLayout>,
    {
      path: `/dm/${parent.roomId}?thread=${parent.id}`,
    },
  );
  await screen.findByText("[E2E_TEST] #499 DMの返信");
  await waitFor(() =>
    expect(read).toEqual([
      { parentMessageId: parent.id, lastReadMessageId: child.id },
    ]),
  );
});
