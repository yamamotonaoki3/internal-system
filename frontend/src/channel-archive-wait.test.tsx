// #501 C1-確認（PR-C 計画 4.3・4.4・T15〜T20。AC-2、重大3、判断の軽微1）：アーカイブの確認画面を、2つの入口（S-05 の「⋯」と S-39 の行の「⋯」）から開き、
// 書き込み中の人数の取得（GET /api/channels/:channelId/composers）につないだ動きを、実際の部品と MSW で確かめる。
// #143（deps:check の no-features-to-pages）：ChannelsPage・ChannelManagePage を描画するため、features の外（src の直下）に置く。
// 時間は vi の偽の時計で進め、応答は手で解く保留と、届いた要求の順（人数・再認証・アーカイブ）の記録で決める（固定秒数の待ちを合否に使わない）。
// 期待（本人回答 2026-12-24・26、C-239・C-249。handoff の claude-501-C1確認の試験-20261227.md の「渡す形」）：
//   - 開く前は人数を取らない。開いた時に1回、以後2秒ごと。閉じたら取らない。開き直した回は前の0人を使わない
//   - 取得中・失敗・規定外の応答は0人としない（確定の「アーカイブ」を出さない）。失敗のときは「もう一度読み込む」でやり直せる
//   - 1人以上なら人数だけを出し「待つ」「そのまま進む」。待った後の0人でも自動では送らず、押した確定だけを送る
//   - 0人で押した確定は、再認証中・再認証の後の送る直前の取得で入力が戻ったら送らずに止め、止めた案内を選び直すまで残す。
//     送る直前の取得は、再認証（省略を含む）の後に必ず1件。一時的な失敗なら送る。「そのまま進む」は人数が増えていても送る
//   - 送っている間は人数を取らない。送信の失敗の後は自動で送り直さず、通常の取得に戻る
//   - 人数の取得の 403 FORBIDDEN（S-39）・404（S-05）は取得をやめ、各画面の既存の確かめ（S-39 は資格と対象、S-05 は詳細の取り直し）へ渡す
// データはすべて架空（testuser_001・E2E_TEST_143b管理001・[E2E_TEST]）。
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { ZodError } from "zod";
import { authKeys } from "./features/auth";
import { ReauthProvider } from "./features/auth/ReauthProvider";
import {
  ChannelAdminAccessGuard,
  ChannelDetailView,
  channelKeys,
} from "./features/channels";
import { ChannelManagePage } from "./pages/ChannelManagePage";
import { ChannelsPage } from "./pages/ChannelsPage";
import { SHELL_USER } from "./test/app-shell-harness";
import { TEST_PASSWORD } from "./test/auth-handlers";
import {
  CHANNEL_DELETE_PERMISSION,
  CHANNEL_EDIT_PERMISSION,
  adminChannel,
  adminChannelId,
  adminChannelName,
  respondAdminChannel,
  respondAdminChannels,
  respondManageWrites,
} from "./test/channel-admin-handlers";
import { respondChannels } from "./test/channel-handlers";
import { respondMessages } from "./test/message-handlers";
import { server } from "./test/server";

const ID = adminChannelId(1);
const NAME = adminChannelName(1);
const VERSION = 3;
const DIALOG = `チャンネル「${NAME}」をアーカイブしますか`;
const STOPPED = /アーカイブを止めました/;
const UNKNOWN = "書き込み中の人数を確認できませんでした";
const RETRY = "もう一度読み込む";
const TARGET_LOST = "このチャンネルを管理できなくなったため、閉じました";

const ENTRANCES = ["S-05", "S-39"] as const;
type Entrance = (typeof ENTRANCES)[number];
type User = ReturnType<typeof userEvent.setup>;

type Answer =
  | { count: number }
  | { status: number; code: string }
  | { body: Record<string, unknown> | unknown[] }
  | "network";

function toResponse(answer: Answer): Response {
  if (answer === "network") return HttpResponse.error();
  if ("count" in answer) return HttpResponse.json({ count: answer.count });
  if ("body" in answer) return HttpResponse.json(answer.body);
  return HttpResponse.json(
    { code: answer.code, message: "[UNIT_TEST_501]失敗" },
    { status: answer.status },
  );
}

/**
 * 人数の取得の応答。応答は「応答する時点」の answer で決める（関数なら、届いた順の番号 1〜 で決める）。
 * hold() の後に届いた要求は、返した関数を呼ぶまで保留する。試験が途中で失敗しても、保留を次の試験に残さない
 */
function respondCounts(initial: Answer | ((call: number) => Answer)) {
  let answer = initial;
  let gate: Promise<void> | null = null;
  const calls: string[] = [];
  server.use(
    http.get("/api/channels/:channelId/composers", async ({ params }) => {
      calls.push(String(params.channelId));
      const call = calls.length;
      const waiting = gate;
      if (waiting !== null) await waiting;
      return toResponse(typeof answer === "function" ? answer(call) : answer);
    }),
  );
  return {
    calls,
    set: (next: Answer | ((call: number) => Answer)) => {
      answer = next;
    },
    /**
     * 補い1回目：保留を後から始める（再認証の応答の時点など、試験の本体の外から始めるため）。
     * start の後に届いた要求は、release まで保留する。試験が途中で失敗しても、保留を次の試験に残さない
     */
    holdLater: () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      onTestFinished(() => release());
      return {
        start: () => {
          gate = held;
        },
        release: () => {
          if (gate === held) gate = null;
          release();
        },
      };
    },
    hold: () => {
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      gate = held;
      onTestFinished(() => release());
      return () => {
        if (gate === held) gate = null;
        release();
      };
    },
  };
}

/** 届いた要求の順（人数・再認証・アーカイブ）。ほかの要求は数えない */
function watchOrder() {
  const order: string[] = [];
  const onStart = ({ request }: { request: Request }) => {
    const path = new URL(request.url).pathname;
    if (path === `/api/channels/${ID}/composers`) order.push("人数");
    else if (path === "/api/auth/reauthenticate") order.push("再認証");
    else if (path === `/api/channels/${ID}/delete`) order.push("アーカイブ");
  };
  server.events.on("request:start", onStart);
  onTestFinished(() => server.events.removeListener("request:start", onStart));
  return order;
}

const after = (order: string[], mark: string) =>
  order.slice(order.lastIndexOf(mark) + 1);

/** セッションの応答。返す権限は、返した state の permissions を書き換えて変えられる（補い1回目：権限の喪失） */
function respondSession(reauthenticatedAt: string | null) {
  const state = {
    permissions: [CHANNEL_EDIT_PERMISSION, CHANNEL_DELETE_PERMISSION],
  };
  server.use(
    http.get("/api/auth/session", () =>
      HttpResponse.json({
        user: SHELL_USER,
        permissions: state.permissions,
        mustChangePassword: false,
        reauthenticatedAt,
      }),
    ),
  );
  return state;
}

/** S-05 の詳細（参加中・投稿可・アーカイブできる通常のチャンネル）。受けた回数を返す。archived を真にすると、アーカイブ済みとして返す（補い1回目） */
function respondDetail() {
  const seen = { requests: 0, archived: false };
  server.use(
    http.get("/api/channels/:channelId", ({ params }) => {
      if (String(params.channelId) !== ID)
        return HttpResponse.json(
          { code: "NOT_FOUND", message: "[UNIT_TEST_501]なし" },
          { status: 404 },
        );
      seen.requests += 1;
      return HttpResponse.json({
        id: ID,
        roomId: ID,
        name: NAME,
        description: "[E2E_TEST]説明",
        visibility: "public",
        departmentId: "01JTESTDEPT000000000000S01",
        isCaseChannel: false,
        moderation: null,
        caseId: null,
        joined: true,
        canPost: !seen.archived,
        readOnly: false,
        archived: seen.archived,
        memberCount: 1,
        members: [{ id: SHELL_USER.id, displayName: SHELL_USER.displayName }],
        version: VERSION,
        manage: { canRename: true, canEditDescription: true, canArchive: true },
      });
    }),
  );
  respondMessages([]);
  respondChannels([]);
  return seen;
}

function CurrentPath() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

/** 補い1回目：確認画面の外から、別の画面へ移る操作（画面の移動） */
function LeaveButton() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate("/elsewhere")}>
      別の画面へ移る
    </button>
  );
}

function renderEntrance(entrance: Entrance) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const start = entrance === "S-05" ? `/channels/${ID}` : "/channel-management";
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[start]}>
        <ReauthProvider>
          <Routes>
            <Route
              path="/channels/:channelId"
              element={<ChannelDetailView channelId={ID} />}
            />
            <Route path="/channels" element={<ChannelsPage />} />
            <Route
              path="/channel-management"
              element={
                <ChannelAdminAccessGuard fallback={null}>
                  <ChannelManagePage />
                </ChannelAdminAccessGuard>
              }
            />
            <Route path="/elsewhere" element={<p>別の画面</p>} />
          </Routes>
          <CurrentPath />
          <LeaveButton />
        </ReauthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { client, user };
}

/**
 * 入口を描画する。S-05 は詳細の「⋯」、S-39 は一覧の行の「⋯」から開く。
 * 再認証・アーカイブの応答は respondManageWrites（送った本文と再認証の回数を返す）
 */
function arrange(
  entrance: Entrance,
  options: {
    reauthenticatedAt?: string | null;
    archive?: () => Response | Promise<Response>;
    /** 再認証の要求が届いた時に呼ぶ（その後の人数の応答を変えるため） */
    onReauth?: () => void;
  } = {},
) {
  const session = respondSession(options.reauthenticatedAt ?? null);
  const sent = respondManageWrites(
    options.archive === undefined ? {} : { archive: options.archive },
  );
  if (options.onReauth !== undefined) {
    const onReauth = options.onReauth;
    server.use(
      http.post("/api/auth/reauthenticate", () => {
        sent.reauths += 1;
        onReauth();
        return HttpResponse.json({
          reauthenticatedAt: new Date().toISOString(),
        });
      }),
    );
  }
  const detail = respondDetail();
  const lists =
    entrance === "S-39"
      ? respondAdminChannels(() => ({
          items: [adminChannel(1)],
          nextCursor: null,
        }))
      : [];
  const order = watchOrder();
  const rendered = renderEntrance(entrance);
  return { ...rendered, sent, detail, order, session, lists };
}

const menuButton = () => screen.findByRole("button", { name: `${NAME}の操作` });

async function openArchive(user: User) {
  await user.click(await menuButton());
  await user.click(await screen.findByRole("menuitem", { name: "アーカイブ" }));
  return screen.findByRole("dialog", { name: DIALOG });
}

const dialogButton = (dialog: HTMLElement, name: string) =>
  within(dialog).queryByRole("button", { name });

async function passReauth(user: User) {
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** 次の2秒ごとの取得が届くまで進める */
async function nextPoll(counts: ReturnType<typeof respondCounts>) {
  const before = counts.calls.length;
  await advance(2100);
  await waitFor(() => expect(counts.calls.length).toBeGreaterThan(before));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * タブを裏・表にする（visibilitychange を出す）。その試験で初めて呼んだ時に document の visibilityState・hidden の
 * 元の定義を控え、試験の終わりに元へ戻す（元が document 自身になければ、足した定義だけを外す）。戻す時は通知を出さない
 */
let visibilityKept = false;
function setVisibility(state: "visible" | "hidden") {
  if (!visibilityKept) {
    visibilityKept = true;
    const kept = (["visibilityState", "hidden"] as const).map(
      (name) =>
        [name, Object.getOwnPropertyDescriptor(document, name)] as const,
    );
    onTestFinished(() => {
      for (const [name, descriptor] of kept) {
        if (descriptor) Object.defineProperty(document, name, descriptor);
        else Reflect.deleteProperty(document, name);
      }
      visibilityKept = false;
    });
  }
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state === "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe.each(ENTRANCES)("#501 C1-確認 %s から開く確認画面", (entrance) => {
  describe("T15 開いた時の人数と待機", () => {
    it("#501 AC-2（T15）: 開く前は人数を取らない。開くと1回取り、取得中は確定の「アーカイブ」を出さない。0人が届くと通常の「アーカイブ」だけで、「0人」の文は出さない", async () => {
      const counts = respondCounts({ count: 0 });
      const release = counts.hold();
      const { user, sent } = arrange(entrance);
      await menuButton();
      await advance(5000);
      expect(counts.calls).toHaveLength(0);
      const dialog = await openArchive(user);
      await waitFor(() => expect(counts.calls).toEqual([ID]));
      expect(dialog.textContent).toContain("書き込み中の人数を確認しています");
      expect(dialogButton(dialog, "アーカイブ")).toBeNull();
      release();
      expect(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      ).toBeTruthy();
      expect(dialog.textContent).not.toContain("0人");
      expect(within(dialog).queryByRole("status")).toBeNull();
      expect(sent.archives).toHaveLength(0);
    });

    it("#501 AC-2・本人回答1（T15）: 複数人なら人数だけを出し、待つと待っている表示にする。0人になっても押すまで送らず、押すと再認証の後に版だけを1回送る", async () => {
      const counts = respondCounts({ count: 2 });
      const { user, sent } = arrange(entrance);
      const dialog = await openArchive(user);
      await within(dialog).findByText(/書き込み中の人が2人います/);
      expect(dialogButton(dialog, "アーカイブ")).toBeNull();
      expect(dialog.textContent).not.toContain(SHELL_USER.displayName);
      await user.click(dialogButton(dialog, "待つ")!);
      expect(dialog.textContent).toContain("書き終わるのを待っています");
      counts.set({ count: 0 });
      await nextPoll(counts);
      expect((await within(dialog).findByRole("status")).textContent).toContain(
        "0人になりました",
      );
      await advance(6000);
      expect(sent.archives).toHaveLength(0);
      expect(sent.reauths).toBe(0);
      await user.click(dialogButton(dialog, "アーカイブ")!);
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(sent.archives[0]).toEqual({ id: ID, body: { version: VERSION } });
      await advance(6000);
      expect(sent.archives).toHaveLength(1);
    });

    it("#501 本人回答1（T15）: 待った後に0人を知らせても、また増えたら知らせを取り下げ、確定の「アーカイブ」を出さない", async () => {
      const counts = respondCounts({ count: 1 });
      const { user, sent } = arrange(entrance);
      const dialog = await openArchive(user);
      await within(dialog).findByText(/書き込み中の人が1人います/);
      await user.click(dialogButton(dialog, "待つ")!);
      counts.set({ count: 0 });
      await nextPoll(counts);
      await within(dialog).findByRole("status");
      counts.set({ count: 1 });
      await nextPoll(counts);
      await waitFor(() =>
        expect(within(dialog).queryByRole("status")).toBeNull(),
      );
      expect(dialogButton(dialog, "アーカイブ")).toBeNull();
      expect(dialogButton(dialog, "そのまま進む")).not.toBeNull();
      expect(sent.archives).toHaveLength(0);
    });

    it("#501 重大3（T15）: 閉じている間は取らず、開き直した回は前の0人を使わない。新しい取得が届くまで確定の「アーカイブ」を出さない", async () => {
      const counts = respondCounts({ count: 0 });
      const { user } = arrange(entrance);
      const first = await openArchive(user);
      await within(first).findByRole("button", { name: "アーカイブ" });
      await user.click(dialogButton(first, "キャンセル")!);
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
      );
      const closedAt = counts.calls.length;
      await advance(6000);
      expect(counts.calls).toHaveLength(closedAt);
      const release = counts.hold();
      const second = await openArchive(user);
      await waitFor(() => expect(counts.calls).toHaveLength(closedAt + 1));
      expect(dialogButton(second, "アーカイブ")).toBeNull();
      release();
      expect(
        await within(second).findByRole("button", { name: "アーカイブ" }),
      ).toBeTruthy();
    });
  });

  describe("T16・T17 0人で押した確定の再認証と送る直前の確認", () => {
    it.each(["初めから0人", "待った後の0人"] as const)(
      "#501 本人回答（再認証中の再入力）（T16）: %s で押した確定の再認証中に入力が戻ったら送らず、0人に戻っても止めた案内を残す。選び直した確定だけを1回送る",
      async (start) => {
        const counts = respondCounts({
          count: start === "初めから0人" ? 0 : 1,
        });
        const { user, sent } = arrange(entrance);
        const dialog = await openArchive(user);
        if (start === "待った後の0人") {
          await within(dialog).findByText(/書き込み中の人が1人います/);
          await user.click(dialogButton(dialog, "待つ")!);
          counts.set({ count: 0 });
          await nextPoll(counts);
          await within(dialog).findByRole("status");
        }
        await user.click(
          await within(dialog).findByRole("button", { name: "アーカイブ" }),
        );
        await screen.findByRole("dialog", { name: "再認証" });
        counts.set({ count: 1 });
        await nextPoll(counts);
        await waitFor(() =>
          expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
        );
        expect(within(dialog).getByRole("alert").textContent).toMatch(STOPPED);
        counts.set({ count: 0 });
        await nextPoll(counts);
        await advance(100);
        expect(within(dialog).getByText(STOPPED)).toBeTruthy();
        expect(sent.reauths).toBe(0);
        expect(sent.archives).toHaveLength(0);
        await user.click(
          await within(dialog).findByRole("button", { name: "アーカイブ" }),
        );
        await passReauth(user);
        await waitFor(() => expect(sent.archives).toHaveLength(1));
        await advance(6000);
        expect(sent.archives).toHaveLength(1);
      },
    );

    it("#501 重大3（T17）: 0人で押した確定は、再認証の後の送る直前の取得で初めて1人と分かれば送らず、止めた案内を出す", async () => {
      const counts = respondCounts({ count: 0 });
      const { user, sent, order } = arrange(entrance, {
        onReauth: () => counts.set({ count: 1 }),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(after(order, "再認証")).toContain("人数"));
      expect((await within(dialog).findByText(STOPPED)).textContent).toMatch(
        STOPPED,
      );
      await advance(6000);
      expect(sent.archives).toHaveLength(0);
      expect(order).not.toContain("アーカイブ");
    });

    it("#501 重大3（T17）: 再認証を有効期間内で省いた確定でも、送る前に人数を取り直す。そこで初めて1人なら送らない", async () => {
      const counts = respondCounts((call) =>
        call === 1 ? { count: 0 } : { count: 1 },
      );
      const { user, sent, order } = arrange(entrance, {
        reauthenticatedAt: new Date().toISOString(),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await within(dialog).findByText(STOPPED);
      expect(counts.calls.length).toBeGreaterThanOrEqual(2);
      await advance(6000);
      expect(sent.reauths).toBe(0);
      expect(sent.archives).toHaveLength(0);
      expect(order).not.toContain("アーカイブ");
    });

    it("#501 重大3（T17）: 送る直前の取得が0人なら、すぐに1回だけ送る（届いた順は 再認証 → 人数 → アーカイブ）", async () => {
      respondCounts({ count: 0 });
      const { user, sent, order } = arrange(entrance);
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(after(order, "再認証")[0]).toBe("人数");
      expect(order.filter((mark) => mark === "アーカイブ")).toHaveLength(1);
      expect(sent.archives[0]).toEqual({ id: ID, body: { version: VERSION } });
    });
  });

  describe("T18 送る直前の確認の失敗と「そのまま進む」", () => {
    it.each([
      ["通信の失敗", "network" as const],
      ["500", { status: 500, code: "INTERNAL_ERROR" }],
      ["503", { status: 503, code: "UNAVAILABLE" }],
    ])(
      "#501 本人回答⑤（T18）: 確定の後、送る直前の取得が一時的な失敗（%s）だけなら送る",
      async (_label, failure) => {
        const counts = respondCounts({ count: 0 });
        const { user, sent, order } = arrange(entrance, {
          onReauth: () => counts.set(failure),
        });
        const dialog = await openArchive(user);
        await user.click(
          await within(dialog).findByRole("button", { name: "アーカイブ" }),
        );
        await passReauth(user);
        await waitFor(() => expect(sent.archives).toHaveLength(1));
        expect(after(order, "再認証")[0]).toBe("人数");
        expect(sent.archives[0]).toEqual({
          id: ID,
          body: { version: VERSION },
        });
      },
    );

    it("#501 AC-2（T18）:「そのまま進む」は、送る直前の取得で人数が増えていても送る。本文は版と理由だけ", async () => {
      const counts = respondCounts({ count: 2 });
      const { user, sent, order } = arrange(entrance, {
        onReauth: () => counts.set({ count: 3 }),
      });
      const dialog = await openArchive(user);
      await within(dialog).findByText(/書き込み中の人が2人います/);
      await user.click(within(dialog).getByLabelText("理由（任意）"));
      await user.paste("[E2E_TEST]理由501");
      await user.click(dialogButton(dialog, "そのまま進む")!);
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(after(order, "再認証")[0]).toBe("人数");
      expect(sent.archives[0]).toEqual({
        id: ID,
        body: { version: VERSION, reason: "[E2E_TEST]理由501" },
      });
    });
  });

  describe("T19 送らない場合と送信中", () => {
    it("#501 T19: 再認証を取り消せば送らず、通常の取得を続ける。長すぎる理由では再認証にも進まない", async () => {
      const counts = respondCounts({ count: 0 });
      const { user, sent } = arrange(entrance);
      const dialog = await openArchive(user);
      const confirm = await within(dialog).findByRole("button", {
        name: "アーカイブ",
      });
      await user.click(confirm);
      const reauth = await screen.findByRole("dialog", { name: "再認証" });
      await user.click(
        within(reauth).getByRole("button", { name: "キャンセル" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull(),
      );
      await nextPoll(counts);
      const reason = within(dialog).getByLabelText("理由（任意）");
      await user.click(reason);
      await user.paste("あ".repeat(501));
      await user.click(dialogButton(dialog, "アーカイブ")!);
      await waitFor(() =>
        expect(reason.getAttribute("aria-invalid")).toBe("true"),
      );
      await advance(100);
      expect(screen.queryByRole("dialog", { name: "再認証" })).toBeNull();
      expect(sent.reauths).toBe(0);
      expect(sent.archives).toHaveLength(0);
    });

    it("#501 T19: 送っている間は人数を取らない。送信が失敗したら自動で送り直さず、通常の取得に戻り、選び直せる", async () => {
      let releaseArchive!: () => void;
      const archiveHeld = new Promise<void>((resolve) => {
        releaseArchive = resolve;
      });
      onTestFinished(() => releaseArchive());
      const counts = respondCounts({ count: 0 });
      const { user, sent } = arrange(entrance, {
        archive: async () => {
          await archiveHeld;
          return HttpResponse.json(
            { code: "INTERNAL_ERROR", message: "[UNIT_TEST_501]送信の失敗" },
            { status: 500 },
          );
        },
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      const sendingAt = counts.calls.length;
      await advance(6000);
      expect(counts.calls).toHaveLength(sendingAt);
      releaseArchive();
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "[UNIT_TEST_501]送信の失敗",
      );
      await nextPoll(counts);
      await advance(6000);
      expect(sent.archives).toHaveLength(1);
      expect(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      ).toHaveProperty("disabled", false);
    });
  });

  describe("T14・T20 取得の失敗と規定外の応答", () => {
    it("#501 AC-4（T20）・T14: 規定外の応答（負の数）は0人にせず、確認できなかった文と「もう一度読み込む」を出す。押すと取り直し、0人で通常の「アーカイブ」に戻る", async () => {
      // 続き1回目：形の違う応答は reportError に渡す（計画書 88行）。試験の実行環境で未処理の誤りにならないよう、この試験の中だけ差し替える
      const report = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      onTestFinished(() => report.mockRestore());
      const counts = respondCounts({ body: { count: -1 } });
      const { user, sent } = arrange(entrance);
      const dialog = await openArchive(user);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        UNKNOWN,
      );
      expect(dialogButton(dialog, "アーカイブ")).toBeNull();
      counts.set({ count: 0 });
      const before = counts.calls.length;
      await user.click(
        await within(dialog).findByRole("button", { name: RETRY }),
      );
      await waitFor(() => expect(counts.calls.length).toBeGreaterThan(before));
      expect(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      ).toBeTruthy();
      await waitFor(() =>
        expect(within(dialog).queryByText(UNKNOWN)).toBeNull(),
      );
      expect(sent.archives).toHaveLength(0);
    });
  });
});

describe("#501 C1-確認 T20 人数の取得の拒否（各画面の既存の確かめへ）", () => {
  it("#501 T20（S-39）: 人数の取得が 403 FORBIDDEN なら取得をやめ、資格と対象を確かめる。対象を管理できなければ閉じて知らせ、送らない", async () => {
    const counts = respondCounts({ status: 403, code: "FORBIDDEN" });
    const inspected = respondAdminChannel(() =>
      HttpResponse.json(
        { code: "NOT_FOUND", message: "[UNIT_TEST_501]なし" },
        { status: 404 },
      ),
    );
    const { user, sent } = arrange("S-39");
    await openArchive(user);
    await waitFor(() => expect(inspected).toEqual([ID]));
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    await advance(6000);
    expect(counts.calls).toHaveLength(1);
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 T20（S-05）: 人数の取得が 404 なら取得をやめ、チャンネルの詳細を取り直す。送らない", async () => {
    const counts = respondCounts({ status: 404, code: "NOT_FOUND" });
    // 補い2回目：開いた時の応答を保留し、回数を控えてから解く（すぐ返ると、拒否の処理が開く操作の中で終わるため）
    const release = counts.hold();
    const { user, sent, detail } = arrange("S-05");
    await openArchive(user);
    const opened = detail.requests;
    release();
    await waitFor(() => expect(counts.calls).toHaveLength(1));
    await waitFor(() => expect(detail.requests).toBeGreaterThan(opened));
    await advance(6000);
    expect(counts.calls).toHaveLength(1);
    expect(sent.archives).toHaveLength(0);
  });
});

// #501 C1-確認 補い1回目（統括の答え 2026-12-27）：再表示の取り直し、送る直前の取得を待つ間の離脱と喪失、入口ごとの拒否の動き
describe.each(ENTRANCES)("#501 C1-確認 補い1回目 %s", (entrance) => {
  it("#501 T12（再表示）: タブが裏から表に戻ると、周期を待たずに1件取り直し、新しい人数を出す", async () => {
    const counts = respondCounts({ count: 1 });
    const { user } = arrange(entrance);
    const dialog = await openArchive(user);
    await within(dialog).findByText(/書き込み中の人が1人います/);
    const before = counts.calls.length;
    counts.set({ count: 3 });
    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));
    await waitFor(() => expect(counts.calls).toHaveLength(before + 1), {
      timeout: 500,
    });
    expect(
      await within(dialog).findByText(/書き込み中の人が3人います/),
    ).toBeTruthy();
  });

  it("#501 T19（補い・移動）: 再認証の後、送る直前の取得を待つ間に画面を移ると、遅れて0人が返っても送らない", async () => {
    const counts = respondCounts({ count: 0 });
    const gate = counts.holdLater();
    const { user, sent, order } = arrange(entrance, { onReauth: gate.start });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await passReauth(user);
    await waitFor(() => expect(after(order, "再認証")).toContain("人数"));
    await user.click(screen.getByRole("button", { name: "別の画面へ移る" }));
    await screen.findByText("別の画面");
    gate.release();
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(order).not.toContain("アーカイブ");
  });
});

describe("#501 C1-確認 補い1回目 T19 送る直前の取得を待つ間の喪失", () => {
  it("#501 T19（補い・S-05）: 送る直前の取得を待つ間に、チャンネルがアーカイブ済みと分かれば、遅れて0人が返っても送らない", async () => {
    const counts = respondCounts({ count: 0 });
    const gate = counts.holdLater();
    const { user, client, sent, order, detail } = arrange("S-05", {
      onReauth: gate.start,
    });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await passReauth(user);
    await waitFor(() => expect(after(order, "再認証")).toContain("人数"));
    detail.archived = true;
    const before = detail.requests;
    await act(async () => {
      await client.invalidateQueries({
        queryKey: channelKeys.detail(ID),
        exact: true,
      });
    });
    await waitFor(() => expect(detail.requests).toBeGreaterThan(before));
    gate.release();
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(order).not.toContain("アーカイブ");
  });

  it("#501 T19（補い・S-39）: 送る直前の取得を待つ間に、管理の権限を失ったと分かれば、遅れて0人が返っても送らない", async () => {
    const counts = respondCounts({ count: 0 });
    const gate = counts.holdLater();
    const { user, client, sent, order, session } = arrange("S-39", {
      onReauth: gate.start,
    });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await passReauth(user);
    await waitFor(() => expect(after(order, "再認証")).toContain("人数"));
    session.permissions = [];
    await act(async () => {
      await client.refetchQueries({ queryKey: authKeys.session });
    });
    gate.release();
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(order).not.toContain("アーカイブ");
  });
});

describe("#501 C1-確認 補い1回目 T20 入口ごとの拒否の動き（計画書 89行）", () => {
  it("#501 T20（補い・S-05）: 人数の取得が 409 CONFLICT なら取得をやめ、チャンネルの詳細を取り直す。送らない", async () => {
    const counts = respondCounts({ status: 409, code: "CONFLICT" });
    // 補い2回目：開いた時の応答を保留し、回数を控えてから解く（すぐ返ると、拒否の処理が開く操作の中で終わるため）
    const release = counts.hold();
    const { user, sent, detail } = arrange("S-05");
    await openArchive(user);
    const opened = detail.requests;
    release();
    await waitFor(() => expect(counts.calls).toHaveLength(1));
    await waitFor(() => expect(detail.requests).toBeGreaterThan(opened));
    await advance(6000);
    expect(counts.calls).toHaveLength(1);
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 T20（補い・S-39）: 人数の取得が 409 CONFLICT なら取得をやめ、確認画面を閉じて管理の一覧を読み直す。送らない", async () => {
    const counts = respondCounts({ status: 409, code: "CONFLICT" });
    // 補い2回目：開いた時の応答を保留し、回数を控えてから解く（すぐ返ると、拒否の処理が開く操作の中で終わるため）
    const release = counts.hold();
    const { user, sent, lists } = arrange("S-39");
    await openArchive(user);
    const listed = lists.length;
    release();
    await waitFor(() => expect(counts.calls).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    await waitFor(() => expect(lists.length).toBeGreaterThan(listed));
    expect(screen.queryByText(TARGET_LOST)).toBeNull();
    await advance(6000);
    expect(counts.calls).toHaveLength(1);
    expect(sent.archives).toHaveLength(0);
  });

  it("#501 T20（補い・S-39）: 人数の取得が 404 なら取得をやめ、既存の onForbidden と同じく資格と対象を確かめる。対象を管理できなければ閉じて知らせ、送らない", async () => {
    const counts = respondCounts({ status: 404, code: "NOT_FOUND" });
    const inspected = respondAdminChannel(() =>
      HttpResponse.json(
        { code: "NOT_FOUND", message: "[UNIT_TEST_501]なし" },
        { status: 404 },
      ),
    );
    const { user, sent } = arrange("S-39");
    await openArchive(user);
    await waitFor(() => expect(inspected).toEqual([ID]));
    expect(await screen.findByText(TARGET_LOST)).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    await advance(6000);
    expect(counts.calls).toHaveLength(1);
    expect(sent.archives).toHaveLength(0);
  });
});

// #501 C1-確認 補い2回目（統括の採用 2026-12-27）：計画書 88行「人数の不正な形も契約違反として記録、人数不明・自動再試行停止」を、両方の入口で確かめる
describe.each(ENTRANCES)(
  "#501 C1-確認 補い2回目 %s 規定外の応答の記録",
  (entrance) => {
    /** reportError は試験の実行環境で未処理の誤りとして扱われるため、この試験の中だけ差し替える（先例 #506 channel-folders.access-loss.test.tsx） */
    function spyReport() {
      const report = vi
        .spyOn(globalThis, "reportError")
        .mockImplementation(() => undefined);
      onTestFinished(() => report.mockRestore());
      return report;
    }

    it("#501 計画書88行・T14: 形の違う応答は1回だけ記録し、周期でも再表示でも取り直さない。「もう一度読み込む」で取り直し、正しい応答なら通常の「アーカイブ」と2秒ごとの取得に戻る", async () => {
      const report = spyReport();
      const counts = respondCounts({ body: { count: -1 } });
      const { user, sent } = arrange(entrance);
      const dialog = await openArchive(user);
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        UNKNOWN,
      );
      await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      expect(report.mock.calls[0][0]).toBeInstanceOf(ZodError);
      await advance(6000);
      act(() => setVisibility("hidden"));
      act(() => setVisibility("visible"));
      await advance(50);
      expect(counts.calls).toHaveLength(1);
      expect(report).toHaveBeenCalledTimes(1);
      counts.set({ count: 0 });
      await user.click(
        await within(dialog).findByRole("button", { name: RETRY }),
      );
      expect(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      ).toBeTruthy();
      expect(counts.calls).toHaveLength(2);
      await nextPoll(counts);
      expect(report).toHaveBeenCalledTimes(1);
      expect(sent.archives).toHaveLength(0);
    });

    it("#501 計画書88行・本人回答⑤（T18）: 送る直前の取得の応答の形が違う時も1回だけ記録し、送信は続ける", async () => {
      const report = spyReport();
      const counts = respondCounts({ count: 0 });
      const { user, sent, order } = arrange(entrance, {
        onReauth: () => counts.set({ body: { count: -1 } }),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(after(order, "再認証")[0]).toBe("人数");
      expect(sent.archives[0]).toEqual({ id: ID, body: { version: VERSION } });
      await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
      expect(report.mock.calls[0][0]).toBeInstanceOf(ZodError);
    });
  },
);

// #501 C1-確認 補い3回目（コードレビュー1回目の統括判断 2026-12-27）：確定を押してから送るまでに分かった拒否・本人の変化で、前の確定を送らない。
// 画面と通信から見える動き（人数の要求・送信・完了の知らせ・入口ごとの後の処理の件数）だけで確かめる
const DENIALS = [
  ["403 FORBIDDEN", { status: 403, code: "FORBIDDEN" }],
  ["404", { status: 404, code: "NOT_FOUND" }],
  ["409 CONFLICT", { status: 409, code: "CONFLICT" }],
  ["401", { status: 401, code: "UNAUTHENTICATED" }],
  ["409 SESSION_USER_MISMATCH", { status: 409, code: "SESSION_USER_MISMATCH" }],
] as const;
const DONE = /アーカイブしました/;

/** 補い3回目：0人の表示のまま、再表示で2件目の人数の要求を出し、保留する。返した関数で保留を解く（解いた後の要求は保留しない） */
async function holdSecondWhileShown(
  counts: ReturnType<typeof respondCounts>,
  dialog: HTMLElement,
) {
  await within(dialog).findByRole("button", { name: "アーカイブ" });
  const release = counts.hold();
  act(() => setVisibility("hidden"));
  act(() => setVisibility("visible"));
  await waitFor(() => expect(counts.calls).toHaveLength(2));
  return release;
}

function spyReportError() {
  // reportError は試験の実行環境で未処理の誤りとして扱われるため、この試験の中だけ差し替える（先例 #506）
  const report = vi
    .spyOn(globalThis, "reportError")
    .mockImplementation(() => undefined);
  onTestFinished(() => report.mockRestore());
  return report;
}

const sendFailure = () =>
  HttpResponse.json(
    { code: "INTERNAL_ERROR", message: "[UNIT_TEST_501]送信の失敗" },
    { status: 500 },
  );

describe.each(ENTRANCES)("#501 C1-確認 補い3回目 %s", (entrance) => {
  describe("重大1 先に出た人数の要求の拒否・本人の食い違いで、その確定を取り消す", () => {
    it.each(DENIALS)(
      "#501 重大1: 再認証の後、先に出ていた要求が %s で決着したら、次の人数の要求も送信も完了の知らせも出さない",
      async (_label, failure) => {
        const counts = respondCounts((call) =>
          call === 2 ? failure : { count: 0 },
        );
        respondAdminChannel(() => adminChannel(1));
        const { user, sent } = arrange(entrance);
        const dialog = await openArchive(user);
        const release = await holdSecondWhileShown(counts, dialog);
        await user.click(
          within(dialog).getByRole("button", { name: "アーカイブ" }),
        );
        await passReauth(user);
        await waitFor(() => expect(sent.reauths).toBe(1));
        await advance(50);
        release();
        await advance(6000);
        expect(counts.calls).toHaveLength(2);
        expect(sent.archives).toHaveLength(0);
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );

    it.each(DENIALS)(
      "#501 重大1: 再認証を有効期間内で省いた確定でも、先に出ていた要求が %s で決着したら、次の人数の要求も送信も完了の知らせも出さない",
      async (_label, failure) => {
        const counts = respondCounts((call) =>
          call === 2 ? failure : { count: 0 },
        );
        respondAdminChannel(() => adminChannel(1));
        const { user, sent } = arrange(entrance, {
          reauthenticatedAt: new Date().toISOString(),
        });
        const dialog = await openArchive(user);
        const release = await holdSecondWhileShown(counts, dialog);
        await user.click(
          within(dialog).getByRole("button", { name: "アーカイブ" }),
        );
        await advance(50);
        release();
        await advance(6000);
        expect(sent.reauths).toBe(0);
        expect(counts.calls).toHaveLength(2);
        expect(sent.archives).toHaveLength(0);
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );

    // S-39 の 409 CONFLICT は、決着した時点で確認画面を閉じる（重大4）ため、再認証へ進めない。ここでは除き、重大4で確かめる
    it.each(
      DENIALS.filter(
        ([label]) => !(entrance === "S-39" && label === "409 CONFLICT"),
      ),
    )(
      "#501 重大1: 再認証を待つ間に、先に出ていた要求が %s で決着したら、再認証を終えても人数の要求も送信も完了の知らせも出さない",
      async (_label, failure) => {
        const counts = respondCounts((call) =>
          call === 2 ? failure : { count: 0 },
        );
        respondAdminChannel(() => adminChannel(1));
        const { user, sent } = arrange(entrance);
        const dialog = await openArchive(user);
        const release = await holdSecondWhileShown(counts, dialog);
        await user.click(
          within(dialog).getByRole("button", { name: "アーカイブ" }),
        );
        await screen.findByRole("dialog", { name: "再認証" });
        release();
        await advance(50);
        await passReauth(user);
        await waitFor(() => expect(sent.reauths).toBe(1));
        await advance(6000);
        expect(counts.calls).toHaveLength(2);
        expect(sent.archives).toHaveLength(0);
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );
  });

  describe("重大2 同じ利用者 ID のままセッションが替わる", () => {
    it.each(["再認証あり", "再認証の省略"] as const)(
      "#501 重大2（%s）: 送る直前の人数の要求を待つ間に、同じ ID の新しいセッションに替わったら、遅れて0人が返っても送らない",
      async (mode) => {
        const counts = respondCounts({ count: 0 });
        const gate = counts.holdLater();
        const { user, client, sent, order } = arrange(entrance, {
          reauthenticatedAt:
            mode === "再認証の省略" ? new Date().toISOString() : null,
          onReauth: gate.start,
        });
        const dialog = await openArchive(user);
        const button = await within(dialog).findByRole("button", {
          name: "アーカイブ",
        });
        const mark = order.length;
        if (mode === "再認証の省略") gate.start();
        await user.click(button);
        if (mode === "再認証あり") await passReauth(user);
        await waitFor(() => expect(order.slice(mark)).toContain("人数"));
        // セッションの問い合わせだけを除き、同じ利用者 ID の新しい問い合わせにする（同じ ID の再ログインに当たる）
        const same = client.getQueryData(authKeys.session);
        act(() => {
          client.removeQueries({ queryKey: authKeys.session, exact: true });
          client.setQueryData(authKeys.session, same);
        });
        gate.release();
        await advance(6000);
        expect(sent.archives).toHaveLength(0);
        expect(order).not.toContain("アーカイブ");
        expect(screen.queryByText(DONE)).toBeNull();
      },
    );
  });

  describe("重大5 形の違う応答の後に、正しい直前の確認と送信の失敗が続く", () => {
    it("#501 重大5: 最初が形の違う応答でも、送る直前の確認で正しい2人を得て送信が失敗したら、「待つ」を押すと取得が続く", async () => {
      const report = spyReportError();
      const counts = respondCounts({ body: { count: -1 } });
      const { user, sent } = arrange(entrance, {
        archive: sendFailure,
        onReauth: () => counts.set({ count: 2 }),
      });
      const dialog = await openArchive(user);
      await within(dialog).findByText(UNKNOWN);
      await user.click(
        await within(dialog).findByRole("button", { name: "そのまま進む" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      await within(dialog).findByText(/\[UNIT_TEST_501\]送信の失敗/);
      await user.click(
        await within(dialog).findByRole("button", { name: "待つ" }),
      );
      await nextPoll(counts);
      expect(report).toHaveBeenCalledTimes(1);
      expect(sent.archives).toHaveLength(1);
    });

    it("#501 重大5: 最初が形の違う応答でも、送る直前の確認で正しい0人を得て送信が失敗したら、通常の取得に戻る", async () => {
      const report = spyReportError();
      const counts = respondCounts({ body: { count: -1 } });
      const { user, sent } = arrange(entrance, {
        archive: sendFailure,
        onReauth: () => counts.set({ count: 0 }),
      });
      const dialog = await openArchive(user);
      await within(dialog).findByText(UNKNOWN);
      await user.click(
        await within(dialog).findByRole("button", { name: "そのまま進む" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      await within(dialog).findByText(/\[UNIT_TEST_501\]送信の失敗/);
      await nextPoll(counts);
      expect(report).toHaveBeenCalledTimes(1);
      expect(sent.archives).toHaveLength(1);
    });

    it("#501 重大5: 送る直前の応答そのものが形の違うものなら、送信が失敗しても、「もう一度読み込む」を押すまで取らない", async () => {
      const report = spyReportError();
      const counts = respondCounts({ count: 0 });
      const { user, sent } = arrange(entrance, {
        archive: sendFailure,
        onReauth: () => counts.set({ body: { count: -1 } }),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      await within(dialog).findByText(/\[UNIT_TEST_501\]送信の失敗/);
      const stopped = counts.calls.length;
      await advance(6000);
      act(() => setVisibility("hidden"));
      act(() => setVisibility("visible"));
      await advance(50);
      expect(counts.calls).toHaveLength(stopped);
      counts.set({ count: 0 });
      await user.click(
        await within(dialog).findByRole("button", { name: RETRY }),
      );
      await waitFor(() => expect(counts.calls).toHaveLength(stopped + 1));
      expect(report).toHaveBeenCalledTimes(1);
      expect(sent.archives).toHaveLength(1);
    });
  });

  describe("軽微2 送信元の拒否（403 FORBIDDEN_ORIGIN）と 422", () => {
    it.each([
      ["403 FORBIDDEN_ORIGIN", { status: 403, code: "FORBIDDEN_ORIGIN" }],
      ["422", { status: 422, code: "VALIDATION_ERROR" }],
    ])(
      "#501 軽微2: 定期の取得が %s なら1回だけ記録し、周期でも再表示でも取り直さず、資格や詳細を確かめに行かない",
      async (_label, failure) => {
        const report = spyReportError();
        const counts = respondCounts(failure);
        const inspected = respondAdminChannel(() => adminChannel(1));
        const release = counts.hold();
        const { user, sent, detail, lists } = arrange(entrance);
        const dialog = await openArchive(user);
        const details = detail.requests;
        const listed = lists.length;
        release();
        await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
        await advance(6000);
        act(() => setVisibility("hidden"));
        act(() => setVisibility("visible"));
        await advance(50);
        expect(counts.calls).toHaveLength(1);
        expect(report).toHaveBeenCalledTimes(1);
        expect(inspected).toHaveLength(0);
        expect(detail.requests).toBe(details);
        expect(lists).toHaveLength(listed);
        expect(screen.getByRole("dialog", { name: DIALOG })).toBe(dialog);
        expect(sent.archives).toHaveLength(0);
      },
    );

    it.each([
      ["403 FORBIDDEN_ORIGIN", { status: 403, code: "FORBIDDEN_ORIGIN" }],
      ["422", { status: 422, code: "VALIDATION_ERROR" }],
    ])(
      "#501 軽微2: 送る直前の取得が %s なら送らない",
      async (_label, failure) => {
        spyReportError();
        const counts = respondCounts({ count: 0 });
        const { user, sent } = arrange(entrance, {
          onReauth: () => counts.set(failure),
        });
        const dialog = await openArchive(user);
        await user.click(
          await within(dialog).findByRole("button", { name: "アーカイブ" }),
        );
        await passReauth(user);
        await waitFor(() => expect(sent.reauths).toBe(1));
        await advance(6000);
        expect(sent.archives).toHaveLength(0);
      },
    );
  });

  describe("参考 再認証の後の順と件数", () => {
    it("#501 参考: 再認証の後に届くのは、人数1件とアーカイブ1件だけ（この順）", async () => {
      respondCounts({ count: 0 });
      const { user, sent, order } = arrange(entrance);
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(order.filter((mark) => mark === "再認証")).toHaveLength(1);
      expect(after(order, "再認証")).toEqual(["人数", "アーカイブ"]);
    });

    it("#501 参考: 再認証を省いた確定でも、押した後に届くのは人数1件とアーカイブ1件だけ（この順）", async () => {
      respondCounts({ count: 0 });
      const { user, sent, order } = arrange(entrance, {
        reauthenticatedAt: new Date().toISOString(),
      });
      const dialog = await openArchive(user);
      const button = await within(dialog).findByRole("button", {
        name: "アーカイブ",
      });
      const mark = order.length;
      await user.click(button);
      await waitFor(() => expect(sent.archives).toHaveLength(1));
      expect(order.slice(mark)).toEqual(["人数", "アーカイブ"]);
      expect(sent.reauths).toBe(0);
    });
  });
});

// 重大4：開いた直後ではなく、送る直前の人数の取得だけが拒否された時も、入口ごとの後の処理へちょうど1回渡す（統括判断の重大4・計画書 89行）
describe("#501 C1-確認 補い3回目 重大4 送る直前の取得だけの拒否", () => {
  it.each([
    ["403 FORBIDDEN", { status: 403, code: "FORBIDDEN" }],
    ["404", { status: 404, code: "NOT_FOUND" }],
    ["409 CONFLICT", { status: 409, code: "CONFLICT" }],
  ])(
    "#501 重大4（S-05）: 送る直前の取得だけが %s なら送らず、チャンネルの詳細をちょうど1回取り直す",
    async (_label, failure) => {
      const counts = respondCounts({ count: 0 });
      const { user, sent, detail } = arrange("S-05", {
        onReauth: () => counts.set(failure),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await screen.findByRole("dialog", { name: "再認証" });
      const before = detail.requests;
      await passReauth(user);
      await waitFor(() => expect(sent.reauths).toBe(1));
      await advance(6000);
      expect(sent.archives).toHaveLength(0);
      expect(detail.requests - before).toBe(1);
    },
  );

  it.each([
    ["403 FORBIDDEN", { status: 403, code: "FORBIDDEN" }],
    ["404", { status: 404, code: "NOT_FOUND" }],
  ])(
    "#501 重大4（S-39）: 送る直前の取得だけが %s なら送らず、資格と対象をちょうど1回確かめる",
    async (_label, failure) => {
      const counts = respondCounts({ count: 0 });
      const inspected = respondAdminChannel(() => adminChannel(1));
      const { user, sent } = arrange("S-39", {
        onReauth: () => counts.set(failure),
      });
      const dialog = await openArchive(user);
      await user.click(
        await within(dialog).findByRole("button", { name: "アーカイブ" }),
      );
      await passReauth(user);
      await waitFor(() => expect(sent.reauths).toBe(1));
      await advance(6000);
      expect(sent.archives).toHaveLength(0);
      expect(inspected).toEqual([ID]);
    },
  );

  it("#501 重大4（S-39）: 送る直前の取得だけが 409 CONFLICT なら送らず、確認画面を閉じて管理の一覧をちょうど1回読み直す", async () => {
    const counts = respondCounts({ count: 0 });
    const inspected = respondAdminChannel(() => adminChannel(1));
    const { user, sent, lists } = arrange("S-39", {
      onReauth: () => counts.set({ status: 409, code: "CONFLICT" }),
    });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await screen.findByRole("dialog", { name: "再認証" });
    const listed = lists.length;
    await passReauth(user);
    await waitFor(() => expect(sent.reauths).toBe(1));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: DIALOG })).toBeNull(),
    );
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(lists.length - listed).toBe(1);
    expect(inspected).toHaveLength(0);
    expect(screen.queryByText(TARGET_LOST)).toBeNull();
  });
});

// #501 C1-確認 補い4回目（コードレビュー2回目の軽微1）：S-39 の送る直前の拒否は、種類ごとに後の処理が違う。押した後の要求を種類ごとに分けて数える。
// 資格の拒否（403 FORBIDDEN・404）は本人と対象を確かめ（記録なし）、送信元の拒否（403 FORBIDDEN_ORIGIN）・422 は1回記録するだけ（確かめなし）。
// 資格がない時は、対象の取得へ進まない。既存の「補い3回目 重大4」「補い3回目 %s > 軽微2」の送る直前の試験より細かく数える
describe("#501 C1-確認 補い4回目 軽微1 S-39 の送る直前の拒否の種類ごとの数", () => {
  it.each([
    [
      "403 FORBIDDEN（資格あり）",
      { status: 403, code: "FORBIDDEN" },
      { counts: 1, sessions: 1, targets: 1, reports: 0 },
    ],
    [
      "404（資格あり）",
      { status: 404, code: "NOT_FOUND" },
      { counts: 1, sessions: 1, targets: 1, reports: 0 },
    ],
    [
      "403 FORBIDDEN_ORIGIN",
      { status: 403, code: "FORBIDDEN_ORIGIN" },
      { counts: 1, sessions: 0, targets: 0, reports: 1 },
    ],
    [
      "422",
      { status: 422, code: "VALIDATION_ERROR" },
      { counts: 1, sessions: 0, targets: 0, reports: 1 },
    ],
  ] as const)(
    "#501 軽微1: 送る直前の取得が %s なら送らず、押した後の人数の要求・本人の確かめ・対象の取得・記録を、種類どおりの数だけ出す",
    async (_label, failure, expected) => {
      const report = spyReportError();
      const counts = respondCounts((call) =>
        call === 1 ? { count: 0 } : failure,
      );
      const inspected = respondAdminChannel(() => adminChannel(1));
      const { user, sent } = arrange("S-39", {
        reauthenticatedAt: new Date().toISOString(),
      });
      const dialog = await openArchive(user);
      const button = await within(dialog).findByRole("button", {
        name: "アーカイブ",
      });
      const seen = { counts: 0, sessions: 0 };
      const onStart = ({ request }: { request: Request }) => {
        const path = new URL(request.url).pathname;
        if (path === `/api/channels/${ID}/composers`) seen.counts += 1;
        else if (path === "/api/auth/session") seen.sessions += 1;
      };
      server.events.on("request:start", onStart);
      onTestFinished(() =>
        server.events.removeListener("request:start", onStart),
      );
      const targetsBefore = inspected.length;
      await user.click(button);
      await advance(6000);
      expect(sent.archives).toHaveLength(0);
      expect(seen.counts).toBe(expected.counts);
      expect(seen.sessions).toBe(expected.sessions);
      expect(inspected.length - targetsBefore).toBe(expected.targets);
      expect(report).toHaveBeenCalledTimes(expected.reports);
      expect(counts.calls).toHaveLength(2);
    },
  );

  it("#501 軽微1: 送る直前の取得が 403 FORBIDDEN で、本人の確かめで資格がないと分かったら、対象の取得へ進まず、送らず、記録もしない", async () => {
    const report = spyReportError();
    const counts = respondCounts((call) =>
      call === 1 ? { count: 0 } : { status: 403, code: "FORBIDDEN" },
    );
    const inspected = respondAdminChannel(() => adminChannel(1));
    const { user, sent, session } = arrange("S-39", {
      reauthenticatedAt: new Date().toISOString(),
    });
    const dialog = await openArchive(user);
    const button = await within(dialog).findByRole("button", {
      name: "アーカイブ",
    });
    session.permissions = [];
    let sessions = 0;
    const onStart = ({ request }: { request: Request }) => {
      if (new URL(request.url).pathname === "/api/auth/session") sessions += 1;
    };
    server.events.on("request:start", onStart);
    onTestFinished(() =>
      server.events.removeListener("request:start", onStart),
    );
    const targetsBefore = inspected.length;
    await user.click(button);
    await advance(6000);
    // 本人の確かめ（セッションの問い合わせ）は出る。資格を失った後の画面の処理でも問い合わせるため、数は1以上とする
    expect(sessions).toBeGreaterThanOrEqual(1);
    expect(inspected.length - targetsBefore).toBe(0);
    expect(report).not.toHaveBeenCalled();
    expect(counts.calls).toHaveLength(2);
    expect(sent.archives).toHaveLength(0);
  });
});

// 補い7回目：送る直前の確認（useManageChannel.ts の beforeSend の待ち）での拒否が、確認画面の onError へ ApiError のまま届くこと。
// 期待は設計書 docs/design/channels.md「送る直前の確認」の「403・404・409 などは ApiError のまま失敗で決着し、確定画面の onError へ届く
// ……失敗の文だけを出す」。失敗を飲み込むと、送信は後の確かめで止まるが、届くのが中止になり、出る文が一般の文に変わる
const GENERAL_FAILURE =
  "エラーが発生しました。時間をおいて、もう一度お試しください";

describe("#501 C1-確認 補い7回目 送る直前の取得の拒否の文", () => {
  it("#501 重大4（S-05）: 送る直前の取得だけが 409 CONFLICT なら、確認画面にその API の文を出し（一般の文ではない）、送らない", async () => {
    const counts = respondCounts({ count: 0 });
    const { user, sent } = arrange("S-05", {
      onReauth: () => counts.set({ status: 409, code: "CONFLICT" }),
    });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await screen.findByRole("dialog", { name: "再認証" });
    await passReauth(user);
    await waitFor(() => expect(sent.reauths).toBe(1));
    expect(await within(dialog).findByText("[UNIT_TEST_501]失敗")).toBeTruthy();
    expect(within(dialog).queryByText(GENERAL_FAILURE)).toBeNull();
    expect(counts.calls).toHaveLength(2);
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(screen.queryByText(DONE)).toBeNull();
    expect(screen.getByRole("dialog", { name: DIALOG })).toBe(dialog);
    expect(within(dialog).getByText("[UNIT_TEST_501]失敗")).toBeTruthy();
  });
});

// 補い8回目（重い検査の3回目の案5）：つないだ確認画面で、「もう一度読み込む」の取得中はそのボタンを押せない。
// 期待は設計書 docs/design/channels.md「画面の動き」の「やり直しの取得中（いま渡されている取得状態で要求が走っている間。累計の発行番号では決めない）は押せない」
describe.each(ENTRANCES)("#501 C1-確認 補い8回目 %s", (entrance) => {
  // 失敗の前に正常な結果があるか（前の結果を持ったまま取り直す形）の両方で確かめる
  it.each([
    ["最初の取得が失敗", 1],
    ["0人の後の定期の取得が失敗", 2],
  ] as const)(
    "#501 案5（%s）: 「もう一度読み込む」を押すと、その応答が届くまでボタンは押せず、要求は1件だけ。0人が届くとボタンは消え、確定できる",
    async (_label, failedCall) => {
      const counts = respondCounts((call) =>
        call === failedCall ? { status: 500, code: "INTERNAL" } : { count: 0 },
      );
      respondAdminChannel(() => adminChannel(1));
      const { user } = arrange(entrance);
      const dialog = await openArchive(user);
      if (failedCall === 2) {
        await within(dialog).findByRole("button", { name: "アーカイブ" });
        await advance(2100);
      }
      const retry = await within(dialog).findByRole("button", { name: RETRY });
      expect(within(dialog).getByText(UNKNOWN)).toBeTruthy();
      expect(retry).toHaveProperty("disabled", false);
      expect(counts.calls).toHaveLength(failedCall);
      const release = counts.hold();
      await user.click(retry);
      await waitFor(() => expect(counts.calls).toHaveLength(failedCall + 1));
      await waitFor(() =>
        expect(dialogButton(dialog, RETRY)).toHaveProperty("disabled", true),
      );
      await advance(3000);
      expect(dialogButton(dialog, RETRY)).toHaveProperty("disabled", true);
      expect(counts.calls).toHaveLength(failedCall + 1);
      release();
      await waitFor(() => expect(dialogButton(dialog, RETRY)).toBeNull());
      expect(within(dialog).queryByText(UNKNOWN)).toBeNull();
      expect(
        within(dialog).getByRole("button", { name: "アーカイブ" }),
      ).toHaveProperty("disabled", false);
    },
  );
});

// 補い9回目（独立確認の試験の案②）：送る直前の人数の取得だけが分からない失敗（500）で送信へ進み、送信の応答を待つ間に
// 確認画面へ出た「もう一度読み込む」を押す。期待は設計書 docs/design/channels.md 821行「送る直前の確認から送り終わるまで、人数を取らない」
// 「送る処理が失敗した……ときは……止める理由（halted）がなければ通常の取得へ戻す」と、820行「人数だけが分からない失敗……なら送る」
describe.each(ENTRANCES)("#501 C1-確認 補い9回目 %s", (entrance) => {
  it("#501 案②: 送信の応答を待つ間に「もう一度読み込む」を押しても、送り終わるまで人数を取らない。送信が失敗した後は通常の取得に戻る", async () => {
    const counts = respondCounts((call) =>
      call === 2 ? { status: 500, code: "INTERNAL" } : { count: 0 },
    );
    respondAdminChannel(() => adminChannel(1));
    let releasePost!: () => void;
    const posted = new Promise<Response>((resolve) => {
      releasePost = () =>
        resolve(
          HttpResponse.json(
            { code: "INTERNAL", message: "[UNIT_TEST_501]送信の失敗" },
            { status: 500 },
          ),
        );
    });
    onTestFinished(() => releasePost());
    const { user, sent } = arrange(entrance, {
      reauthenticatedAt: new Date().toISOString(),
      archive: () => posted,
    });
    const dialog = await openArchive(user);
    await user.click(
      await within(dialog).findByRole("button", { name: "アーカイブ" }),
    );
    await waitFor(() => expect(sent.archives).toHaveLength(1));
    expect(counts.calls).toHaveLength(2);
    const retry = await within(dialog).findByRole("button", { name: RETRY });
    expect(within(dialog).getByText(UNKNOWN)).toBeTruthy();
    expect(retry).toHaveProperty("disabled", false);
    await user.click(retry);
    await advance(5000);
    expect(counts.calls).toHaveLength(2);
    releasePost();
    expect(
      await within(dialog).findByText("[UNIT_TEST_501]送信の失敗"),
    ).toBeTruthy();
    await advance(2100);
    await waitFor(() => expect(counts.calls.length).toBeGreaterThan(2));
    expect(sent.archives).toHaveLength(1);
  });
});
