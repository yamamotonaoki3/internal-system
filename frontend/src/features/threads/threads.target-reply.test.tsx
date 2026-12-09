import { act, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { useSearchParams } from "react-router";
import { beforeEach, expect, it } from "vitest";
import { apiClient } from "../../services/api-client";
import { message, reply } from "../../test/message-handlers";
import { server } from "../../test/server";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import {
  renderInApp,
  renderPane,
  respondSelf,
} from "../../test/thread-harness";
import { ThreadPane, useThreadParam } from "./index";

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

it.each([
  {
    name: "末尾まで探して見つからない",
    older: () => page([middle], null),
    text: "対象の返信は見つかりませんでした",
  },
  {
    name: "カーソルが進まない",
    older: () => page([middle], firstCursor),
    text: "対象の返信を表示できませんでした",
  },
  {
    name: "取得が失敗する",
    older: () => HttpResponse.json({}, { status: 500 }),
    text: "対象の返信を表示できませんでした",
  },
])(
  "#482 AC-1: $name ときは結果を知らせて見出しのフォーカスを保つ",
  async ({ older, text }) => {
    server.use(
      http.get(endpoint, ({ request }) =>
        new URL(request.url).searchParams.has("cursor")
          ? older()
          : page([latest], firstCursor),
      ),
    );
    renderPane(parent.id, { path: `${path}&reply=${target.id}` });
    expect(await screen.findByText(new RegExp(text))).toBeDefined();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "スレッド" }),
    );
    expect(screen.queryByText("対象の返信を探しています")).toBeNull();
  },
);

function ReplyRouteControls() {
  const [params, setParams] = useSearchParams();
  const { open } = useThreadParam();
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.set("reply", middle.id);
          setParams(next);
        }}
      >
        返信を指定し直す
      </button>
      <button type="button" onClick={() => open(latest.id)}>
        別のスレッドを開く
      </button>
      <ThreadPane parentMessageId={parent.id} />
    </>
  );
}

it("#482 AC-1: 同じ親で返信先を指定し直すと前の取得は後着しても表示やフォーカスを変えない", async () => {
  const started = gate();
  const held = gate();
  const returned = gate();
  let olderReads = 0;
  let previousSignal: { aborted: boolean } | undefined;
  const interceptor = apiClient.interceptors.request.use((config) => {
    if (
      config.url?.endsWith(`/messages/${parent.id}/replies`) &&
      config.params?.cursor === firstCursor &&
      previousSignal === undefined
    )
      previousSignal = config.signal;
    return config;
  });
  server.use(
    http.get(endpoint, async ({ request }) => {
      if (!new URL(request.url).searchParams.has("cursor"))
        return page([latest], firstCursor);
      olderReads += 1;
      if (olderReads !== 1) return page([middle], null);
      started.resolve();
      await held.promise;
      returned.resolve();
      return page([target], null);
    }),
  );
  try {
    const { user } = renderInApp(<ReplyRouteControls />, {
      path: `${path}&reply=${target.id}`,
    });
    await started.promise;
    await user.click(screen.getByRole("button", { name: "返信を指定し直す" }));
    const row = (await screen.findByText(middle.body ?? "")).closest("li");
    expect(olderReads).toBe(2);
    expect(previousSignal?.aborted).toBe(true);
    expect(row?.getAttribute("aria-current")).toBe("true");
    row?.focus();
    await act(async () => {
      held.resolve();
      await returned.promise;
    });
    expect(screen.queryByText(target.body ?? "")).toBeNull();
    expect(row?.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(row);
  } finally {
    held.resolve();
    apiClient.interceptors.request.eject(interceptor);
  }
});

it.each(["別のスレッドを開く", "スレッドを閉じる"])(
  "#482 AC-1: %s と URL の返信指定を外す",
  async (action) => {
    server.use(http.get(endpoint, () => page([target], null)));
    const { user } = renderInApp(<ReplyRouteControls />, {
      path: `${path}&reply=${target.id}&keep=1`,
    });
    await screen.findByText(target.body ?? "");
    await user.click(screen.getByRole("button", { name: action }));
    const url = new URL(
      screen.getByTestId("url").textContent ?? "",
      "http://localhost",
    );
    expect(url.searchParams.get("keep")).toBe("1");
    expect(url.searchParams.has("reply")).toBe(false);
    expect(url.searchParams.get("thread")).toBe(
      action === "別のスレッドを開く" ? latest.id : null,
    );
  },
);
