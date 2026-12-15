// #506（F-6・F-7）：アーカイブの確認と名前・説明の編集のダイアログ。
// どの失敗を「資格・対象の拒否」として呼び出し元に知らせるかと、閉じる・再認証の中止の境目を確かめる。API は MSW の架空の応答だけを使う。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse } from "msw";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { CHANNEL_NAME_TAKEN_MESSAGE } from "../../../../../shared/channel-name-rules";
import { authKeys } from "../../auth";
import { ReauthProvider } from "../../auth/ReauthProvider";
import { SHELL_USER } from "../../../test/app-shell-harness";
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
import { ChannelArchiveDialog } from "./ChannelArchiveDialog";
import { ChannelEditDialog } from "./ChannelEditDialog";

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
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReauthProvider>{element}</ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user, view };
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
