// #355 T3：取り直しの失敗の知らせと、利用者による確認し直し。
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import {
  afterSessionRoundTrip355,
  deferred355,
  newSessionClient355,
  respondSession355,
} from "../../../test/session-refetch-harness";
import { SessionCheckFailureNotice } from "./SessionCheckFailureNotice";

const TEXT =
  "ログイン状態の確認に失敗しました。通信の状態を確かめて、もう一度お試しください。入力した内容は残っています。";
const clients: QueryClient[] = [];
const releases: (() => void)[] = [];

function renderNotice() {
  const client = newSessionClient355();
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <SessionCheckFailureNotice />
      <label>
        メモ
        <input />
      </label>
    </QueryClientProvider>,
  );
  return { client, user: userEvent.setup() };
}

async function refetch(client: QueryClient) {
  await act(async () => {
    await client.refetchQueries({ queryKey: ["auth", "session"] });
  });
}

async function failedNotice() {
  const world = respondSession355();
  const app = renderNotice();
  await waitFor(() =>
    expect(app.client.getQueryState(["auth", "session"])?.status).toBe(
      "success",
    ),
  );
  const input = screen.getByLabelText("メモ");
  await app.user.click(input);
  world.answer = "network";
  await refetch(app.client);
  await screen.findByText(TEXT);
  return { ...app, world, input };
}

afterEach(async () => {
  cleanup();
  for (const release of releases.splice(0)) release();
  for (const client of clients.splice(0)) {
    await client.cancelQueries();
    client.clear();
  }
});

describe("#355 T3 セッションの確認の失敗の知らせ", () => {
  it("#355 AC-2: 取得済みの後の取り直しが通信の失敗で終わると、role が status の知らせに、決めた文と「確認し直す」が出る", async () => {
    await failedNotice();
    const notice = screen.getByRole("status");
    expect(within(notice).getByText(TEXT)).toBeTruthy();
    expect(
      within(notice).getByRole("button", { name: "確認し直す" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("#355 AC-2: 知らせが出ても、フォーカスは入力欄のまま", async () => {
    const { input } = await failedNotice();
    expect(document.activeElement).toBe(input);
  });

  it("#355 AC-2:「確認し直す」を押すと、セッションを 1 回取り直す。取得中は押せない。成功すると、知らせが消える", async () => {
    const { client, world, user } = await failedNotice();
    const before = world.calls;
    const hold = deferred355();
    releases.push(hold.release);
    world.holds.push(hold.promise);
    world.answer = "success";
    const button = screen.getByRole<HTMLButtonElement>("button", {
      name: "確認し直す",
    });
    await user.click(button);
    await waitFor(() => {
      expect(world.calls).toBe(before + 1);
      expect(button.disabled).toBe(true);
    });
    await user.click(button);
    hold.release();
    await waitFor(() =>
      expect(client.getQueryState(["auth", "session"])?.fetchStatus).toBe(
        "idle",
      ),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(world.calls).toBe(before + 1);
    expect(client.getQueryState(["auth", "session"])?.status).toBe("success");
    expect(screen.queryByRole("button", { name: "確認し直す" })).toBeNull();
  });

  it("#355 AC-2: 取り直しがまた失敗しても、知らせは 1 つのまま", async () => {
    const { client, world, user } = await failedNotice();
    const before = world.calls;
    world.answer = 500;
    await user.click(screen.getByRole("button", { name: "確認し直す" }));
    await waitFor(() => {
      expect(world.calls).toBe(before + 1);
      expect(client.getQueryState(["auth", "session"])?.fetchStatus).toBe(
        "idle",
      );
    });
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "確認し直す" })
          .disabled,
      ).toBe(false),
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByText(TEXT)).toBeTruthy();
  });

  it.each([
    "成功",
    "取得済みのデータがない失敗",
    "取得済みの後の403",
    "取得済みの後の401",
  ])("#355 AC-3・AC-4: %s のときは、知らせを出さない", async (state) => {
    const world = respondSession355();
    if (state === "取得済みのデータがない失敗") world.answer = "network";
    const { client } = renderNotice();
    await waitFor(() =>
      expect(client.getQueryState(["auth", "session"])?.fetchStatus).toBe(
        "idle",
      ),
    );
    if (state === "取得済みの後の403" || state === "取得済みの後の401") {
      expect(client.getQueryState(["auth", "session"])?.status).toBe("success");
      world.answer = state === "取得済みの後の403" ? 403 : 401;
      await refetch(client);
    }
    await afterSessionRoundTrip355();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(TEXT)).toBeNull();
    expect(screen.queryByRole("button", { name: "確認し直す" })).toBeNull();
  });
});
