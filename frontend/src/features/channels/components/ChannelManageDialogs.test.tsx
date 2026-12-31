// #506（F-6・F-7）：アーカイブの確認と名前・説明の編集のダイアログ。
// どの失敗を「資格・対象の拒否」として呼び出し元に知らせるかと、閉じる・再認証の中止の境目を確かめる。API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CHANNEL_NAME_TAKEN_MESSAGE } from "../../../../../shared/channel-name-rules";
import { authKeys } from "../../auth";
import { ReauthProvider } from "../../auth/ReauthProvider";
import { SHELL_USER } from "../../../test/app-shell-harness";
import { server } from "../../../test/server";
import {
  adminChannel,
  deferred,
  respondManageWrites,
} from "../../../test/channel-admin-handlers";
import {
  cancelDialog,
  continueEditing,
  discardAndLeave,
  renderLeaveGuard,
} from "../../../test/leave-guard-harness";
import {
  type ArchiveComposerCount,
  type ArchiveComposerSubscribe,
  ChannelArchiveDialog,
} from "./ChannelArchiveDialog";
import { ChannelEditDialog } from "./ChannelEditDialog";
import { archiveChannelMutationKey } from "../hooks/useManageChannel";

const FAILURE = "[UNIT_TEST_506]失敗の文";
const channel = adminChannel(1);

const failure = (status: number, code: string, fields?: string[]) => () =>
  HttpResponse.json(
    { code, message: FAILURE, ...(fields ? { fields } : {}) },
    { status },
  );

function renderWithProviders(element: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  client.setQueryData(authKeys.session, {
    user: SHELL_USER,
    permissions: [],
    mustChangePassword: false,
    reauthenticatedAt: new Date().toISOString(),
  });
  const user = userEvent.setup();
  const wrap = (child: ReactNode) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReauthProvider>{child}</ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(wrap(element));
  const rerender = (next: ReactNode) => view.rerender(wrap(next));
  return { client, user, view, rerender };
}

function archive(
  options: {
    onForbidden?: () => void;
    abortSignal?: AbortSignal;
  } = {},
) {
  const onClose = vi.fn();
  const onArchived = vi.fn();
  const rendered = renderWithProviders(
    <ChannelArchiveDialog
      channelId={channel.id}
      channelName={channel.name}
      version={channel.version}
      onClose={onClose}
      onArchived={onArchived}
      {...options}
    />,
  );
  const confirm = () =>
    rendered.user.click(screen.getByRole("button", { name: "アーカイブ" }));
  return { ...rendered, onClose, onArchived, confirm };
}

describe("アーカイブの確認のダイアログ（#143 a-AC-2・#506 AC-3）", () => {
  it.each([
    ["403 FORBIDDEN", 403, "FORBIDDEN", 1],
    ["404", 404, "NOT_FOUND", 1],
    ["403 REAUTH_REQUIRED", 403, "REAUTH_REQUIRED", 0],
    ["409", 409, "CONFLICT", 0],
    ["500", 500, "INTERNAL", 0],
  ])(
    "#506 AC-3: %s のときに、拒否を知らせる回数が決まっている",
    async (_, status, code, times) => {
      respondManageWrites({ archive: failure(status, code) });
      const onForbidden = vi.fn();
      const { confirm } = archive({ onForbidden });
      await confirm();
      await screen.findByRole("alert");
      expect(onForbidden).toHaveBeenCalledTimes(times);
    },
  );

  it("#506 AC-3: 拒否の知らせ先が無くても、文を出して留まる", async () => {
    respondManageWrites({ archive: failure(403, "FORBIDDEN") });
    const { confirm, onClose } = archive();
    expect(screen.queryByRole("alert")).toBeNull();
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain(FAILURE);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("#143 a-AC-2（#506 で補強）: 理由は前後を除いて送り、空なら付けない", async () => {
    const sent = respondManageWrites();
    const first = archive();
    await first.confirm();
    await waitFor(() => expect(first.onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives[0].body).toEqual({ version: channel.version });
  });

  it("#143 a-AC-2（#506 で補強）: 長すぎる理由は送らず、直すと欄の文が消える", async () => {
    const sent = respondManageWrites();
    const { user, confirm, onArchived } = archive();
    const reason = screen.getByLabelText("理由（任意）");
    await user.click(reason);
    await user.paste("あ".repeat(501));
    await confirm();
    expect(reason.getAttribute("aria-invalid")).toBe("true");
    expect(sent.archives).toHaveLength(0);
    await user.clear(reason);
    await user.paste("  [E2E_TEST]理由  ");
    await confirm();
    expect(reason.getAttribute("aria-invalid")).not.toBe("true");
    await waitFor(() => expect(onArchived).toHaveBeenCalled());
    expect(sent.archives[0].body).toEqual({
      version: channel.version,
      reason: "[E2E_TEST]理由",
    });
  });

  it("#143 a-AC-6（#506 で補強）: 開くとモーダルにし、外れたら閉じる", () => {
    const show = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    const close = vi.spyOn(HTMLDialogElement.prototype, "close");
    const { view } = archive();
    expect(show).toHaveBeenCalled();
    view.unmount();
    expect(close).toHaveBeenCalled();
    show.mockRestore();
    close.mockRestore();
  });

  it("#143 a-AC-6（#506 で補強）: Esc は閉じる。送信中は閉じない", async () => {
    const gate = deferred();
    respondManageWrites({
      archive: async () => {
        await gate.promise;
        return failure(500, "INTERNAL")();
      },
    });
    const { confirm, onClose } = archive();
    const dialog = screen.getByRole("dialog");
    cancelDialog(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    await confirm();
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "キャンセル" })
          .disabled,
      ).toBe(true),
    );
    cancelDialog(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
    gate.release();
    await screen.findByRole("alert");
  });

  it("#506 AC-1: 画面の合図が止まっていれば、送らない", async () => {
    const sent = respondManageWrites();
    const controller = new AbortController();
    controller.abort();
    const { confirm } = archive({ abortSignal: controller.signal });
    await confirm();
    expect((await screen.findByRole("alert")).textContent).toContain("再認証");
    expect(sent.archives).toHaveLength(0);
  });
});

// #501（C-239 UC-1 の分かれ道）：書き込み中の人数を受け取る境界だけを模擬する。
// 人数の取得（在席の記録・API）はまだ画面に接続していないため、呼び出し元から渡す取得状態と人数だけで画面の動きを確かめる。
describe("アーカイブの確認の書き込み中の人数（#501 AC-2・本人回答 2026-12-24）", () => {
  const fresh = () => Date.now() + 60_000;

  /** 応答を保留する合図。試験が途中で失敗しても、終わりに解いて保留を次の試験に残さない（#501 PR #568 指摘7） */
  function heldUntilTestEnd() {
    const held = deferred();
    onTestFinished(() => held.release());
    return held;
  }

  type Target = { id: string; name: string; version: number };

  function archiveWithComposers(
    initial: ArchiveComposerCount,
    options: {
      abortSignal?: AbortSignal;
      subscribeComposers?: ArchiveComposerSubscribe;
      /** #501 C1-確認（T14）：人数の取得のやり直しを求める口。渡さなければ、やり直しのボタンを出さない */
      onRetryComposers?: () => void;
    } = {},
  ) {
    const onClose = vi.fn();
    const onArchived = vi.fn();
    let target: Target = channel;
    const element = (composers: ArchiveComposerCount | undefined) => (
      <ChannelArchiveDialog
        channelId={target.id}
        channelName={target.name}
        version={target.version}
        onClose={onClose}
        onArchived={onArchived}
        {...(composers === undefined ? {} : { composers })}
        {...options}
      />
    );
    const rendered = renderWithProviders(element(initial));
    const setComposers = (next: ArchiveComposerCount | undefined) =>
      rendered.rerender(element(next));
    // 同じ部品のまま、確認する対象のチャンネル自体を入れ替える
    const switchTo = (next: Target, composers: ArchiveComposerCount) => {
      target = next;
      rendered.rerender(element(composers));
    };
    const button = (name: string) => screen.queryByRole("button", { name });
    return { ...rendered, onClose, onArchived, setComposers, switchTo, button };
  }

  // 取得要求の番号（#501 差し戻し1回目で追記）。seq はその結果を返した要求、issuedSeq はその時点で最後に発行した要求。
  // 時刻だけでは同じミリ秒・逆順・待つ前に出した要求の遅着を区別できないため、境界に要求の順を足した
  let lastSeq = 0;
  const order = (issuedAhead = 0) => {
    lastSeq += 1;
    return { seq: lastSeq, issuedSeq: lastSeq + issuedAhead };
  };
  const success = (
    count: number,
    fetchedAt = fresh(),
    at: { seq: number; issuedSeq: number } = order(),
  ) =>
    ({
      channelId: channel.id,
      status: "success",
      count,
      fetchedAt,
      ...at,
    }) as const;
  const failed = (at: { seq: number; issuedSeq: number } = order()) =>
    ({
      channelId: channel.id,
      status: "error",
      fetchedAt: fresh(),
      ...at,
    }) as const;
  const staleReauth = (client: QueryClient) =>
    client.setQueryData(authKeys.session, {
      user: SHELL_USER,
      permissions: [],
      mustChangePassword: false,
      reauthenticatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
  const passReauth = async (user: ReturnType<typeof userEvent.setup>) => {
    const dialog = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(
      within(dialog).getByLabelText("パスワード"),
      "TestPass123!",
    );
    await user.click(within(dialog).getByRole("button", { name: "再認証" }));
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("#501 AC-2: 1人が書き込み中なら人数と「待つ」「そのまま進む」を出し、確定の「アーカイブ」は出さない", () => {
    const { button } = archiveWithComposers(success(1));
    expect(screen.getByRole("dialog").textContent).toContain("1人");
    expect(button("待つ")).not.toBeNull();
    expect(button("そのまま進む")).not.toBeNull();
    expect(button("アーカイブ")).toBeNull();
  });

  it("#501 本人回答1: 待つ → 取得失敗は0人と知らせない → 正常な0人で知らせ、手動の確定だけで1回送る", async () => {
    const sent = respondManageWrites();
    const { user, setComposers, button, onArchived } = archiveWithComposers(
      success(1),
    );
    await user.click(button("待つ")!);
    expect(button("待つ")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("待っています");

    setComposers({
      channelId: channel.id,
      status: "error",
      fetchedAt: fresh(),
      ...order(),
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "人数を確認できませんでした",
    );
    expect(screen.getByRole("dialog").textContent).not.toContain("0人");
    expect(button("アーカイブ")).toBeNull();

    setComposers(success(0));
    expect((await screen.findByRole("status")).textContent).toContain(
      "0人になりました",
    );
    expect(sent.archives).toHaveLength(0);

    await user.click(button("アーカイブ")!);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
    expect(sent.archives[0].body).toEqual({ version: channel.version });
  });

  it("#501 本人回答1: 0人の通知の後も、確定を押さなければ送らない", async () => {
    const sent = respondManageWrites();
    const { user, setComposers, button } = archiveWithComposers(success(2));
    expect(screen.getByRole("dialog").textContent).toContain("2人");
    await user.click(button("待つ")!);
    setComposers(success(0));
    await screen.findByRole("status");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sent.archives).toHaveLength(0);
    expect(sent.reauths).toBe(0);
  });

  it("#501 本人回答1: 待つより前に取った古い0人の結果では知らせない", async () => {
    // 1人の結果の時点で次の要求が出ていて（issuedSeq が1つ先）、その0人が待つの後に届く
    const first = success(1, fresh(), order(1));
    const { user, setComposers, button } = archiveWithComposers(first);
    await user.click(button("待つ")!);
    setComposers(
      success(0, Date.now() - 60_000, {
        seq: first.issuedSeq,
        issuedSeq: first.issuedSeq,
      }),
    );
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    expect(button("そのまま進む")).not.toBeNull();
  });

  it("#501 本人回答1: ほかのチャンネルの0人の結果では知らせない（対象の切り替え）", async () => {
    const { user, setComposers, button } = archiveWithComposers(success(1));
    await user.click(button("待つ")!);
    setComposers({
      channelId: adminChannel(2).id,
      status: "success",
      count: 0,
      fetchedAt: fresh(),
      ...order(),
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
  });

  it.each([
    [
      "取得中",
      { channelId: channel.id, status: "loading", issuedSeq: 1 } as const,
    ],
    [
      "取得失敗",
      {
        channelId: channel.id,
        status: "error",
        fetchedAt: Date.now(),
        seq: 1,
        issuedSeq: 1,
      } as const,
    ],
  ])(
    "#501 本人回答1: 最初が%sなら0人として扱わず、「待つ」「そのまま進む」を出す",
    (_, composers) => {
      const { button } = archiveWithComposers(composers);
      expect(screen.getByRole("dialog").textContent).not.toContain("0人");
      expect(button("アーカイブ")).toBeNull();
      expect(button("待つ")).not.toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
    },
  );

  it("#501 AC-2: 「そのまま進む」でも再認証を求め、取り消せば送らず、成功した後にだけ1回送る", async () => {
    const sent = respondManageWrites();
    const { user, client, button, onArchived } = archiveWithComposers(
      success(1),
    );
    client.setQueryData(authKeys.session, {
      user: SHELL_USER,
      permissions: [],
      mustChangePassword: false,
      reauthenticatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    await user.click(button("そのまま進む")!);
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(sent.archives).toHaveLength(0);
    await user.click(
      within(reauth).getByRole("button", { name: "キャンセル" }),
    );
    await screen.findByRole("alert");
    expect(sent.archives).toHaveLength(0);

    await user.click(button("そのまま進む")!);
    const again = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(within(again).getByLabelText("パスワード"), "TestPass123!");
    await user.click(within(again).getByRole("button", { name: "再認証" }));
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.reauths).toBe(1);
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 AC-2: 画面の資格を失っていれば「そのまま進む」でも送らない", async () => {
    const sent = respondManageWrites();
    const controller = new AbortController();
    controller.abort();
    const { user, button } = archiveWithComposers(success(1), {
      abortSignal: controller.signal,
    });
    await user.click(button("そのまま進む")!);
    expect((await screen.findByRole("alert")).textContent).toContain("再認証");
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 AC-2: 「そのまま進む」を続けて押しても1回だけ送る", async () => {
    const gate = heldUntilTestEnd();
    const sent = respondManageWrites({
      archive: async () => {
        await gate.promise;
        return HttpResponse.json({
          id: channel.id,
          version: 4,
          deletedAt: "2026-11-17T00:00:00.000Z",
        });
      },
    });
    const { user, button } = archiveWithComposers(success(1));
    await user.dblClick(button("そのまま進む")!);
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    await user.click(button("そのまま進む")!);
    gate.release();
    await waitFor(() =>
      expect(button("そのまま進む")?.hasAttribute("disabled")).toBe(false),
    );
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 AC-2: 待っている間にキャンセルすると閉じ、送らない", async () => {
    const sent = respondManageWrites();
    const { user, button, onClose } = archiveWithComposers(success(1));
    await user.click(button("待つ")!);
    expect(screen.getByRole("dialog").textContent).toContain("待っています");
    await user.click(button("キャンセル")!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sent.archives).toHaveLength(0);
  });

  // #501 差し戻し1回目（初回独立確認の指摘1・3・4、本人回答 2026-12-24 19時台）
  it.each([
    [
      "新しい1人",
      (seq: number) => success(1, fresh(), { seq, issuedSeq: seq }),
    ],
    ["新しい取得失敗", (seq: number) => failed({ seq, issuedSeq: seq })],
  ])(
    "#501 指摘1: 待つの後、%sを受けた後に遅れて届いた古い0人では知らせず、確定も出さない",
    async (_, newer) => {
      const sent = respondManageWrites();
      const { user, setComposers, button } = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      );
      await user.click(button("待つ")!);
      setComposers({ ...newer(3), issuedSeq: 3 });
      // 要求2（待つの後に出した）が要求3より後に届く。時刻は同じミリ秒
      setComposers(success(0, fresh(), { seq: 2, issuedSeq: 3 }));
      expect(screen.queryByRole("status")).toBeNull();
      expect(button("アーカイブ")).toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
      await flush();
      expect(sent.archives).toHaveLength(0);
    },
  );

  it("#501 指摘1: 同じ時刻の結果どうしでも、新しい要求の1人を古い要求の0人で置き換えない", async () => {
    const at = fresh();
    const { user, setComposers, button } = archiveWithComposers(
      success(1, at, { seq: 1, issuedSeq: 1 }),
    );
    await user.click(button("待つ")!);
    setComposers(success(1, at, { seq: 3, issuedSeq: 3 }));
    setComposers(success(0, at, { seq: 2, issuedSeq: 3 }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain("1人");
  });

  it("#501 指摘1: 待つより前に出した要求の0人が待つの後に届いても知らせない", async () => {
    const { user, setComposers, button } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 2 }),
    );
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    // 待つの後に出した要求の0人なら知らせる
    setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "0人になりました",
    );
  });

  it("#501 指摘1: 0人 → 再入力 → 取得中 → 失敗 → 最新の0人の順に、通知を取り下げ、最新の正常な0人でだけ戻す", async () => {
    const sent = respondManageWrites();
    const { user, setComposers, button, onArchived } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    setComposers({ channelId: channel.id, status: "loading", issuedSeq: 4 });
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    setComposers(failed({ seq: 4, issuedSeq: 4 }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    expect(screen.getByRole("dialog").textContent).toContain(
      "人数を確認できませんでした",
    );
    setComposers(success(0, fresh(), { seq: 5, issuedSeq: 5 }));
    expect((await screen.findByRole("status")).textContent).toContain(
      "0人になりました",
    );
    expect(sent.archives).toHaveLength(0);
    await user.click(button("アーカイブ")!);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 指摘2: 待っている間に人数の情報が渡されなくなっても、通常の確定に戻さない", async () => {
    const sent = respondManageWrites();
    const { user, setComposers, button } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    await user.click(button("待つ")!);
    setComposers(undefined);
    expect(button("アーカイブ")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("そのまま進む")).not.toBeNull();
    await flush();
    expect(sent.archives).toHaveLength(0);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
  });

  it.each([
    [
      "取得中",
      {
        channelId: channel.id,
        status: "loading",
        issuedSeq: 3,
      } as ArchiveComposerCount,
    ],
    ["情報の欠落", undefined],
    [
      "より新しい要求の発行済み",
      {
        channelId: channel.id,
        status: "success",
        count: 0,
        fetchedAt: Date.now(),
        seq: 2,
        issuedSeq: 3,
      } as ArchiveComposerCount,
    ],
  ])(
    "#501 指摘2（統括の追加条件）: 正常な0人の通知の直後に%sになったら、直前の0人で知らせ続けず確定も出さない",
    async (_, after) => {
      const sent = respondManageWrites();
      const { user, setComposers, button } = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      );
      await user.click(button("待つ")!);
      setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
      await screen.findByRole("status");
      setComposers(after);
      expect(screen.queryByRole("status")).toBeNull();
      expect(button("アーカイブ")).toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
      await flush();
      expect(sent.archives).toHaveLength(0);
      // 最新の要求の正常な0人で、改めて知らせる
      setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
      expect((await screen.findByRole("status")).textContent).toContain(
        "0人になりました",
      );
    },
  );

  it("#501 指摘3: 対象のチャンネル自体を切り替えると、前の待機・理由・版・遅い結果を引き継がない", async () => {
    const sent = respondManageWrites();
    const next = adminChannel(2, { version: 7 });
    const { user, setComposers, switchTo, button } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    await user.click(screen.getByLabelText("理由（任意）"));
    await user.paste("[E2E_TEST]前の理由");
    await user.click(button("待つ")!);
    switchTo(next, {
      channelId: next.id,
      status: "success",
      count: 1,
      fetchedAt: fresh(),
      seq: 1,
      issuedSeq: 1,
    });
    expect(screen.getByRole("dialog").textContent).toContain(next.name);
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("理由（任意）").value,
    ).toBe("");
    expect(button("待つ")).not.toBeNull();
    // 前のチャンネルの遅い0人は使わない
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("アーカイブ")).toBeNull();
    await user.click(button("そのまま進む")!);
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    expect(sent.archives[0]).toEqual({
      id: next.id,
      body: { version: 7 },
    });
  });

  it("#501 指摘3: 再認証の途中で対象を切り替えると、前の確定を止めて送らない", async () => {
    const sent = respondManageWrites();
    const next = adminChannel(2, { version: 7 });
    const { user, client, switchTo, button } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    staleReauth(client);
    await user.click(button("そのまま進む")!);
    await screen.findByRole("dialog", { name: "再認証" });
    switchTo(next, {
      channelId: next.id,
      status: "success",
      count: 1,
      fetchedAt: fresh(),
      seq: 1,
      issuedSeq: 1,
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    await flush();
    expect(sent.archives).toHaveLength(0);
    expect(button("待つ")).not.toBeNull();
  });

  async function confirmAfterZero(
    rendered: ReturnType<typeof archiveWithComposers>,
  ) {
    const { user, setComposers, button } = rendered;
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
    await user.click(button("アーカイブ")!);
  }

  it("#501 本人回答（再認証中の再入力）: 0人で押した確定の再認証中に入力が戻ったら、送らずに最新の人数と選択肢を出す", async () => {
    const sent = respondManageWrites();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { user, client, setComposers, button, onArchived } = rendered;
    staleReauth(client);
    await confirmAfterZero(rendered);
    await screen.findByRole("dialog", { name: "再認証" });
    setComposers(success(2, fresh(), { seq: 3, issuedSeq: 3 }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    expect(screen.getByRole("dialog").textContent).toContain("2人");
    expect(button("待つ")).not.toBeNull();
    expect(button("そのまま進む")).not.toBeNull();
    expect(button("アーカイブ")).toBeNull();
    // 再び0人になっても、古い確定は戻らない（待つを選び直していないので通知もしない）
    setComposers(success(0, fresh(), { seq: 4, issuedSeq: 4 }));
    await flush();
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(sent.archives).toHaveLength(0);
    expect(sent.reauths).toBe(0);
    // 待つを選び直したら、新しい0人の通知と手動の確定まで送らない
    setComposers(success(1, fresh(), { seq: 5, issuedSeq: 5 }));
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 6, issuedSeq: 6 }));
    await screen.findByRole("status");
    await flush();
    expect(sent.archives).toHaveLength(0);
    await user.click(button("アーカイブ")!);
    await passReauth(user);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 本人回答（再認証中の再入力）: 止めた後に改めて「そのまま進む」を選ぶと、再認証の後に1回だけ送る", async () => {
    const sent = respondManageWrites();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { user, client, setComposers, button, onArchived } = rendered;
    staleReauth(client);
    await confirmAfterZero(rendered);
    await screen.findByRole("dialog", { name: "再認証" });
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    await user.click(button("そのまま進む")!);
    await passReauth(user);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.reauths).toBe(1);
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 本人回答（再認証中の再入力）: パスワードを送った後に入力が戻ると、遅れて再認証が成功しても送らない", async () => {
    const sent = respondManageWrites();
    const gate = heldUntilTestEnd();
    server.use(
      http.post("/api/auth/reauthenticate", async () => {
        await gate.promise;
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { client, setComposers, button } = rendered;
    staleReauth(client);
    await confirmAfterZero(rendered);
    await passReauth(rendered.user);
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    gate.release();
    await flush();
    await flush();
    expect(sent.archives).toHaveLength(0);
    expect(button("待つ")).not.toBeNull();
  });

  it("#501 本人回答（再認証中の再入力）: 元から「そのまま進む」を選んだ確定は、再認証中に人数が増えても止めない", async () => {
    const sent = respondManageWrites();
    const { user, client, setComposers, button, onArchived } =
      archiveWithComposers(success(1, fresh(), { seq: 1, issuedSeq: 1 }));
    staleReauth(client);
    await user.click(button("そのまま進む")!);
    await screen.findByRole("dialog", { name: "再認証" });
    setComposers(success(2, fresh(), { seq: 2, issuedSeq: 2 }));
    await flush();
    expect(screen.queryByRole("dialog", { name: "再認証" })).not.toBeNull();
    await passReauth(user);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 指摘4: 待つの後に再認証の期限が切れていれば、0人の確定でも再認証を求め、取り消せば送らない", async () => {
    const sent = respondManageWrites();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { user, client, button, onArchived } = rendered;
    await user.click(button("待つ")!);
    staleReauth(client);
    rendered.setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
    await user.click(button("アーカイブ")!);
    const reauth = await screen.findByRole("dialog", { name: "再認証" });
    expect(sent.archives).toHaveLength(0);
    await user.click(
      within(reauth).getByRole("button", { name: "キャンセル" }),
    );
    await screen.findByRole("alert");
    expect(sent.archives).toHaveLength(0);
    await user.click(button("アーカイブ")!);
    await passReauth(user);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 指摘4: 0人の確定の再認証中に画面の資格を失うと送らない", async () => {
    const sent = respondManageWrites();
    const controller = new AbortController();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      { abortSignal: controller.signal },
    );
    staleReauth(rendered.client);
    await confirmAfterZero(rendered);
    await screen.findByRole("dialog", { name: "再認証" });
    controller.abort();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
    );
    await flush();
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 指摘4: 0人の通知の後の「アーカイブ」を続けて押しても1回だけ送る", async () => {
    const gate = heldUntilTestEnd();
    const sent = respondManageWrites({
      archive: async () => {
        await gate.promise;
        return HttpResponse.json({
          id: channel.id,
          version: 4,
          deletedAt: "2026-11-17T00:00:00.000Z",
        });
      },
    });
    const { user, setComposers, button } = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
    await user.dblClick(button("アーカイブ")!);
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    // 送った後に入力が戻っても、送った処理は取り消し扱いにしない
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    gate.release();
    await flush();
    expect(sent.archives).toHaveLength(1);
    expect(screen.queryByText(/止めました/)).toBeNull();
  });

  // #501 差し戻し2回目：再入力と再認証の順序を、差し替えた再認証の処理で到達・応答・完了まで直接数えて決める
  function gatedReauth() {
    const gate = heldUntilTestEnd();
    const arrived = heldUntilTestEnd();
    const responded = heldUntilTestEnd();
    const counts = { hits: 0, responses: 0 };
    server.use(
      http.post("/api/auth/reauthenticate", async () => {
        counts.hits += 1;
        arrived.release();
        await gate.promise;
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
    const onResponse = ({ request }: { request: Request }) => {
      if (!request.url.endsWith("/api/auth/reauthenticate")) return;
      counts.responses += 1;
      responded.release();
    };
    server.events.on("response:mocked", onResponse);
    // 途中で失敗しても、応答の監視を次の試験に残さない（PR #568 指摘7。通常の経路の dispose はそのまま）
    onTestFinished(() =>
      server.events.removeListener("response:mocked", onResponse),
    );
    return {
      counts,
      arrived: arrived.promise,
      responded: responded.promise,
      release: gate.release,
      dispose: () =>
        server.events.removeListener("response:mocked", onResponse),
    };
  }

  /** 次にアーカイブの処理（mutation）が成功・失敗で終わるのを待つ */
  function nextSettled(client: QueryClient) {
    return new Promise<"success" | "error">((resolve) => {
      const stop = client.getMutationCache().subscribe((event) => {
        if (event.type !== "updated") return;
        const { status } = event.mutation.state;
        if (status === "success" || status === "error") {
          stop();
          resolve(status);
        }
      });
    });
  }

  const awaitInAct = (promise: Promise<unknown>) =>
    act(async () => {
      await promise;
    });

  /** 待つ → 正常な0人（要求2）→「アーカイブ」→ 再認証のパスワードを送り、差し替えた再認証の処理への到達1件を待つ */
  async function zeroConfirmUntilReauthArrives(
    rendered: ReturnType<typeof archiveWithComposers>,
    reauth: ReturnType<typeof gatedReauth>,
  ) {
    const { user, client, setComposers, button } = rendered;
    staleReauth(client);
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
    await screen.findByRole("status");
    await user.click(button("アーカイブ")!);
    const dialog = await screen.findByRole("dialog", { name: "再認証" });
    await user.type(
      within(dialog).getByLabelText("パスワード"),
      "TestPass123!",
    );
    await user.click(within(dialog).getByRole("button", { name: "再認証" }));
    await awaitInAct(reauth.arrived);
    expect(reauth.counts.hits).toBe(1);
  }

  it("#501 差し戻し2（再入力が先）: 再認証の応答の前に再入力を受けたら、遅れた認証成功でも旧要求0件・完了0回。改めて「そのまま進む」で1件", async () => {
    const sent = respondManageWrites();
    const reauth = gatedReauth();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { client, setComposers, button, onArchived, user } = rendered;
    await zeroConfirmUntilReauthArrives(rendered, reauth);
    const settled = nextSettled(client);
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    expect(await settled).toBe("error");
    reauth.release();
    await awaitInAct(reauth.responded);
    expect(reauth.counts.responses).toBe(1);
    // 再び0人になっても旧操作は戻らない
    setComposers(success(0, fresh(), { seq: 4, issuedSeq: 4 }));
    expect(sent.archives).toHaveLength(0);
    expect(onArchived).toHaveBeenCalledTimes(0);
    expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
    reauth.dispose();

    setComposers(success(1, fresh(), { seq: 5, issuedSeq: 5 }));
    expect(screen.getByText(/アーカイブを止めました/)).not.toBeNull();
    await user.click(button("そのまま進む")!);
    await passReauth(user);
    await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
    expect(sent.archives).toHaveLength(1);
  });

  it("#501 差し戻し2（認証成功が先）: 送り始めた後に再入力を受けても、要求1件のまま取消表示なし、完了1回", async () => {
    const archiveArrived = heldUntilTestEnd();
    const archiveGate = heldUntilTestEnd();
    const sent = respondManageWrites({
      archive: async () => {
        archiveArrived.release();
        await archiveGate.promise;
        return HttpResponse.json({
          id: channel.id,
          version: 4,
          deletedAt: "2026-11-17T00:00:00.000Z",
        });
      },
    });
    const reauth = gatedReauth();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { client, setComposers, onArchived } = rendered;
    await zeroConfirmUntilReauthArrives(rendered, reauth);
    reauth.release();
    await awaitInAct(archiveArrived.promise);
    expect(sent.archives).toHaveLength(1);
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    const settled = nextSettled(client);
    archiveGate.release();
    expect(await settled).toBe("success");
    expect(sent.archives).toHaveLength(1);
    expect(onArchived).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/アーカイブを止めました/)).toBeNull();
    reauth.dispose();
  });

  it.each([
    ["認証の応答を解いてから同じ区切りで再入力", "release-first"],
    ["同じ区切りで再入力してから認証の応答を解く", "input-first"],
  ])(
    "#501 差し戻し2（近接）: %sしても、旧要求0件・完了0回",
    async (_, order) => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      );
      const { client, onArchived, button } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      const settled = nextSettled(client);
      act(() => {
        if (order === "release-first") reauth.release();
        rendered.setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
        if (order === "input-first") reauth.release();
      });
      expect(await settled).toBe("error");
      await awaitInAct(reauth.responded);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(button("待つ")).not.toBeNull();
      reauth.dispose();
    },
  );

  it("#501 差し戻し2（描画後の中止が届かない隙間）: 中止の合図が効かないまま認証が成功しても、送る直前に旧操作を失効させる。待ち直すと新しい0人と手動確定で1件", async () => {
    const sent = respondManageWrites();
    const reauth = gatedReauth();
    const rendered = archiveWithComposers(
      success(1, fresh(), { seq: 1, issuedSeq: 1 }),
    );
    const { client, setComposers, button, onArchived, user } = rendered;
    await zeroConfirmUntilReauthArrives(rendered, reauth);
    // 描画の反映から描画後の中止までの間に認証が成功した場合を、中止の合図を効かなくして固定する
    const abort = vi
      .spyOn(AbortController.prototype, "abort")
      .mockImplementation(() => undefined);
    // 途中で失敗しても、差し替えを次の試験に残さない（PR #568 指摘7。通常の経路の復元はそのまま）
    onTestFinished(() => abort.mockRestore());
    setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
    const settled = nextSettled(client);
    reauth.release();
    const status = await settled;
    abort.mockRestore();
    await awaitInAct(reauth.responded);
    expect(status).toBe("error");
    expect(sent.archives).toHaveLength(0);
    expect(onArchived).toHaveBeenCalledTimes(0);
    reauth.dispose();

    // 待ち直すと、新しい正常な0人を知らせ、手動の確定まで送らない
    await user.click(button("待つ")!);
    setComposers(success(0, fresh(), { seq: 4, issuedSeq: 4 }));
    await screen.findByRole("status");
    expect(sent.archives).toHaveLength(0);
    const done = nextSettled(client);
    await user.click(button("アーカイブ")!);
    expect(await done).toBe("success");
    expect(sent.archives).toHaveLength(1);
    expect(onArchived).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["欠落前に発行済みの古い要求の遅着", { seq: 2, issuedSeq: 3 }],
    ["欠落前と同じ要求の結果の再受信", { seq: 3, issuedSeq: 3 }],
  ])(
    "#501 差し戻し2（情報の欠落）: 0人（要求3）→ 欠落 → %sでは、通知も通常の確定も戻さない。新しい正常な0人だけで戻り、通知だけでは送らない",
    async (_, late) => {
      const sent = respondManageWrites();
      const { user, setComposers, button, onArchived } = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      );
      await user.click(button("待つ")!);
      setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
      await screen.findByRole("status");
      setComposers(undefined);
      expect(screen.queryByRole("status")).toBeNull();
      setComposers(success(0, fresh(), late));
      expect(screen.queryByRole("status")).toBeNull();
      expect(button("アーカイブ")).toBeNull();
      setComposers(success(0, fresh(), { seq: 4, issuedSeq: 4 }));
      expect((await screen.findByRole("status")).textContent).toContain(
        "0人になりました",
      );
      expect(sent.archives).toHaveLength(0);
      await user.click(button("アーカイブ")!);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
    },
  );

  it("#501（C-239）: 人数の取得につながっていなければ、これまでどおり「アーカイブ」で確定する", () => {
    renderWithProviders(
      <ChannelArchiveDialog
        channelId={channel.id}
        channelName={channel.name}
        version={channel.version}
        onClose={vi.fn()}
        onArchived={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "アーカイブ" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "待つ" })).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("#501（C-239・C-242）: 説明は、見られる人は引き続き読め、送れず、書きかけはコピーできると伝える", () => {
    archiveWithComposers(success(0));
    const text = screen.getByRole("dialog").textContent ?? "";
    expect(text).not.toContain("閲覧できなくなります");
    expect(text).toContain("引き続き読め");
    expect(text).toContain("送信はできません");
    expect(text).toContain("コピー");
  });

  // #501 C1-確認（PR-C 計画 4.3・T14。PR #568 の指摘5）：人数の取得のやり直し。取得の失敗のときだけ「もう一度読み込む」を出す。
  // 押すと onRetryComposers を1回呼ぶ。やり直しの取得中（発行済みの番号が、最後の結果より新しい間）は押せない。
  // 押しても、理由・待機の境界・止めた案内を消さない。取得中・失敗を0人として扱わない（既存の決まりのまま）
  describe("#501 C1-確認 T14 人数の取得のやり直し", () => {
    const RETRY = "もう一度読み込む";
    /** やり直しのボタン。無ければ、その場で失敗にする（押せないまま進まない） */
    const retryButton = () => screen.getByRole("button", { name: RETRY });
    const UNKNOWN = "書き込み中の人数を確認できませんでした";
    const loading = (issuedSeq: number) =>
      ({ channelId: channel.id, status: "loading", issuedSeq }) as const;
    const failedAt = (seq: number) => failed({ seq, issuedSeq: seq });
    const zeroAt = (seq: number) =>
      success(0, fresh(), { seq, issuedSeq: seq });

    it("#501 T14: 初回の取得中は「確認しています」だけで、やり直しのボタンも確定の「アーカイブ」も出さない", () => {
      const onRetryComposers = vi.fn();
      const { button } = archiveWithComposers(loading(1), {
        onRetryComposers,
      });
      expect(screen.getByRole("dialog").textContent).toContain(
        "書き込み中の人数を確認しています",
      );
      expect(button(RETRY)).toBeNull();
      expect(button("アーカイブ")).toBeNull();
    });

    it("#501 T14: 初回の取得の失敗では、確認できなかった文と「もう一度読み込む」を出す。押すとやり直しを1回求め、送らない", async () => {
      const sent = respondManageWrites();
      const onRetryComposers = vi.fn();
      const { user, button } = archiveWithComposers(failedAt(1), {
        onRetryComposers,
      });
      expect(screen.getByRole("alert").textContent).toContain(UNKNOWN);
      expect(button("アーカイブ")).toBeNull();
      expect(button("待つ")).not.toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
      await user.click(retryButton());
      expect(onRetryComposers).toHaveBeenCalledTimes(1);
      expect(sent.archives).toHaveLength(0);
      expect(sent.reauths).toBe(0);
    });

    it("#501 T14: やり直しの取得中は押せず、理由を消さない。新しい要求の0人が届けば、やり直しのボタンを消して通常の「アーカイブ」に戻る", async () => {
      const onRetryComposers = vi.fn();
      const { user, button, setComposers } = archiveWithComposers(failedAt(1), {
        onRetryComposers,
      });
      const reason = screen.getByLabelText("理由（任意）");
      await user.click(reason);
      await user.paste("[E2E_TEST]理由501");
      await user.click(retryButton());
      setComposers(loading(2));
      expect(retryButton()).toHaveProperty("disabled", true);
      await user.click(retryButton());
      expect(onRetryComposers).toHaveBeenCalledTimes(1);
      setComposers(zeroAt(2));
      await waitFor(() => expect(button(RETRY)).toBeNull());
      expect(button("アーカイブ")).not.toBeNull();
      expect(screen.queryByText(UNKNOWN)).toBeNull();
      expect((reason as HTMLTextAreaElement).value).toBe("[E2E_TEST]理由501");
    });

    it("#501 T14: やり直しがまた失敗すれば、もう一度押せる", async () => {
      const onRetryComposers = vi.fn();
      const { user, setComposers } = archiveWithComposers(failedAt(1), {
        onRetryComposers,
      });
      await user.click(retryButton());
      setComposers(loading(2));
      setComposers(failedAt(2));
      expect(retryButton()).toHaveProperty("disabled", false);
      await user.click(retryButton());
      expect(onRetryComposers).toHaveBeenCalledTimes(2);
    });

    it("#501 T14: 待っている間の失敗でもやり直せ、待機を保つ。やり直しの後の新しい0人でだけ「0人になりました」を出し、押すまで送らない", async () => {
      const sent = respondManageWrites();
      const onRetryComposers = vi.fn();
      const { user, button, setComposers, onArchived } = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { onRetryComposers },
      );
      await user.click(button("待つ")!);
      setComposers(failedAt(2));
      expect(screen.getByRole("dialog").textContent).toContain("待っています");
      await user.click(retryButton());
      expect(onRetryComposers).toHaveBeenCalledTimes(1);
      setComposers(loading(3));
      expect(screen.getByRole("dialog").textContent).toContain("待っています");
      expect(screen.queryByRole("status")).toBeNull();
      expect(button("アーカイブ")).toBeNull();
      setComposers(zeroAt(3));
      expect((await screen.findByRole("status")).textContent).toContain(
        "0人になりました",
      );
      expect(button(RETRY)).toBeNull();
      expect(sent.archives).toHaveLength(0);
      await user.click(button("アーカイブ")!);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
    });

    it("#501 T14（未接続の挙動を変えない）: やり直しの口を渡さなければ、失敗でもボタンを出さない", () => {
      const { button } = archiveWithComposers(failedAt(1));
      expect(screen.getByRole("alert").textContent).toContain(UNKNOWN);
      expect(button(RETRY)).toBeNull();
    });
  });

  // #501 段1（計画書 第4節）：再入力は、描画を待たずに、人数の取得結果を受信した時点で旧操作を失効させる。
  // 購読の emit は描画用の composers を変えない。描画を確定させてから認証を解くと、描画の途中の検知だけでも止まり、受信の時点の失効を確かめられないため
  describe("#501 段1 受信した時点での失効（購読 subscribeComposers）", () => {
    /** 試験用の購読。listener を持ち、emit で同期に呼ぶだけ。解除の回数を購読ごとに数える */
    function composerFeed() {
      const entries: {
        listener: (received: ArchiveComposerCount) => void;
        released: number;
      }[] = [];
      const subscribe: ArchiveComposerSubscribe = (listener) => {
        const entry = { listener, released: 0 };
        entries.push(entry);
        return () => {
          entry.released += 1;
        };
      };
      const emit = (received: ArchiveComposerCount) => {
        for (const entry of entries.filter((e) => e.released === 0))
          entry.listener(received);
      };
      return {
        subscribe,
        emit,
        active: () => entries.filter((e) => e.released === 0).length,
        releases: () => entries.map((e) => e.released),
      };
    }

    const stoppedText = /アーカイブを止めました/;
    const other = adminChannel(2, { version: 7 });

    /** 実行中のアーカイブの処理（mutation）に渡された再認証の中止の合図。処理が1件だけで、まだ中止されていないことも確かめる */
    function pendingReauthSignal(client: QueryClient) {
      const pending = client.getMutationCache().findAll({
        mutationKey: archiveChannelMutationKey(channel.id),
        status: "pending",
      });
      expect(pending).toHaveLength(1);
      const variables: unknown = pending[0].state.variables;
      if (
        typeof variables !== "object" ||
        variables === null ||
        !("reauthSignal" in variables) ||
        !(variables.reauthSignal instanceof AbortSignal)
      )
        throw new Error("実行中のアーカイブの処理に reauthSignal がありません");
      expect(variables.reauthSignal.aborted).toBe(false);
      return variables.reauthSignal;
    }

    it("#501 段1 R-1: 再認証の応答の前に1人を受信したら、描画の前に認証が成功しても、要求0件・完了0回。描画に1人を渡すと止めた案内と選択肢を出す", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { client, setComposers, button, onArchived } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      const resumed = success(1, fresh(), { seq: 3, issuedSeq: 3 });
      const reauthSignal = pendingReauthSignal(client);
      const settled = nextSettled(client);
      // 受信（描画用の composers は変えない）→ 認証の応答を解く。
      // act の中では描画の確定（useLayoutEffect）がまだ起きないため、受信の直後の中止は、受信の処理が同期に行ったものに限る
      let abortedAtReceipt = false;
      act(() => {
        feed.emit(resumed);
        abortedAtReceipt = reauthSignal.aborted;
        reauth.release();
      });
      const status = await settled;
      await awaitInAct(reauth.responded);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(abortedAtReceipt).toBe(true);
      reauth.dispose();

      setComposers(resumed);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      expect(screen.getByRole("dialog").textContent).toContain("1人");
      expect(button("待つ")).not.toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
      expect(button("アーカイブ")).toBeNull();
    });

    it("#501 段1 R-2: 1人と0人を続けて受信し、描画には0人だけを渡しても、要求0件・完了0回。止めた案内は0人でも残り、改めての「アーカイブ」と再認証で1件・1回", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { client, setComposers, button, onArchived, user } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      const zeroAgain = success(0, fresh(), { seq: 4, issuedSeq: 4 });
      const reauthSignal = pendingReauthSignal(client);
      const settled = nextSettled(client);
      // 1人の受信の直後、続く0人を受ける前に、中止の合図を控える（R-1 と同じ理由）
      let abortedAtReceipt = false;
      act(() => {
        feed.emit(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
        abortedAtReceipt = reauthSignal.aborted;
        feed.emit(zeroAgain);
        reauth.release();
      });
      const status = await settled;
      await awaitInAct(reauth.responded);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(abortedAtReceipt).toBe(true);
      reauth.dispose();

      // 1人と0人が1回の描画にまとまった場合（描画は0人だけを見る）
      setComposers(zeroAgain);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      expect(button("待つ")).toBeNull();
      expect(button("そのまま進む")).toBeNull();
      expect(button("キャンセル")).not.toBeNull();
      expect(sent.archives).toHaveLength(0);
      staleReauth(client);
      await user.click(button("アーカイブ")!);
      await passReauth(user);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
    });

    it("#501 段1 R-3（対照）: アーカイブの要求が届いた後に1人を受信しても、要求1件のまま成功し、完了1回、止めた案内を出さない", async () => {
      const archiveArrived = heldUntilTestEnd();
      const archiveGate = heldUntilTestEnd();
      const sent = respondManageWrites({
        archive: async () => {
          archiveArrived.release();
          await archiveGate.promise;
          return HttpResponse.json({
            id: channel.id,
            version: 4,
            deletedAt: "2026-11-17T00:00:00.000Z",
          });
        },
      });
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { client, onArchived } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      reauth.release();
      await awaitInAct(archiveArrived.promise);
      expect(sent.archives).toHaveLength(1);
      const settled = nextSettled(client);
      act(() => feed.emit(success(1, fresh(), { seq: 3, issuedSeq: 3 })));
      archiveGate.release();
      expect(await settled).toBe("success");
      expect(sent.archives).toHaveLength(1);
      expect(onArchived).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(stoppedText)).toBeNull();
      reauth.dispose();
    });

    it("#501 段1 R-4（対照）: 最初から「そのまま進む」を選んだ確定は、再認証中に人数が増えた結果を受信しても止めず、認証の後に1件", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, client, button, onArchived } = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      staleReauth(client);
      await user.click(button("そのまま進む")!);
      await screen.findByRole("dialog", { name: "再認証" });
      act(() => feed.emit(success(2, fresh(), { seq: 2, issuedSeq: 2 })));
      expect(screen.queryByRole("dialog", { name: "再認証" })).not.toBeNull();
      await passReauth(user);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
      expect(screen.queryByText(stoppedText)).toBeNull();
    });

    // 取得失敗・取得中を受けたときに止めないのは、決定どおり（確定の後に人数を確かめられなくなったら、そのまま送る）
    it.each<[string, () => ArchiveComposerCount]>([
      [
        "ほかのチャンネルの1人",
        () => ({
          ...success(1, fresh(), { seq: 3, issuedSeq: 3 }),
          channelId: other.id,
        }),
      ],
      [
        "取得失敗（決定：確かめられなければ、そのまま送る）",
        () => failed({ seq: 3, issuedSeq: 3 }),
      ],
      [
        "取得中（決定：確かめられなければ、そのまま送る）",
        () => ({ channelId: channel.id, status: "loading", issuedSeq: 3 }),
      ],
      [
        "0人より古い要求の1人の遅着",
        () => success(1, fresh(), { seq: 1, issuedSeq: 2 }),
      ],
      [
        "0人と同じ要求番号の1人",
        () => success(1, fresh(), { seq: 2, issuedSeq: 2 }),
      ],
    ])(
      "#501 段1 R-5（対照）: 未送信の確定がある間に%sを受信しても止めず、認証の後に1件・完了1回",
      async (_, received) => {
        const sent = respondManageWrites();
        const reauth = gatedReauth();
        const feed = composerFeed();
        const rendered = archiveWithComposers(
          success(1, fresh(), { seq: 1, issuedSeq: 1 }),
          { subscribeComposers: feed.subscribe },
        );
        const { client, onArchived } = rendered;
        await zeroConfirmUntilReauthArrives(rendered, reauth);
        const settled = nextSettled(client);
        act(() => {
          feed.emit(received());
          reauth.release();
        });
        expect(await settled).toBe("success");
        expect(sent.archives).toHaveLength(1);
        expect(onArchived).toHaveBeenCalledTimes(1);
        expect(screen.queryByText(stoppedText)).toBeNull();
        reauth.dispose();
      },
    );

    it("#501 段1 R-6（対照）: 止めた後に「そのまま進む」を選び直すと、再認証中に止めたときと同じ結果を受信し直しても止めず、1件", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { user, client, setComposers, button, onArchived } = rendered;
      staleReauth(client);
      await confirmAfterZero(rendered);
      await screen.findByRole("dialog", { name: "再認証" });
      const resumed = success(1, fresh(), { seq: 3, issuedSeq: 3 });
      // 受信と描画の両方に同じ結果を渡して止める
      act(() => feed.emit(resumed));
      setComposers(resumed);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
      );
      expect(screen.getByText(stoppedText)).not.toBeNull();
      await user.click(button("そのまま進む")!);
      await screen.findByRole("dialog", { name: "再認証" });
      act(() => feed.emit(resumed));
      expect(screen.queryByRole("dialog", { name: "再認証" })).not.toBeNull();
      await passReauth(user);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
    });

    // 試験の購読は解除済みの受け手に配らないため、解除の後の受信は確かめない（古い受け手への耐性は、設計レビューの統括判断で見送り）
    it("#501 段1 R-7: 画面を閉じると、購読を1回だけ解除する", () => {
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      expect(feed.active()).toBe(1);
      rendered.rerender(null);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(feed.active()).toBe(0);
      expect(feed.releases().every((count) => count === 1)).toBe(true);
    });

    it("#501 段1 R-7: 対象のチャンネルを替えると前の購読を1回だけ解除し、替えた後の確定は前のチャンネルの1人の受信で止まらず、1件", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const { user, client, setComposers, switchTo, button, onArchived } =
        archiveWithComposers(success(1, fresh(), { seq: 1, issuedSeq: 1 }), {
          subscribeComposers: feed.subscribe,
        });
      expect(feed.active()).toBe(1);
      const onOther = (result: ArchiveComposerCount) => ({
        ...result,
        channelId: other.id,
      });
      switchTo(other, onOther(success(1, fresh(), { seq: 1, issuedSeq: 1 })));
      expect(feed.releases()[0]).toBe(1);
      expect(feed.active()).toBe(1);

      staleReauth(client);
      await user.click(button("待つ")!);
      setComposers(onOther(success(0, fresh(), { seq: 2, issuedSeq: 2 })));
      await screen.findByRole("status");
      await user.click(button("アーカイブ")!);
      const dialog = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(dialog).getByLabelText("パスワード"),
        "TestPass123!",
      );
      await user.click(within(dialog).getByRole("button", { name: "再認証" }));
      await awaitInAct(reauth.arrived);
      const settled = nextSettled(client);
      act(() => {
        feed.emit(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
        reauth.release();
      });
      expect(await settled).toBe("success");
      expect(sent.archives).toEqual([{ id: other.id, body: { version: 7 } }]);
      expect(onArchived).toHaveBeenCalledTimes(1);
      reauth.dispose();
    });

    // 設計レビュー（重大1・軽微1〜3）と本人の回答（2026-12-26）：0人の表示で「アーカイブ」として押した確定は、
    // 「待つ」の後か、止めた後の押し直しか、最初から0人かによらず、送る前に入力が始まったら止める

    /** 再認証の画面でパスワードを送り、差し替えた再認証の処理への到達を待つ */
    async function sendPasswordUntilArrives(
      user: ReturnType<typeof userEvent.setup>,
      reauth: ReturnType<typeof gatedReauth>,
    ) {
      const dialog = await screen.findByRole("dialog", { name: "再認証" });
      await user.type(
        within(dialog).getByLabelText("パスワード"),
        "TestPass123!",
      );
      await user.click(within(dialog).getByRole("button", { name: "再認証" }));
      await awaitInAct(reauth.arrived);
      expect(reauth.counts.hits).toBe(1);
    }

    /** 描画を伴わずに受信し、受信の直後の中止の合図を控えてから、認証の応答を解く。処理の終わりと応答の送出まで待つ */
    async function receiveThenRelease(
      client: QueryClient,
      feed: ReturnType<typeof composerFeed>,
      reauth: ReturnType<typeof gatedReauth>,
      received: ArchiveComposerCount,
    ) {
      const reauthSignal = pendingReauthSignal(client);
      const settled = nextSettled(client);
      let abortedAtReceipt = false;
      act(() => {
        feed.emit(received);
        abortedAtReceipt = reauthSignal.aborted;
        reauth.release();
      });
      const status = await settled;
      await awaitInAct(reauth.responded);
      return { status, abortedAtReceipt };
    }

    it("#501 段1 R-8（重大1）: 止めた後に0人で「アーカイブ」を押し直した確定も、再認証の応答の前に1人を受信したら、要求0件・完了0回で止めた案内を出す", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { user, client, setComposers, button, onArchived } = rendered;
      staleReauth(client);
      await confirmAfterZero(rendered);
      await screen.findByRole("dialog", { name: "再認証" });
      // 1回目は受信と描画の両方で1人（要求3）を渡して止める（直す前の本体でも描画の経路で止まる）
      const resumed = success(1, fresh(), { seq: 3, issuedSeq: 3 });
      act(() => feed.emit(resumed));
      setComposers(resumed);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
      );
      expect(screen.getByText(stoppedText)).not.toBeNull();
      // 止めた後に0人（要求4）になり、改めて「アーカイブ」を押す
      const zeroAgain = success(0, fresh(), { seq: 4, issuedSeq: 4 });
      act(() => feed.emit(zeroAgain));
      setComposers(zeroAgain);
      await user.click(button("アーカイブ")!);
      await sendPasswordUntilArrives(user, reauth);
      const { status, abortedAtReceipt } = await receiveThenRelease(
        client,
        feed,
        reauth,
        success(1, fresh(), { seq: 5, issuedSeq: 5 }),
      );
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(abortedAtReceipt).toBe(true);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      reauth.dispose();
    });

    it("#501 段1 R-9（本人回答 2026-12-26）: 最初から0人で「アーカイブ」を押した確定も、再認証の応答の前に1人を受信したら、要求0件・完了0回で止めた案内を出す", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const { user, client, button, onArchived } = archiveWithComposers(
        success(0, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      staleReauth(client);
      await user.click(button("アーカイブ")!);
      await sendPasswordUntilArrives(user, reauth);
      const { status, abortedAtReceipt } = await receiveThenRelease(
        client,
        feed,
        reauth,
        success(1, fresh(), { seq: 2, issuedSeq: 2 }),
      );
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(abortedAtReceipt).toBe(true);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      reauth.dispose();
    });

    it("#501 段1 R-9（本人回答 2026-12-26）: 最初から0人で押した確定は、再認証の応答の前に描画で1人が届いても、要求0件・完了0回で止めた案内と選択肢を出す", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const { user, client, setComposers, button, onArchived } =
        archiveWithComposers(success(0, fresh(), { seq: 1, issuedSeq: 1 }));
      staleReauth(client);
      await user.click(button("アーカイブ")!);
      await sendPasswordUntilArrives(user, reauth);
      const settled = nextSettled(client);
      setComposers(success(1, fresh(), { seq: 2, issuedSeq: 2 }));
      reauth.release();
      const status = await settled;
      await awaitInAct(reauth.responded);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(screen.getByText(stoppedText)).not.toBeNull();
      expect(button("待つ")).not.toBeNull();
      expect(button("そのまま進む")).not.toBeNull();
      reauth.dispose();
    });

    it("#501 段1 R-9（対照）: 最初から0人で押し、再認証の間も0人のままなら、認証の後に1件送って完了し、止めた案内を出さない", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, client, setComposers, button, onArchived } =
        archiveWithComposers(success(0, fresh(), { seq: 1, issuedSeq: 1 }), {
          subscribeComposers: feed.subscribe,
        });
      staleReauth(client);
      await user.click(button("アーカイブ")!);
      await screen.findByRole("dialog", { name: "再認証" });
      const stillZero = success(0, fresh(), { seq: 2, issuedSeq: 2 });
      act(() => feed.emit(stillZero));
      setComposers(stillZero);
      expect(screen.queryByRole("dialog", { name: "再認証" })).not.toBeNull();
      await passReauth(user);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
      expect(screen.queryByText(stoppedText)).toBeNull();
    });

    it("#501 段1 R-10（本人回答 2026-12-26）: 最初から0人で、次の人数を取得している最中に押した確定も、その後に1人を受信したら、要求0件・完了0回で止めた案内を出す", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const { user, client, setComposers, button, onArchived } =
        archiveWithComposers(success(0, fresh(), { seq: 1, issuedSeq: 1 }), {
          subscribeComposers: feed.subscribe,
        });
      staleReauth(client);
      // 次の要求（2）を取得中。表示は0人のまま、発行済みの番号だけが新しい。このときも「アーカイブ」を押せる
      setComposers({ channelId: channel.id, status: "loading", issuedSeq: 2 });
      expect(button("アーカイブ")).not.toBeNull();
      await user.click(button("アーカイブ")!);
      await sendPasswordUntilArrives(user, reauth);
      const { status, abortedAtReceipt } = await receiveThenRelease(
        client,
        feed,
        reauth,
        success(1, fresh(), { seq: 2, issuedSeq: 2 }),
      );
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      expect(abortedAtReceipt).toBe(true);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      reauth.dispose();
    });

    it("#501 段1 R-11（軽微2）: 中止の合図が効かなくても、受信で旧操作を失効させ、認証が成功した後の送る直前に止める。要求0件・完了0回", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { client, onArchived } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      // 受信から送る直前までの保険（失効の集合）だけを確かめるため、中止の合図を効かなくする
      const abort = vi
        .spyOn(AbortController.prototype, "abort")
        .mockImplementation(() => undefined);
      // 途中で失敗しても、差し替えを次の試験に残さない（PR #568 の2回目の軽微。finally の復元はそのまま）
      onTestFinished(() => abort.mockRestore());
      let status: "success" | "error";
      try {
        const settled = nextSettled(client);
        act(() => {
          feed.emit(success(1, fresh(), { seq: 3, issuedSeq: 3 }));
          reauth.release();
        });
        status = await settled;
      } finally {
        abort.mockRestore();
      }
      await awaitInAct(reauth.responded);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(status).toBe("error");
      reauth.dispose();
    });

    it("#501 段1 R-12（軽微3）: 再認証の画面でパスワードを送る前に1人を受信したら、画面を閉じ、再認証の要求0件・アーカイブの要求0件で止めた案内を出す", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { client, onArchived } = rendered;
      staleReauth(client);
      await confirmAfterZero(rendered);
      await screen.findByRole("dialog", { name: "再認証" });
      act(() => feed.emit(success(1, fresh(), { seq: 3, issuedSeq: 3 })));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
      );
      expect(sent.reauths).toBe(0);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(screen.getByText(stoppedText)).not.toBeNull();
    });

    it("#501 段1 R-13（軽微1）: 送り始めた後、送り始めの状態の更新が描画される前に、同期の描画で1人が届いても、止めた案内を出さず、1件・完了1回", async () => {
      const archiveArrived = heldUntilTestEnd();
      const archiveGate = heldUntilTestEnd();
      const sent = respondManageWrites({
        archive: async () => {
          archiveArrived.release();
          await archiveGate.promise;
          return HttpResponse.json({
            id: channel.id,
            version: 4,
            deletedAt: "2026-11-17T00:00:00.000Z",
          });
        },
      });
      const reauth = gatedReauth();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
      );
      const { client, setComposers, onArchived } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      // act の中で起きた状態の更新は、act を抜けるまで描画されない。送り始め（onSend）の更新が未描画のまま、
      // 人数の通知に当たる同期の優先度の描画（flushSync）で1人を渡す
      await act(async () => {
        reauth.release();
        await archiveArrived.promise;
        // 前提：送り始めより先に積まれた、再認証の画面を閉じる更新（ReauthProvider の finish）もまだ描画されていない
        expect(screen.queryByRole("dialog", { name: "再認証" })).not.toBeNull();
        flushSync(() =>
          setComposers(success(1, fresh(), { seq: 3, issuedSeq: 3 })),
        );
        expect(screen.queryByText(stoppedText)).toBeNull();
      });
      expect(sent.archives).toHaveLength(1);
      const settled = nextSettled(client);
      archiveGate.release();
      expect(await settled).toBe("success");
      expect(onArchived).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(stoppedText)).toBeNull();
      reauth.dispose();
    });

    // 押す直前に購読で受信済みの1人以上（画面はまだ0人の表示）。再認証が要らない状態では、描画を待つとそのまま送られる

    /** 押した後に始まったアーカイブの処理（mutation）が、すべて終わるまで待つ。始まった数を返す（0なら要求は出ない） */
    async function settleStartedArchives(client: QueryClient) {
      const cache = client.getMutationCache();
      const started = () =>
        cache.findAll({ mutationKey: archiveChannelMutationKey(channel.id) });
      const done = () =>
        started().every(
          ({ state }) => state.status === "success" || state.status === "error",
        );
      await awaitInAct(
        new Promise<void>((resolve) => {
          if (done()) {
            resolve();
            return;
          }
          const stop = cache.subscribe(() => {
            if (!done()) return;
            stop();
            resolve();
          });
        }),
      );
      return started().length;
    }

    it("#501 段1 R-14a: 再認証が要らないとき、0人の表示のまま、描画なしで1人を受信してから「アーカイブ」を押すと、始めずに止める。要求0件・完了0回・再認証の画面なし・止めた案内", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, client, button, onArchived } = archiveWithComposers(
        success(0, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      act(() => feed.emit(success(1, fresh(), { seq: 2, issuedSeq: 2 })));
      await user.click(button("アーカイブ")!);
      const started = await settleStartedArchives(client);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(started).toBe(0);
      expect(sent.reauths).toBe(0);
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      expect(screen.getByText(stoppedText)).not.toBeNull();
    });

    it("#501 段1 R-14b: 描画なしで1人、続けて0人を受信してから押しても、始めずに止める。要求0件・完了0回・再認証の画面なし・止めた案内", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, client, button, onArchived } = archiveWithComposers(
        success(0, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      act(() => {
        feed.emit(success(1, fresh(), { seq: 2, issuedSeq: 2 }));
        feed.emit(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
      });
      await user.click(button("アーカイブ")!);
      const started = await settleStartedArchives(client);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
      expect(started).toBe(0);
      expect(sent.reauths).toBe(0);
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      expect(screen.getByText(stoppedText)).not.toBeNull();
    });

    it("#501 段1 R-14c: R-14a で止めた後、より新しい0人を描画に渡して押し直すと、1件送って完了1回", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, client, setComposers, button, onArchived } =
        archiveWithComposers(success(0, fresh(), { seq: 1, issuedSeq: 1 }), {
          subscribeComposers: feed.subscribe,
        });
      act(() => feed.emit(success(1, fresh(), { seq: 2, issuedSeq: 2 })));
      await user.click(button("アーカイブ")!);
      expect(await settleStartedArchives(client)).toBe(0);
      expect(screen.getByText(stoppedText)).not.toBeNull();
      setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
      await user.click(button("アーカイブ")!);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
      expect(sent.reauths).toBe(0);
    });

    it("#501 段1 R-14d（対照）: 描画なしで1人を受信した後、より新しい0人を描画に渡してから押すと、止めずに1件送って完了1回", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const { user, setComposers, button, onArchived } = archiveWithComposers(
        success(0, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      act(() => feed.emit(success(1, fresh(), { seq: 2, issuedSeq: 2 })));
      setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
      await user.click(button("アーカイブ")!);
      await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
      expect(sent.archives).toHaveLength(1);
      expect(screen.queryByText(stoppedText)).toBeNull();
    });

    // 独立確認の軽微1：止めた後に「待つ」を選び直したのは利用者の操作で、止めた確定の失敗を文として見せない。
    // 再認証を取りやめたときの失敗の文は、これまでどおり出る（対照は 385行・770行の既存の試験）

    /** 止めた後に「待つ」を押し、警告・失敗の文が1つも無く、待っている表示だけになることを確かめる */
    async function waitAfterStopShowsNoAlert(
      user: ReturnType<typeof userEvent.setup>,
      button: (name: string) => HTMLElement | null,
    ) {
      expect(screen.getByText(stoppedText)).not.toBeNull();
      await user.click(button("待つ")!);
      expect(
        screen.queryAllByRole("alert").map((alert) => alert.textContent),
      ).toEqual([]);
      expect(screen.getByRole("dialog").textContent).toContain(
        "書き終わるのを待っています",
      );
    }

    it("#501 段1 R-15a（独立確認 軽微1）: 再認証中に1人を受信して止めた後に「待つ」を押すと、止めた案内も失敗の文も出さず、待っている表示だけ。要求0件", async () => {
      const sent = respondManageWrites();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { user, client, setComposers, button, onArchived } = rendered;
      staleReauth(client);
      await confirmAfterZero(rendered);
      await screen.findByRole("dialog", { name: "再認証" });
      const resumed = success(1, fresh(), { seq: 3, issuedSeq: 3 });
      const settled = nextSettled(client);
      act(() => feed.emit(resumed));
      expect(await settled).toBe("error");
      setComposers(resumed);
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      await waitAfterStopShowsNoAlert(user, button);
      expect(sent.archives).toHaveLength(0);
      expect(sent.reauths).toBe(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
    });

    it("#501 段1 R-15b（独立確認 軽微1）: 中止の合図が効かず、送る直前の確認で止まった後に「待つ」を押しても、止めた案内も失敗の文も出さず、待っている表示だけ。要求0件", async () => {
      const sent = respondManageWrites();
      const reauth = gatedReauth();
      const feed = composerFeed();
      const rendered = archiveWithComposers(
        success(1, fresh(), { seq: 1, issuedSeq: 1 }),
        { subscribeComposers: feed.subscribe },
      );
      const { user, client, setComposers, button, onArchived } = rendered;
      await zeroConfirmUntilReauthArrives(rendered, reauth);
      const resumed = success(1, fresh(), { seq: 3, issuedSeq: 3 });
      // R-11 と同じく中止の合図を効かなくし、送る直前の確認（失効の集合）で止める
      const abort = vi
        .spyOn(AbortController.prototype, "abort")
        .mockImplementation(() => undefined);
      // 途中で失敗しても、差し替えを次の試験に残さない（PR #568 の2回目の軽微。finally の復元はそのまま）
      onTestFinished(() => abort.mockRestore());
      let status: "success" | "error";
      try {
        const settled = nextSettled(client);
        act(() => {
          feed.emit(resumed);
          reauth.release();
        });
        status = await settled;
      } finally {
        abort.mockRestore();
      }
      await awaitInAct(reauth.responded);
      expect(status).toBe("error");
      reauth.dispose();
      setComposers(resumed);
      await waitAfterStopShowsNoAlert(user, button);
      expect(sent.archives).toHaveLength(0);
      expect(onArchived).toHaveBeenCalledTimes(0);
    });

    // PR #568 のコードレビュー（1回目）の指摘1〜4。本体を直す前に、成り立つ順序を試験で示す
    describe("PR #568 のレビュー指摘", () => {
      // 指摘1：「待つ」を押してから離すまでの間に0人が描画されると、同じ位置のボタンが「アーカイブ」に替わる。
      // 離した操作を「アーカイブ」として受け取らない。Enter は押した時点でクリックになるため（user-event の keypress、
      // ブラウザも押した時点で働く）、押してから離すまでの隙間がなく、試験は空白キーとマウスで行う
      it.each([
        [
          "空白キー",
          async (
            user: ReturnType<typeof userEvent.setup>,
            hold: HTMLElement,
            swap: () => void,
          ) => {
            act(() => hold.focus());
            await user.keyboard("[Space>]");
            swap();
            await user.keyboard("[/Space]");
          },
        ],
        [
          "マウス",
          async (
            user: ReturnType<typeof userEvent.setup>,
            hold: HTMLElement,
            swap: () => void,
          ) => {
            await user.pointer({ keys: "[MouseLeft>]", target: hold });
            swap();
            // 押した場所に今あるボタンの上で離す
            const now = screen.getByRole("button", { name: "アーカイブ" });
            await user.pointer({ keys: "[/MouseLeft]", target: now });
          },
        ],
      ])(
        "#501 PR568 指摘1: 「待つ」を%sで押し、離す前に0人が届いても、離しただけでは再認証も送信も0件。改めて「アーカイブ」を押したときだけ1件",
        async (_, pressAndRelease) => {
          const sent = respondManageWrites();
          const { user, client, setComposers, button, onArchived } =
            archiveWithComposers(success(1, fresh(), { seq: 1, issuedSeq: 1 }));
          await pressAndRelease(user, button("待つ")!, () =>
            setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 })),
          );
          const started = await settleStartedArchives(client);
          expect(sent.archives).toHaveLength(0);
          expect(sent.reauths).toBe(0);
          expect(onArchived).toHaveBeenCalledTimes(0);
          expect(started).toBe(0);
          // 切り替えた「アーカイブ」へ自動でフォーカスを移さない
          expect(document.activeElement).not.toBe(button("アーカイブ"));

          await user.click(button("アーカイブ")!);
          await waitFor(() => expect(onArchived).toHaveBeenCalledTimes(1));
          expect(sent.archives).toHaveLength(1);
        },
      );

      // 指摘2：表示は要求番号の新しい結果を保つが、未送信の確定の失効は、届いた結果と押した0人の番号で決める
      it.each([
        [
          "購読なし",
          "要求3の取得失敗",
          false,
          () => failed({ seq: 3, issuedSeq: 3 }),
        ],
        [
          "購読なし",
          "要求3の0人",
          false,
          () => success(0, fresh(), { seq: 3, issuedSeq: 3 }),
        ],
        [
          "購読あり（対照）",
          "要求3の取得失敗",
          true,
          () => failed({ seq: 3, issuedSeq: 3 }),
        ],
      ])(
        "#501 PR568 指摘2（%s）: 0人（要求1）で確定した後、%sの後に遅れた要求2の1人が届いたら、認証が成功しても送らず、止めた案内を出す",
        async (_, __, subscribed, newer) => {
          const sent = respondManageWrites();
          const reauth = gatedReauth();
          const feed = composerFeed();
          const { user, client, setComposers, button, onArchived } =
            archiveWithComposers(
              success(0, fresh(), { seq: 1, issuedSeq: 1 }),
              subscribed ? { subscribeComposers: feed.subscribe } : {},
            );
          staleReauth(client);
          await user.click(button("アーカイブ")!);
          await sendPasswordUntilArrives(user, reauth);
          const deliver = (received: ArchiveComposerCount) => {
            act(() => feed.emit(received));
            setComposers(received);
          };
          deliver(newer());
          const settled = nextSettled(client);
          deliver(success(1, fresh(), { seq: 2, issuedSeq: 3 }));
          reauth.release();
          const status = await settled;
          await awaitInAct(reauth.responded);
          expect(sent.archives).toHaveLength(0);
          expect(onArchived).toHaveBeenCalledTimes(0);
          expect(status).toBe("error");
          expect(screen.getByText(stoppedText)).not.toBeNull();
        },
      );

      // 指摘2の対照（購読なし）。「そのまま進む」は「本人回答（再認証中の再入力）: 元から「そのまま進む」を選んだ確定は、
      // 再認証中に人数が増えても止めない」、送り始めた後は「差し戻し2（認証成功が先）」と「指摘4: 0人の通知の後の
      // 「アーカイブ」を続けて押しても1回だけ送る」が確かめている
      it.each<[string, ArchiveComposerCount[]]>([
        ["要求3の取得失敗だけ", [failed({ seq: 3, issuedSeq: 3 })]],
        [
          "要求3の取得失敗の後に、押した0人（要求2）より古い要求1の1人",
          [
            failed({ seq: 3, issuedSeq: 3 }),
            success(1, fresh(), { seq: 1, issuedSeq: 3 }),
          ],
        ],
        [
          "ほかのチャンネルの1人",
          [
            {
              ...success(1, fresh(), { seq: 3, issuedSeq: 3 }),
              channelId: other.id,
            },
          ],
        ],
      ])(
        "#501 PR568 指摘2（対照・購読なし）: 0人（要求2）で確定した後に%sが描画に届いても止めず、認証の後に1件・完了1回",
        async (_, received) => {
          const sent = respondManageWrites();
          const reauth = gatedReauth();
          const rendered = archiveWithComposers(
            success(1, fresh(), { seq: 1, issuedSeq: 1 }),
          );
          const { client, setComposers, onArchived } = rendered;
          await zeroConfirmUntilReauthArrives(rendered, reauth);
          for (const next of received) setComposers(next);
          const settled = nextSettled(client);
          reauth.release();
          expect(await settled).toBe("success");
          expect(sent.archives).toHaveLength(1);
          expect(onArchived).toHaveBeenCalledTimes(1);
          expect(screen.queryByText(stoppedText)).toBeNull();
        },
      );

      it("#501 PR568 指摘3: 要求2の取得中を購読で受け、描画の前に「待つ」を押すと、要求2の0人では知らせず、要求3の0人で知らせる", async () => {
        const sent = respondManageWrites();
        const feed = composerFeed();
        const { user, setComposers, button } = archiveWithComposers(
          success(1, fresh(), { seq: 1, issuedSeq: 1 }),
          { subscribeComposers: feed.subscribe },
        );
        act(() =>
          feed.emit({ channelId: channel.id, status: "loading", issuedSeq: 2 }),
        );
        await user.click(button("待つ")!);
        // 要求2は「待つ」より前に出した要求
        setComposers(success(0, fresh(), { seq: 2, issuedSeq: 2 }));
        expect(screen.queryByRole("status")).toBeNull();
        expect(button("アーカイブ")).toBeNull();
        setComposers(success(0, fresh(), { seq: 3, issuedSeq: 3 }));
        expect((await screen.findByRole("status")).textContent).toContain(
          "0人になりました",
        );
        expect(sent.archives).toHaveLength(0);
      });

      it("#501 PR568 指摘4: 再認証を取りやめた失敗の文がある状態で、押す直前に受信済みの1人で止めた後に「待つ」を選んでも、前の失敗の文を出さない", async () => {
        const sent = respondManageWrites();
        const feed = composerFeed();
        const { user, client, setComposers, button, onArchived } =
          archiveWithComposers(success(0, fresh(), { seq: 1, issuedSeq: 1 }), {
            subscribeComposers: feed.subscribe,
          });
        staleReauth(client);
        await user.click(button("アーカイブ")!);
        const reauthDialog = await screen.findByRole("dialog", {
          name: "再認証",
        });
        await user.click(
          within(reauthDialog).getByRole("button", { name: "キャンセル" }),
        );
        // 前の失敗の文（再認証を取りやめた）
        expect((await screen.findByRole("alert")).textContent).toContain(
          "再認証",
        );
        const resumed = success(1, fresh(), { seq: 2, issuedSeq: 2 });
        act(() => feed.emit(resumed));
        await user.click(button("アーカイブ")!);
        // 取りやめた1件のほかに、処理は始まらない
        expect(await settleStartedArchives(client)).toBe(1);
        setComposers(resumed);
        await waitAfterStopShowsNoAlert(user, button);
        expect(sent.archives).toHaveLength(0);
        expect(sent.reauths).toBe(0);
        expect(onArchived).toHaveBeenCalledTimes(0);
      });
    });
  });
});

const editable = {
  id: channel.id,
  name: channel.name,
  description: channel.description,
  version: channel.version,
  manage: channel.manage,
};

type EditProps = Parameters<typeof ChannelEditDialog>[0];

function edit(props: Partial<EditProps> = {}) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const rendered = renderLeaveGuard(
    <ChannelEditDialog
      channel={editable}
      onClose={onClose}
      onSaved={onSaved}
      {...props}
    />,
  );
  const save = () =>
    rendered.user.click(screen.getByRole("button", { name: "保存" }));
  const cancel = () =>
    rendered.user.click(screen.getByRole("button", { name: "キャンセル" }));
  const description = () => screen.getByLabelText<HTMLTextAreaElement>("説明");
  const name = () => screen.getByLabelText<HTMLInputElement>("名前");
  return { ...rendered, onClose, onSaved, save, cancel, description, name };
}

describe("#506 AC-3 名前・説明の編集のダイアログ", () => {
  it.each([
    ["403 FORBIDDEN", 403, "FORBIDDEN", 1],
    ["404", 404, "NOT_FOUND", 1],
    ["500", 500, "INTERNAL", 0],
    ["403 REAUTH_REQUIRED", 403, "REAUTH_REQUIRED", 0],
  ])(
    "#506 AC-3: 保存の %s のときに、拒否を知らせる回数が決まっている",
    async (_, status, code, times) => {
      respondManageWrites({ patch: failure(status, code) });
      const onForbidden = vi.fn();
      const { save, onSaved } = edit({ onForbidden });
      await save();
      expect((await screen.findByRole("alert")).textContent).toBe(FAILURE);
      expect(onForbidden).toHaveBeenCalledTimes(times);
      expect(onSaved).not.toHaveBeenCalled();
    },
  );

  it("#506 AC-3: 拒否の知らせ先が無くても、文を出して留まる", async () => {
    respondManageWrites({ patch: failure(403, "FORBIDDEN") });
    const { save, onClose } = edit();
    await save();
    expect((await screen.findByRole("alert")).textContent).toBe(FAILURE);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("#143 a-AC-1（#506 で補強）: 422 の欄の誤りは、その欄だけにサーバーの文を出す", async () => {
    respondManageWrites({
      patch: failure(422, "VALIDATION_ERROR", ["description"]),
    });
    const { save, description, name } = edit();
    await save();
    await waitFor(() =>
      expect(description().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(screen.getByText(FAILURE)).toBeTruthy();
    expect(name().getAttribute("aria-invalid")).not.toBe("true");
  });

  it("#143 a-AC-1（#506 で補強）: 名前の重複の 409 は名前の欄に出し、読み込み直しを求めない", async () => {
    respondManageWrites({
      patch: () =>
        HttpResponse.json(
          { code: "CONFLICT", message: CHANNEL_NAME_TAKEN_MESSAGE },
          { status: 409 },
        ),
    });
    const { save, name } = edit();
    await save();
    await waitFor(() =>
      expect(name().getAttribute("aria-invalid")).toBe("true"),
    );
    expect(screen.getByText(CHANNEL_NAME_TAKEN_MESSAGE)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "最新の内容を読み込む" }),
    ).toBeNull();
  });

  it("#143 a-AC-1（#506 で補強）: 画面の検査の誤りは、決まった文を出して送らない", async () => {
    const sent = respondManageWrites();
    const { save, user, name, description } = edit();
    await user.clear(name());
    await user.click(description());
    await user.paste("あ".repeat(501));
    await save();
    expect(
      await screen.findByText("説明は500文字以内で入力してください"),
    ).toBeTruthy();
    expect(screen.getByText(/名前は1〜50文字の/)).toBeTruthy();
    expect(sent.patches).toHaveLength(0);
  });

  it("#143 a-AC-1（#506 で補強）: 版の競合の後は、読み込み直すまで保存せず、読み込むと版を入れ替える", async () => {
    let conflict = true;
    const sent = respondManageWrites({
      patch: () =>
        conflict
          ? failure(409, "CONFLICT")()
          : HttpResponse.json({
              id: channel.id,
              name: channel.name,
              description: channel.description,
              version: 10,
              updatedAt: "2026-11-17T00:00:00.000Z",
            }),
    });
    const onForbidden = vi.fn();
    const gate = deferred();
    const loadLatest = vi.fn(async () => {
      await gate.promise;
      return {
        name: channel.name,
        description: "[E2E_TEST]最新の説明",
        version: 9,
      };
    });
    const { save, user, description, onSaved } = edit({
      loadLatest,
      onForbidden,
    });
    await save();
    const reload = await screen.findByRole("button", {
      name: "最新の内容を読み込む",
    });
    await save();
    expect(sent.patches).toHaveLength(1);
    await user.click(reload);
    await waitFor(() => expect(description().disabled).toBe(true));
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled,
    ).toBe(true);
    gate.release();
    await waitFor(() =>
      expect(description().value).toBe("[E2E_TEST]最新の説明"),
    );
    await waitFor(() => expect(document.activeElement?.tagName).toBe("INPUT"));
    conflict = false;
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(sent.patches[1].body).toMatchObject({ version: 9 });
    expect(onForbidden).not.toHaveBeenCalled();
  });

  it.each([
    ["403 FORBIDDEN", { status: 403, code: "FORBIDDEN" }, 1],
    ["404", { status: 404, code: "NOT_FOUND" }, 1],
    ["500", { status: 500, code: "INTERNAL" }, 0],
  ])(
    "#506 AC-3: 読み込み直しの %s は、文を出して知らせる回数が決まっている",
    async (_, error, times) => {
      respondManageWrites({ patch: failure(409, "CONFLICT") });
      const onForbidden = vi.fn();
      const { save, user } = edit({
        onForbidden,
        loadLatest: () => Promise.reject({ ...error, message: "読込の失敗" }),
      });
      await save();
      await user.click(
        await screen.findByRole("button", { name: "最新の内容を読み込む" }),
      );
      expect(await screen.findByText("読込の失敗")).toBeTruthy();
      expect(onForbidden).toHaveBeenCalledTimes(times);
    },
  );

  it("#143 a-AC-1（#506 で補強）: 送る項目は、編集できる欄だけ", async () => {
    const sent = respondManageWrites();
    const { save, onSaved } = edit({
      channel: {
        ...editable,
        manage: { ...channel.manage, canRename: false },
      },
    });
    expect(screen.queryByLabelText("名前")).toBeNull();
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent.patches[0].body).toEqual({
      version: channel.version,
      description: channel.description,
    });
  });

  it("#143 a-AC-1（#506 で補強）: 説明を編集できないときは、説明を送らない", async () => {
    const sent = respondManageWrites();
    const { save, onSaved } = edit({
      channel: {
        ...editable,
        manage: { ...channel.manage, canEditDescription: false },
      },
    });
    expect(screen.queryByLabelText("説明")).toBeNull();
    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent.patches[0].body).toEqual({
      version: channel.version,
      name: channel.name,
    });
  });

  it.each(["キャンセル", "Esc"])(
    "#143 a-AC-6（#506 で補強）: 変えていなければ、%s で確認なしに閉じる",
    async (how) => {
      const { cancel, onClose } = edit();
      if (how === "Esc") cancelDialog(screen.getByRole("dialog"));
      else await cancel();
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    },
  );

  it("#143 a-AC-6（#506 で補強）: 変えた後のキャンセルは確認し、続けるなら閉じない", async () => {
    const { cancel, onClose, user, description } = edit();
    await user.type(description(), "追記");
    await cancel();
    await user.click(await continueEditing());
    expect(onClose).not.toHaveBeenCalled();
    await cancel();
    await user.click(await discardAndLeave());
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("#143 a-AC-6（#506 で補強）: 送信中はキャンセルできない", async () => {
    const gate = deferred();
    respondManageWrites({
      patch: async () => {
        await gate.promise;
        return failure(500, "INTERNAL")();
      },
    });
    const { save, onClose } = edit();
    await save();
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "キャンセル" })
          .disabled,
      ).toBe(true),
    );
    cancelDialog(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    gate.release();
    expect(
      await within(screen.getByRole("dialog")).findByRole("alert"),
    ).toBeTruthy();
  });
});
