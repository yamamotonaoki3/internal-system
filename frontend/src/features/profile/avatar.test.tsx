import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse, type HttpResponseResolver } from "msw";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiClient } from "../../services/api-client";
import {
  fireToggle,
  installDomStubs,
  renderApp,
  type DomStubs,
} from "../../test/app-shell-harness";
import { TEST_PASSWORD } from "../../test/auth-handlers";
import { deferred } from "../../test/channel-admin-handlers";
import { member, respondProfileWorld } from "../../test/profile-handlers";
import { server } from "../../test/server";
import { profileKeys } from "./api/query-keys";

const OLD = "01JTESTAVATAR0000000000001";
const NEXT = "01JTESTAVATAR0000000000002";
const PICKER = "アバター画像を選ぶ";
const REMOVE = "アバター画像を削除";
const png = () =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "test.png", {
    type: "image/png",
  });
let stubs: DomStubs;
const closeBitmap = vi.fn();
const readAvatar = vi.fn<(file: File) => Promise<{ close: () => void }>>();

beforeEach(() => {
  stubs = installDomStubs();
  closeBitmap.mockClear();
  readAvatar.mockReset().mockResolvedValue({ close: closeBitmap });
  vi.stubGlobal("createImageBitmap", readAvatar);
});
afterEach(() => {
  stubs.restore();
  vi.unstubAllGlobals();
});

async function settings() {
  const app = renderApp("/profile");
  const file = await screen.findByLabelText(PICKER);
  const main = screen.getByRole("main");
  const header = screen.getByRole("button", { name: /^アカウントメニュー（/ });
  return { ...app, file, main, header };
}

it("#141 AC-2: 大きすぎる画像と GIF は理由を伝えて送信しない", async () => {
  respondProfileWorld();
  const upload = vi.fn(() => HttpResponse.json({ avatarVersion: NEXT }));
  server.use(http.put("/api/me/avatar", upload));
  const { user, file, main } = await settings();
  expect(within(main).queryByRole("button", { name: REMOVE })).toBeNull();
  await user.upload(file, new File(["GIF89a"], "test.gif"));
  expect(
    await within(main).findByText("JPEG・PNG・WebP の画像を選んでください"),
  ).toBeDefined();
  await user.upload(file, new File([new Uint8Array(2_000_001)], "test.png"));
  expect(
    await within(main).findByText("2MB 以下の画像を選んでください"),
  ).toBeDefined();
  expect(upload).not.toHaveBeenCalled();
  expect(readAvatar).not.toHaveBeenCalled();
});

it.each(["jpg", "png", "webp"])(
  "#141 AC-2: ブラウザで読めない .%s は送信せず、前の画像を保つ",
  async (extension) => {
    const world = respondProfileWorld({ self: { avatarVersion: OLD } });
    const upload = vi.fn(() => HttpResponse.json({ avatarVersion: NEXT }));
    server.use(http.put("/api/me/avatar", upload));
    readAvatar.mockRejectedValueOnce(
      new DOMException("単体テスト用の復号失敗", "InvalidStateError"),
    );
    const { user, file, main } = await settings();
    const selected = new File(["[UNIT_TEST] decode"], `test.${extension}`);
    await user.upload(file, selected);
    expect(
      await within(main).findByText("画像を読み取れませんでした"),
    ).toBeDefined();
    expect(readAvatar).toHaveBeenCalledWith(selected);
    expect(upload).not.toHaveBeenCalled();
    expect(file.hasAttribute("disabled")).toBe(false);
    expect(
      within(main)
        .getByRole("img", { name: world.self.displayName })
        .getAttribute("src"),
    ).toContain(OLD);
  },
);

it("#141 AC-1: 読み込みを確認するまでは送信せず、開いた画像を閉じてから送る", async () => {
  respondProfileWorld({ self: { avatarVersion: OLD } });
  const gate = deferred();
  readAvatar.mockImplementationOnce(async () => {
    await gate.promise;
    return { close: closeBitmap };
  });
  const upload = vi.fn(() => {
    expect(closeBitmap).toHaveBeenCalledTimes(1);
    return HttpResponse.json({ avatarVersion: NEXT });
  });
  server.use(http.put("/api/me/avatar", upload));
  const { user, file, main } = await settings();
  const selected = png();
  try {
    await user.upload(file, selected);
    expect(readAvatar).toHaveBeenCalledWith(selected);
    expect(upload).not.toHaveBeenCalled();
    expect(file.hasAttribute("disabled")).toBe(true);
    expect(
      within(main)
        .getByRole("button", { name: REMOVE })
        .hasAttribute("disabled"),
    ).toBe(true);
  } finally {
    gate.release();
  }
  expect(
    await within(main).findByText("アバター画像を変更しました"),
  ).toBeDefined();
  expect(upload).toHaveBeenCalledTimes(1);
});

it("#141 AC-1: 読み込み中に画面を離れた場合は、画像を閉じて送信しない", async () => {
  respondProfileWorld();
  const gate = deferred();
  readAvatar.mockImplementationOnce(async () => {
    await gate.promise;
    return { close: closeBitmap };
  });
  const put = vi.spyOn(apiClient, "put");
  try {
    const { user, file } = await settings();
    await user.upload(file, png());
    expect(readAvatar).toHaveBeenCalledTimes(1);
    cleanup();
    await act(async () => {
      gate.release();
      await gate.promise;
    });
    expect(closeBitmap).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
  } finally {
    gate.release();
    put.mockRestore();
  }
});

it.each([false, true])(
  "#141 AC-1: 読み込み中に利用者が変わったら、前の画像の結果は使わない（読込失敗 %s）",
  async (fail) => {
    const world = respondProfileWorld({ self: { avatarVersion: OLD } });
    const gate = deferred();
    readAvatar.mockImplementationOnce(async () => {
      await gate.promise;
      if (fail)
        throw new DOMException("単体テスト用の復号失敗", "InvalidStateError");
      return { close: closeBitmap };
    });
    const put = vi.spyOn(apiClient, "put");
    try {
      const { user, file, client, main } = await settings();
      await user.upload(file, png());
      expect(readAvatar).toHaveBeenCalledTimes(1);
      server.use(
        http.get("/api/me/profile", () =>
          HttpResponse.json({
            ...world.self,
            id: NEXT,
            loginId: "testuser_avatar_switched",
            displayName: "アバター切替試験の社員",
          }),
        ),
      );
      await act(async () =>
        client.invalidateQueries({ queryKey: profileKeys.me }),
      );
      await within(main).findByRole("img", { name: "アバター切替試験の社員" });
      await act(async () => {
        gate.release();
        await gate.promise;
      });
      expect(closeBitmap).toHaveBeenCalledTimes(fail ? 0 : 1);
      expect(put).not.toHaveBeenCalled();
      expect(within(main).queryByText("画像を読み取れませんでした")).toBeNull();
    } finally {
      gate.release();
      put.mockRestore();
    }
  },
);

it("#141 AC-1: アップロード成功時に設定画面とヘッダーに新しい画像が出る", async () => {
  const world = respondProfileWorld({ self: { avatarVersion: OLD } });
  const gate = deferred();
  let received:
    | {
        contentType: string | null;
        bytes: number[];
      }
    | undefined;
  const handleUpload: HttpResponseResolver = async ({ request }) => {
    received = {
      contentType: request.headers.get("content-type"),
      bytes: Array.from(new Uint8Array(await request.arrayBuffer())),
    };
    await gate.promise;
    world.self.avatarVersion = NEXT;
    return HttpResponse.json({ avatarVersion: NEXT });
  };
  const upload = vi.fn(handleUpload);
  server.use(http.put("/api/me/avatar", upload));
  const { user, file, main, header } = await settings();
  expect(header).toBe(
    screen.getByRole("button", {
      name: `アカウントメニュー（${world.self.displayName}）`,
    }),
  );
  expect(header.querySelector("img")?.getAttribute("src")).toContain(OLD);
  const initialImage = header.querySelector("img");
  if (!initialImage) throw new Error("ヘッダーの画像がありません");
  fireEvent.error(initialImage);
  expect(header.querySelector("img")).toBeNull();
  expect(header.textContent).toBe(Array.from(world.self.displayName)[0]);
  expect(
    screen.getByRole("button", {
      name: `アカウントメニュー（${world.self.displayName}）`,
    }),
  ).toBe(header);
  await user.upload(file, png());
  try {
    await waitFor(() =>
      expect(received).toEqual({
        contentType: "application/octet-stream",
        bytes: [0x89, 0x50, 0x4e, 0x47],
      }),
    );
    expect(file.hasAttribute("disabled")).toBe(true);
    expect(
      within(main)
        .getByRole("button", { name: REMOVE })
        .hasAttribute("disabled"),
    ).toBe(true);
  } finally {
    gate.release();
  }
  expect(
    await within(main).findByText("アバター画像を変更しました"),
  ).toBeDefined();
  await waitFor(() =>
    expect(header.querySelector("img")?.getAttribute("src")).toContain(NEXT),
  );
  expect(
    within(main)
      .getByRole("img", { name: world.self.displayName })
      .getAttribute("src"),
  ).toContain(NEXT);
  expect(upload).toHaveBeenCalledTimes(1);
});

it.each([
  [422, "VALIDATION_ERROR", "画像を読み取れませんでした"],
  [
    409,
    "CONFLICT",
    "状態が変わったため、アバター画像を変えられませんでした。読み込み直してからお試しください",
  ],
] as const)(
  "#141 AC-1・AC-2: %i では理由を表示して画像を維持する",
  async (status, code, message) => {
    const world = respondProfileWorld({ self: { avatarVersion: OLD } });
    server.use(
      http.put("/api/me/avatar", () =>
        HttpResponse.json({ code, message, fields: ["file"] }, { status }),
      ),
    );
    const { user, file, main } = await settings();
    await user.upload(file, png());
    expect(await within(main).findByText(message)).toBeDefined();
    expect(
      within(main)
        .getByRole("img", { name: world.self.displayName })
        .getAttribute("src"),
    ).toContain(OLD);
  },
);

it.each([true, false])(
  "#141 AC-3: 再認証の成功時だけ削除する（成功 %s）",
  async (confirm) => {
    const world = respondProfileWorld({ self: { avatarVersion: OLD } });
    const remove = vi.fn(() => {
      world.self.avatarVersion = null;
      return new HttpResponse(null, { status: 204 });
    });
    server.use(
      http.delete("/api/me/avatar", remove),
      http.post("/api/auth/reauthenticate", () =>
        HttpResponse.json({ reauthenticatedAt: new Date().toISOString() }),
      ),
    );
    const { user, main, header } = await settings();
    await user.click(within(main).getByRole("button", { name: REMOVE }));
    const dialog = await screen.findByRole("dialog", {
      name: "再認証",
    });
    expect(within(dialog).getByRole("heading", { level: 2 }).textContent).toBe(
      "アバター画像の削除の再認証",
    );
    if (confirm) {
      await user.type(
        within(dialog).getByLabelText("パスワード"),
        TEST_PASSWORD,
      );
      await user.click(within(dialog).getByRole("button", { name: "再認証" }));
      expect(
        await within(main).findByText("アバター画像を削除しました"),
      ).toBeDefined();
      expect(within(main).queryByRole("button", { name: REMOVE })).toBeNull();
      expect(header.textContent).toBe(Array.from(world.self.displayName)[0]);
      expect(header.querySelector("img")).toBeNull();
      expect(remove).toHaveBeenCalledTimes(1);
    } else {
      await user.click(
        within(dialog).getByRole("button", { name: "キャンセル" }),
      );
      expect(
        await within(main).findByText("再認証を中止しました"),
      ).toBeDefined();
      expect(remove).not.toHaveBeenCalled();
      expect(
        within(main).getByRole("img", { name: world.self.displayName }),
      ).toBeDefined();
    }
  },
);

it("#141 AC-1: ヘッダーはプロフィール取得中も失敗時もアカウント名と頭文字を表示する", async () => {
  const world = respondProfileWorld();
  const gate = deferred();
  server.use(
    http.get("/api/me/profile", async () => {
      await gate.promise;
      return HttpResponse.json(
        { code: "SERVICE_UNAVAILABLE", message: "取得に失敗しました" },
        { status: 503 },
      );
    }),
  );
  renderApp("/");
  const button = await screen.findByRole("button", {
    name: `アカウントメニュー（${world.self.displayName}）`,
  });
  const first = Array.from(world.self.displayName)[0];
  expect(button.textContent).toBe(first);
  gate.release();
  await screen.findByRole("button", { name: /ステータス：\s*取得できません/ });
  expect(button.textContent).toBe(first);
  expect(button.querySelector("img")).toBeNull();
});

it.each([OLD, null])(
  "#141 AC-1: S-27 に社員の画像または頭文字が出る（版 %s）",
  async (avatarVersion) => {
    const employee = member(141, { displayName: "架空社員" });
    respondProfileWorld({ members: [employee] });
    server.use(
      http.get(`/api/users/${employee.id}/profile-card`, () =>
        HttpResponse.json({
          userId: employee.id,
          displayName: employee.displayName,
          legalName: employee.legalName,
          department: employee.department,
          status: employee.status,
          avatarVersion,
        }),
      ),
    );
    renderApp("/members");
    const trigger = await screen.findByRole("button", {
      name: employee.displayName,
    });
    const panelId = trigger.getAttribute("aria-controls");
    const panel = panelId === null ? null : document.getElementById(panelId);
    if (panel === null) throw new Error("プロフィールカードを開けません");
    fireToggle(panel, "open");
    if (avatarVersion === null) {
      expect(await within(panel).findByText("架")).toBeDefined();
    } else {
      expect(
        (
          await within(panel).findByRole("img", { name: employee.displayName })
        ).getAttribute("src"),
      ).toContain(avatarVersion);
    }
  },
);
