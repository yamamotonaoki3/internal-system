import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useSearchParams } from "react-router";
import { beforeEach, expect, it } from "vitest";
import { message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import {
  renderInApp,
  renderPane,
  respondSelf,
} from "../../test/thread-harness";
import { ThreadPane } from "./index";

const parent = message(482, { replyCount: 3 });
const latest = reply(parent, 3, { body: "[UNIT_TEST_482] 最新の返信" });
const middle = reply(parent, 2, { body: "[UNIT_TEST_482] 途中の返信" });
const target = reply(parent, 1, { body: "[UNIT_TEST_482] 対象の返信" });
const firstCursor = "first-page";
const secondCursor = "second-page";

const page = (items: (typeof target)[], nextCursor: string | null) =>
  HttpResponse.json({
    parent,
    items,
    nextCursor,
    hasMore: false,
    joined: false,
    roomWritable: false,
    caseRoom: false,
    caseId: null,
    replyBlockedReason: "not_joined",
  });

const endpoint = `/api/messages/${parent.id}/replies`;
const path = `/channels/${parent.roomId}?thread=${parent.id}`;

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(() => {
  respondSelf();
  respondThreadReadOnly();
});

it.each([
  { label: "見出しのフォーカスを返信の行へ移す", focusHeading: true },
  {
    label: "利用者が閉じるボタンに移したフォーカスを保つ",
    focusHeading: false,
  },
])("#482 AC-1: 返信が見つかったら$label", async ({ focusHeading }) => {
  const started = gate();
  const held = gate();
  server.use(
    http.get(endpoint, async ({ request }) => {
      if (!new URL(request.url).searchParams.has("cursor"))
        return page([latest], firstCursor);
      started.resolve();
      await held.promise;
      return page([target], null);
    }),
  );
  const { user } = renderPane(parent.id, {
    path: `${path}&reply=${target.id}`,
  });
  const heading = screen.getByRole("heading", { name: "スレッド" });
  const close = screen.getByRole("button", { name: "スレッドを閉じる" });
  expect(document.activeElement).toBe(heading);
  try {
    expect(await screen.findByText("対象の返信を探しています")).toBeDefined();
    await started.promise;
    await user.tab();
    expect(document.activeElement).toBe(close);
    if (focusHeading) heading.focus();
  } finally {
    held.resolve();
  }
  const row = (await screen.findByText(target.body ?? "")).closest("li");
  expect(row?.getAttribute("aria-current")).toBe("true");
  await waitFor(() =>
    expect(document.activeElement).toBe(focusHeading ? row : close),
  );
});

function ReplyNavigation() {
  const [params, setParams] = useSearchParams();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.set("reply", target.id);
          setParams(next);
        }}
      >
        対象の返信を指定する
      </button>
      <ThreadPane parentMessageId={parent.id} />
    </>
  );
}

it("#482 AC-1: 先に始めた手動取得がカーソルを進めても対象の探索を続ける", async () => {
  const manualStarted = gate();
  const autoStarted = gate();
  const manual = gate();
  const auto = gate();
  let reads = 0;
  server.use(
    http.get(endpoint, async ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      if (cursor === null) return page([latest], firstCursor);
      if (cursor === secondCursor) return page([target], null);
      reads += 1;
      if (reads === 1) {
        manualStarted.resolve();
        await manual.promise;
      } else {
        autoStarted.resolve();
        await auto.promise;
      }
      return page([middle], secondCursor);
    }),
  );
  const { user } = renderInApp(<ReplyNavigation />, { path });
  try {
    await user.click(
      await screen.findByRole("button", { name: "以前の返信を表示" }),
    );
    await manualStarted.promise;
    await user.click(
      screen.getByRole("button", { name: "対象の返信を指定する" }),
    );
    await waitFor(() => expect(reads).toBe(2));
    await autoStarted.promise;
    manual.resolve();
    expect(await screen.findByText(middle.body ?? "")).toBeDefined();
    auto.resolve();
    const row = (await screen.findByText(target.body ?? "")).closest("li");
    expect(row?.getAttribute("aria-current")).toBe("true");
  } finally {
    manual.resolve();
    auto.resolve();
  }
});
