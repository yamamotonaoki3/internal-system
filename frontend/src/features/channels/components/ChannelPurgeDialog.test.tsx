// #499（C-240）：物理削除の確認の、送る前と送った後のふるまいを部品で確かめる。データは架空。
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEST_PASSWORD } from "../../../test/auth-handlers";
import {
  adminChannelId,
  deferred,
  respondChannelAdminSession,
  respondManageWrites,
} from "../../../test/channel-admin-handlers";
import { server } from "../../../test/server";
import { newClient, renderInApp } from "../../../test/thread-harness";
import { useSession } from "../../auth";
import { ChannelPurgeDialog } from "./ChannelPurgeDialog";

const ID = adminChannelId(499);
const NAME = "[E2E_TEST] 削除する部屋";
const TITLE = `チャンネル「${NAME}」を削除しますか`;

let opener: HTMLButtonElement;
beforeEach(() => {
  opener = document.createElement("button");
  opener.textContent = "開いたボタン";
  document.body.appendChild(opener);
});
afterEach(() => opener.remove());

type Watch = { failed: () => boolean; rowLost: () => boolean };
const spies = () => ({
  onClose: vi.fn(),
  onIneligible: vi.fn(),
  onForbidden: vi.fn(),
  onFailed: vi.fn(),
  onPurged: vi.fn(),
});

function Harness({
  calls,
  watch,
}: {
  calls: ReturnType<typeof spies>;
  watch?: Watch;
}) {
  // 実際の画面と同じように、再認証の時刻を持つセッションを読み込んでおく
  useSession();
  const [eligible, setEligible] = useState(true);
  const [open, setOpen] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        見出し
      </h2>
      <button onClick={() => setEligible(false)}>資格を失う</button>
      <button onClick={() => setEligible(true)}>資格が戻る</button>
      {open && (
        <ChannelPurgeDialog
          channelId={ID}
          channelName={NAME}
          version={4}
          opener={opener}
          focusFallback={heading}
          eligible={eligible}
          {...calls}
          onClose={() => {
            calls.onClose();
            setOpen(false);
          }}
          watchLoss={watch === undefined ? undefined : () => watch}
        />
      )}
    </>
  );
}

function setup(
  respond: () => Response | Promise<Response> = () =>
    HttpResponse.json({ id: ID, state: "deleting" }, { status: 202 }),
  watch?: Watch,
) {
  respondChannelAdminSession();
  respondManageWrites();
  const sent = { purges: 0 };
  server.use(
    http.post(`/api/admin/channels/${ID}/purge`, () => {
      sent.purges += 1;
      return respond();
    }),
  );
  const calls = spies();
  const view = renderInApp(<Harness calls={calls} watch={watch} />, {
    client: newClient(false),
  });
  return { ...view, calls, sent };
}

type User = ReturnType<typeof renderInApp>["user"];
async function send(user: User) {
  await user.type(
    screen.getByRole("textbox", { name: "理由" }),
    "[E2E_TEST] 理由",
  );
  await user.click(screen.getByRole("button", { name: "削除" }));
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
}

const failure = (status: number, code: string) => () =>
  HttpResponse.json({ code, message: "[E2E_TEST] 削除できません" }, { status });

it("#499 資格を渡さない呼び出しは、名前を出し、閉じる指示をしない", () => {
  respondChannelAdminSession();
  const calls = spies();
  renderInApp(
    <ChannelPurgeDialog
      channelId={ID}
      channelName={NAME}
      version={4}
      opener={opener}
      focusFallback={{ current: null }}
      {...calls}
    />,
    { client: newClient(false) },
  );
  expect(screen.getByRole("dialog", { name: TITLE })).toBeTruthy();
  expect(screen.queryByRole("status")).toBeNull();
  expect(calls.onIneligible).not.toHaveBeenCalled();
});

it("#499 送る前は Escape で閉じ、開いたボタンへフォーカスを戻す", () => {
  const { calls } = setup();
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(screen.getByRole("dialog"), cancel);
  expect(cancel.defaultPrevented).toBe(true);
  expect(calls.onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

it("#499 開いたボタンが無くなっていれば、見出しへフォーカスを移す", () => {
  setup();
  opener.remove();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "見出し" }),
  );
});

it("#499 理由の残りの文字数と入力の誤りを出し、誤りのあるときは送らない", async () => {
  const { user, sent } = setup();
  const reason = screen.getByRole("textbox", { name: "理由" });
  expect(screen.getByText(/残り500文字/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "削除" }));
  expect(await screen.findByText("削除の理由を入力してください")).toBeTruthy();
  await user.type(reason, "abc");
  expect(screen.getByText(/残り497文字/)).toBeTruthy();
  fireEvent.change(reason, { target: { value: "a".repeat(501) } });
  await user.click(screen.getByRole("button", { name: "削除" }));
  expect(
    await screen.findByText("理由は500文字以内で入力してください"),
  ).toBeTruthy();
  expect(screen.getByText(/残り0文字/)).toBeTruthy();
  expect(sent.purges).toBe(0);
});

it.each([
  { name: "見張りなし", watch: undefined, lost: false },
  {
    name: "失敗も消失もない",
    watch: { failed: () => false, rowLost: () => false },
    lost: false,
  },
  {
    name: "受け付けの時点で行が消えている",
    watch: { failed: () => false, rowLost: () => true },
    lost: true,
  },
  {
    name: "一覧が失敗している",
    watch: { failed: () => true, rowLost: () => false },
    lost: true,
  },
])(
  "#499 C-240: 202 の結果は、$name なら lost=$lost",
  async ({ watch, lost }) => {
    const { user, calls } = setup(undefined, watch);
    await send(user);
    await waitFor(() => expect(calls.onPurged).toHaveBeenCalledWith(lost));
  },
);

it("#499 C-240: 受け付けの後で取り直しの失敗が分かったら lost にする", async () => {
  let checks = 0;
  const { user, calls } = setup(undefined, {
    failed: () => ++checks > 1,
    rowLost: () => false,
  });
  await send(user);
  await waitFor(() => expect(calls.onPurged).toHaveBeenCalledWith(true));
});

it("#499 C-240: 送った後に資格を失ったら名前と入力を外して待ち、戻っても出さず、閉じる指示もしない", async () => {
  const held = deferred();
  const { user, calls, sent } = setup(async () => {
    await held.promise;
    return HttpResponse.json({ id: ID, state: "deleting" }, { status: 202 });
  });
  await send(user);
  await waitFor(() => expect(sent.purges).toBe(1));
  await user.click(screen.getByRole("button", { name: "資格を失う" }));
  const waiting = screen.getByRole("dialog", { name: "チャンネルの削除" });
  expect(waiting.outerHTML).not.toContain(NAME);
  expect(screen.queryByRole("textbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "資格が戻る" }));
  expect(waiting.outerHTML).not.toContain(NAME);
  const cancel = new Event("cancel", { cancelable: true });
  fireEvent(waiting, cancel);
  expect(calls.onClose).not.toHaveBeenCalled();
  expect(calls.onIneligible).not.toHaveBeenCalled();
  await act(async () => {
    held.release();
  });
  await waitFor(() => expect(calls.onPurged).toHaveBeenCalledWith(true));
});

it.each([
  { status: 500, code: "INTERNAL_ERROR", called: "onFailed" as const },
  { status: 403, code: "FORBIDDEN", called: "onForbidden" as const },
])(
  "#499 C-240: 名前を外した後の $status は、確認に出さず呼び出し元へ知らせる",
  async ({ status, code, called }) => {
    const held = deferred();
    const { user, calls, sent } = setup(async () => {
      await held.promise;
      return failure(status, code)();
    });
    await send(user);
    await waitFor(() => expect(sent.purges).toBe(1));
    await user.click(screen.getByRole("button", { name: "資格を失う" }));
    await act(async () => {
      held.release();
    });
    await waitFor(() => expect(calls[called]).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(calls.onPurged).not.toHaveBeenCalled();
  },
);

it("#499 C-240: 失敗を確認に出した後は、資格を失えば閉じる指示を出し、再び送れば失敗の文を消す", async () => {
  let fail = true;
  const held = deferred();
  const { user, calls } = setup(async () => {
    if (fail) return failure(500, "INTERNAL_ERROR")();
    await held.promise;
    return HttpResponse.json({ id: ID, state: "deleting" }, { status: 202 });
  });
  await send(user);
  expect((await screen.findByRole("alert")).textContent).toContain(
    "削除できません",
  );
  expect(calls.onFailed).not.toHaveBeenCalled();
  fail = false;
  await user.click(screen.getByRole("button", { name: "削除" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  held.release();
  await waitFor(() => expect(calls.onPurged).toHaveBeenCalledWith(false));
  await user.click(screen.getByRole("button", { name: "資格を失う" }));
  expect(calls.onIneligible).not.toHaveBeenCalled();
});

it("#499 C-240: 失敗の後に資格を失ったら、閉じる指示を出す", async () => {
  const { user, calls } = setup(failure(500, "INTERNAL_ERROR"));
  await send(user);
  await screen.findByRole("alert");
  await user.click(screen.getByRole("button", { name: "資格を失う" }));
  expect(calls.onIneligible).toHaveBeenCalled();
});

it("#499 C-240: 送る前に再認証をやめたときは、行が消えていても削除の失敗として知らせない", async () => {
  const { user, calls, sent } = setup(undefined, {
    failed: () => false,
    rowLost: () => true,
  });
  await user.type(
    screen.getByRole("textbox", { name: "理由" }),
    "[E2E_TEST] 理由",
  );
  await user.click(screen.getByRole("button", { name: "削除" }));
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.click(within(reauth).getByRole("button", { name: "キャンセル" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
  );
  expect(calls.onFailed).not.toHaveBeenCalled();
  expect(sent.purges).toBe(0);
});

it("#499 C-240: 画面の資格が届く前でも、見張りが失敗か消失を示せば呼び出し元へ失敗を知らせる", async () => {
  for (const watch of [
    { failed: () => true, rowLost: () => false },
    { failed: () => false, rowLost: () => true },
  ]) {
    const { user, calls, unmount } = setup(
      failure(500, "INTERNAL_ERROR"),
      watch,
    );
    await send(user);
    await waitFor(() => expect(calls.onFailed).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    unmount();
  }
});
