import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderApp, SHELL_USER } from "../../test/app-shell-harness";
import {
  DEPT_DEV,
  member,
  respondProfileWorld,
  type ProfileWorld,
} from "../../test/profile-handlers";
import { server } from "../../test/server";
import {
  disposeUserSwitchApps,
  renderUserSwitchApp,
} from "../../test/user-switch-harness";
import { authKeys } from "../auth";
import { MembersList } from "../members";
import { profileKeys } from "./api/query-keys";
import { ProfileForm } from "./ProfileForm";
import { StatusButton } from "./StatusButton";

const NOTICE = "最新の状態を取得できませんでした。自動で取り直します";
const RETURN_AT = "2026-12-05T15:30";
const AWAY = {
  kind: "away",
  returnAt: new Date(RETURN_AT).toISOString(),
  message: "テスト用の代理設定",
} as const;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date("2026-12-04T06:00:00.000Z"));
});

afterEach(() => {
  cleanup();
  disposeUserSwitchApps();
  vi.useRealTimers();
});

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

// setInterval を偽の時計にしているため、Testing Library の waitFor は画面が変わったときしか条件を見直さない。
// 通信の到着やキャッシュなど画面に出ない条件は、本物のタイマーで繰り返し確かめる expect.poll を使う（#537）
async function formScope() {
  await screen.findByRole("heading", { name: "プロフィール設定", level: 1 });
  return within(screen.getByRole("main"));
}

type Scope = ReturnType<typeof within>;

const radio = (main: Scope, name: string) => main.getByRole("radio", { name });
const returnAt = (main: Scope) => main.getByLabelText("戻り予定");
const message = (main: Scope) =>
  main.getByRole("textbox", { name: "一言メッセージ" });
const displayName = (main: Scope) =>
  main.getByRole("textbox", { name: "表示名" });
const saveStatus = (main: Scope) =>
  main.getByRole("button", { name: "ステータスを保存" });
const saveName = (main: Scope) =>
  main.getByRole("button", { name: "表示名を保存" });

function edit(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

async function headerShows(label: string) {
  await screen.findByRole("button", {
    name: new RegExp(`ステータス.*${label}`),
  });
}

async function enabled(button: HTMLElement) {
  await waitFor(() => expect(button).toHaveProperty("disabled", false));
}

function profileResponse(world: ProfileWorld) {
  return HttpResponse.json({ ...SHELL_USER, ...world.self });
}

function profileError(status: number) {
  return HttpResponse.json(
    { code: "TEST_ERROR", message: "プロフィールを取得できませんでした" },
    { status },
  );
}

function holdSave() {
  const gate = deferred();
  const sent: unknown[] = [];
  server.use(
    http.patch("/api/me/profile", async ({ request }) => {
      sent.push(await request.clone().json());
      await gate.promise;
    }),
  );
  return { ...gate, sent };
}

it("#440 AC-2 T-7 開いたままのフォームは固定し、部署は最新にする。開き直すとフォームも最新になる", async () => {
  const world = respondProfileWorld();
  renderApp("/profile");
  const main = await formScope();
  await main.findByRole("radio", { name: "在席", checked: true });
  world.self.status = { ...AWAY };
  world.self.department = DEPT_DEV;
  await advance(30_000);
  await headerShows("外出");
  expect(await main.findByText(DEPT_DEV.name)).toBeDefined();
  expect(radio(main, "在席")).toHaveProperty("checked", true);
  expect(returnAt(main)).toHaveProperty("value", "");

  fireEvent.click(screen.getByRole("link", { name: "社員一覧" }));
  await screen.findByRole("heading", { name: "社員一覧" });
  fireEvent.click(screen.getByRole("link", { name: "プロフィール設定" }));
  const reopened = await formScope();
  await reopened.findByRole("radio", { name: "外出", checked: true });
  expect(returnAt(reopened)).toHaveProperty("value", RETURN_AT);
});

it.each([200, 500])(
  "#440 AC-2・AC-3 T-7/T-16 古いキャッシュがあっても開いた後の最初の取得（HTTP %i）を待つ",
  async (initialStatus) => {
    const world = respondProfileWorld();
    renderApp("/");
    await headerShows("在席");
    const gate = deferred();
    const started = vi.fn();
    let status = initialStatus;
    server.use(
      http.get("/api/me/profile", async () => {
        started();
        await gate.promise;
        return status === 200 ? profileResponse(world) : profileError(status);
      }),
    );
    world.self.status = { ...AWAY };
    try {
      fireEvent.click(screen.getByRole("link", { name: "プロフィール設定" }));
      const main = await formScope();
      await expect.poll(() => started).toHaveBeenCalledTimes(1);
      expect(main.getByText("読み込み中です")).toBeDefined();
      expect(main.queryByRole("button", { name: "表示名を保存" })).toBeNull();
      gate.release();

      if (initialStatus === 200) {
        await main.findByRole("radio", { name: "外出", checked: true });
        expect(returnAt(main)).toHaveProperty("value", RETURN_AT);
      } else {
        expect((await main.findByText(NOTICE)).getAttribute("role")).toBe(
          "status",
        );
        expect(radio(main, "在席")).toHaveProperty("checked", true);
        status = 200;
        await advance(30_000);
        await headerShows("外出");
        expect(main.queryByText(NOTICE)).toBeNull();
        expect(radio(main, "在席")).toHaveProperty("checked", true);
        expect(returnAt(main)).toHaveProperty("value", "");
      }
    } finally {
      gate.release();
    }
  },
);

it("#440 AC-2 T-8 保存でヘッダーと社員一覧を更新し、フォームは取り直し後も入力値を保つ", async () => {
  const world = respondProfileWorld({
    members: [
      member(1, { id: SHELL_USER.id, displayName: SHELL_USER.displayName }),
    ],
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StatusButton />
        <main>
          <ProfileForm />
        </main>
        <MembersList departmentId="" q="" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const main = within(screen.getByRole("main"));
  await main.findByRole("radio", { name: "在席", checked: true });
  const row = within(await screen.findByRole("row", { name: /testuser_001/ }));
  expect(row.getByText("在席")).toBeDefined();
  fireEvent.click(radio(main, "外出"));
  edit(returnAt(main), RETURN_AT);
  edit(message(main), " テスト用の保存内容 ");
  fireEvent.click(saveStatus(main));
  await headerShows("外出");
  await row.findByText("外出");
  await enabled(saveStatus(main));
  expect(world.patchBodies[0]).toEqual({
    status: "away",
    returnAt: new Date(RETURN_AT).toISOString(),
    statusMessage: "テスト用の保存内容",
  });
  expect(radio(main, "外出")).toHaveProperty("checked", true);
  expect(returnAt(main)).toHaveProperty("value", RETURN_AT);
  expect(message(main)).toHaveProperty("value", " テスト用の保存内容 ");

  world.self.status = {
    kind: "meeting",
    returnAt: null,
    message: "テスト用の代理設定",
  };
  await advance(30_000);
  await headerShows("会議中");
  expect(radio(main, "外出")).toHaveProperty("checked", true);
  expect(returnAt(main)).toHaveProperty("value", RETURN_AT);
  expect(message(main)).toHaveProperty("value", " テスト用の保存内容 ");

  edit(displayName(main), " 保存名 ");
  fireEvent.click(saveName(main));
  await screen.findByRole("row", { name: /保存名/ });
  await enabled(saveName(main));
  expect(world.patchBodies[1]).toEqual({ displayName: "保存名" });
  expect(displayName(main)).toHaveProperty("value", " 保存名 ");
});

it.each([
  { label: "一言を元に戻す", field: "message", during: "テスト初期値" },
  { label: "一言を書き換える", field: "message", during: "テスト再編集" },
  { label: "一言の保存中に代理の変更が届く", field: "message", during: null },
  { label: "表示名を元に戻す", field: "name", during: "テスト初期値" },
])(
  "#440 AC-2・AC-3 T-9 $label とき、保存後と次の取得後に入力を保つ",
  async ({ field, during }) => {
    const world = respondProfileWorld({
      self: {
        displayName: "テスト初期値",
        status: { kind: "available", returnAt: null, message: "テスト初期値" },
      },
    });
    const gate = holdSave();
    const { client } = renderApp("/profile");
    const main = await formScope();
    await main.findByRole("radio", { name: "在席", checked: true });
    const currentMain = () => within(screen.getByRole("main"));
    const currentInput = () =>
      field === "message" ? message(currentMain()) : displayName(currentMain());
    const currentSubmit = () =>
      field === "message" ? saveStatus(currentMain()) : saveName(currentMain());
    const input = currentInput();
    const submit = currentSubmit();
    const sentKey = field === "message" ? "statusMessage" : "displayName";
    const expected = during ?? "テスト送信値";
    try {
      edit(input, "テスト送信値");
      fireEvent.click(submit);
      await expect
        .poll(() => gate.sent)
        .toEqual([expect.objectContaining({ [sentKey]: "テスト送信値" })]);
      await waitFor(() => expect(submit).toHaveProperty("disabled", true));
      if (during !== null) edit(input, during);
      else {
        world.self.status = { ...AWAY };
        await advance(30_000);
        await headerShows("外出");
      }
      gate.release();
      await expect
        .poll(() => client.getQueryData(profileKeys.me))
        .toMatchObject(
          field === "message"
            ? { status: { message: "テスト送信値" } }
            : { displayName: "テスト送信値" },
        );
      await enabled(currentSubmit());
      expect(world.patchBodies).toHaveLength(1);
      expect(currentInput()).toBe(input);
      expect(currentInput()).toHaveProperty("value", expected);
      world.self.status = { ...AWAY, kind: "meeting" };
      world.self.displayName = "テスト用の外部変更";
      await advance(30_000);
      await headerShows("会議中");
      expect(currentInput()).toBe(input);
      expect(currentInput()).toHaveProperty("value", expected);
    } finally {
      gate.release();
    }
  },
);

it("#440 AC-2・AC-3 T-10 保存中に種類を元に戻し、代理設定が届いてから 422 が返っても元の種類と入力エラーを保つ", async () => {
  const world = respondProfileWorld();
  world.failNextPatch = {
    status: 422,
    body: {
      code: "VALIDATION_ERROR",
      message: "テスト用の入力エラー",
      fields: ["statusMessage"],
    },
  };
  const gate = holdSave();
  renderApp("/profile");
  const main = await formScope();
  await main.findByRole("radio", { name: "在席", checked: true });
  try {
    fireEvent.click(radio(main, "外出"));
    fireEvent.click(saveStatus(main));
    await expect
      .poll(() => gate.sent)
      .toEqual([expect.objectContaining({ status: "away" })]);
    fireEvent.click(radio(main, "在席"));
    world.self.status = { ...AWAY, kind: "meeting" };
    await advance(30_000);
    await headerShows("会議中");
    gate.release();
    expect(await main.findByText("テスト用の入力エラー")).toBeDefined();
    expect(message(main).getAttribute("aria-invalid")).toBe("true");
    await enabled(saveStatus(main));
    expect(radio(main, "在席")).toHaveProperty("checked", true);
    world.self.status = { ...AWAY };
    await advance(30_000);
    await headerShows("外出");
    expect(radio(main, "在席")).toHaveProperty("checked", true);
  } finally {
    gate.release();
  }
});

it("#440 AC-2・AC-3 T-11 在席への変更を保存する前に代理の外出が届いても、戻り予定を混ぜずに送る", async () => {
  const world = respondProfileWorld({
    self: { status: { kind: "meeting", returnAt: null, message: null } },
  });
  renderApp("/profile");
  const main = await formScope();
  await main.findByRole("radio", { name: "会議中", checked: true });
  fireEvent.click(radio(main, "在席"));
  world.self.status = { ...AWAY };
  await advance(30_000);
  await headerShows("外出");
  expect(radio(main, "在席")).toHaveProperty("checked", true);
  expect(returnAt(main)).toHaveProperty("value", "");
  fireEvent.click(saveStatus(main));
  await headerShows("在席");
  await enabled(saveStatus(main));
  expect(world.patchBodies[0]).toEqual({
    status: "available",
    statusMessage: "",
  });
  expect(main.queryByRole("alert")).toBeNull();
  expect(returnAt(main)).toHaveProperty("value", "");
});

it("#440 AC-2・AC-3 T-11 PATCH が成功し直後の GET が 500 でも保存成功のまま入力を保つ", async () => {
  const world = respondProfileWorld();
  let failed = false;
  server.use(
    http.patch("/api/me/profile", () => {
      failed = true;
    }),
    http.get("/api/me/profile", () =>
      failed ? profileError(500) : profileResponse(world),
    ),
  );
  renderApp("/profile");
  const main = await formScope();
  await main.findByRole("radio", { name: "在席", checked: true });
  edit(message(main), "テスト保存メッセージ");
  fireEvent.click(saveStatus(main));
  await headerShows("取得できませんでした");
  await enabled(saveStatus(main));
  expect(world.patchBodies).toEqual([
    expect.objectContaining({ statusMessage: "テスト保存メッセージ" }),
  ]);
  expect(main.queryByRole("alert")).toBeNull();
  expect(main.getByText(NOTICE)).toBeDefined();
  expect(message(main)).toHaveProperty("value", "テスト保存メッセージ");
  expect(screen.getAllByText(NOTICE)).toHaveLength(3);

  failed = false;
  world.self.status = { ...AWAY };
  await advance(30_000);
  await headerShows("外出");
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(message(main)).toHaveProperty("value", "テスト保存メッセージ");
});

it("#440 AC-3 T-16 取り直しの 500 と回復を経ても S-19 の未保存の 4 項目を保つ", async () => {
  const world = respondProfileWorld();
  let failed = false;
  server.use(
    http.get("/api/me/profile", () =>
      failed ? profileError(500) : profileResponse(world),
    ),
  );
  renderApp("/profile");
  const main = await formScope();
  await main.findByRole("radio", { name: "在席", checked: true });
  edit(displayName(main), "テスト未保存の名前");
  fireEvent.click(radio(main, "会議中"));
  edit(returnAt(main), RETURN_AT);
  edit(message(main), "テスト未保存の一言");
  const expectEdits = () => {
    expect(displayName(main)).toHaveProperty("value", "テスト未保存の名前");
    expect(radio(main, "会議中")).toHaveProperty("checked", true);
    expect(returnAt(main)).toHaveProperty("value", RETURN_AT);
    expect(message(main)).toHaveProperty("value", "テスト未保存の一言");
  };
  failed = true;
  await advance(30_000);
  expect((await main.findByRole("status")).textContent).toBe(NOTICE);
  expectEdits();
  failed = false;
  world.self.status = { ...AWAY };
  await advance(30_000);
  await headerShows("外出");
  expect(main.queryByText(NOTICE)).toBeNull();
  expectEdits();
});

it.each([
  { status: 500, initial: true },
  { status: 401, initial: false },
  { status: 403, initial: false },
])(
  "#440 AC-3 T-16 S-19 の取得が $status ならエラーだけを出す",
  async ({ status, initial }) => {
    const world = respondProfileWorld();
    let failed = initial;
    server.use(
      http.get("/api/me/profile", () =>
        failed ? profileError(status) : profileResponse(world),
      ),
    );
    renderApp("/profile");
    const main = await formScope();
    if (!initial) {
      await main.findByRole("button", { name: "表示名を保存" });
      failed = true;
      await advance(30_000);
    }
    expect((await main.findByRole("alert")).textContent).toBe(
      "プロフィールを取得できませんでした",
    );
    expect(main.queryByRole("button", { name: "表示名を保存" })).toBeNull();
    expect(main.queryByRole("button", { name: "ステータスを保存" })).toBeNull();
  },
);

it("#440 AC-2・AC-3 T-7 利用者の切り替えは新しい取得を待ち、B の 4 項目でフォームを作る", async () => {
  const world = respondProfileWorld();
  const userB = {
    id: "01JTESTUSER000000000000002",
    loginId: "testuser_002",
    displayName: "テスト利用者B",
  };
  let sessionUser: { id: string; loginId: string; displayName: string } =
    SHELL_USER;
  const gate = deferred();
  const requestedB = vi.fn();
  const returnB = "2026-12-06T09:00";
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json({
        user: sessionUser,
        permissions: [],
        mustChangePassword: false,
        reauthenticatedAt: null,
      }),
    ),
    http.get("/api/me/profile", async () => {
      if (sessionUser.id === SHELL_USER.id) return profileResponse(world);
      requestedB();
      await gate.promise;
      return HttpResponse.json({
        ...world.self,
        ...userB,
        email: "testuser_002@example.com",
        legalName: "テストBの本名",
        status: {
          kind: "vacation",
          returnAt: new Date(returnB).toISOString(),
          message: "テストBの一言",
        },
      });
    }),
  );
  const { client } = renderUserSwitchApp("/profile", { needles: [] });
  const main = await formScope();
  await main.findByRole("radio", { name: "在席", checked: true });
  edit(displayName(main), "テストAの未保存の名前");
  fireEvent.click(radio(main, "外出"));
  edit(returnAt(main), RETURN_AT);
  edit(message(main), "テストAの未保存の一言");
  expect(displayName(main)).toHaveProperty("value", "テストAの未保存の名前");
  expect(radio(main, "外出")).toHaveProperty("checked", true);
  expect(returnAt(main)).toHaveProperty("value", RETURN_AT);
  expect(message(main)).toHaveProperty("value", "テストAの未保存の一言");

  try {
    sessionUser = userB;
    await act(async () => {
      await client.refetchQueries({ queryKey: authKeys.session, exact: true });
    });
    await expect.poll(() => requestedB).toHaveBeenCalledTimes(1);
    const switched = await formScope();
    expect(switched.getByText("読み込み中です")).toBeDefined();
    expect(switched.queryByRole("button", { name: "表示名を保存" })).toBeNull();
    gate.release();
    await switched.findByRole("radio", { name: "休暇", checked: true });
    expect(displayName(switched)).toHaveProperty("value", userB.displayName);
    expect(returnAt(switched)).toHaveProperty("value", returnB);
    expect(message(switched)).toHaveProperty("value", "テストBの一言");
  } finally {
    gate.release();
  }
});
