// #501 C1-確認 補い3回目（コードレビュー1回目の統括判断 2026-12-27 の重大3。計画書 4.4 の86行「文書の保護中は送らず反映しない」）：
// S-05 のアーカイブの確認で、送る直前の人数の要求を待つ間に、文書が保護の状態（復元の確認中・資格の喪失による再読み込み待ち）に入ったら、
// 人数の答えが届いても送らない。保護が解けた後も、前の確定を自動で送らない。同じ本人と対象と確かめられたら、通常の人数の取得だけが戻る。
// 守り（page-restore-guard）は main.tsx と同じ組み立て（test/page-restore-harness.tsx）で登録し、pagehide・pageshow は合成する（実際の bfcache の証拠ではない）。
// 再読み込みの入口は、test/setup.ts の差し替えを外して本物を使う（読み込み直し自体は browser-location の差し替えで止める）。
// 入口の状態はファイルの中で持ち越す（再読み込み待ちは idle に戻らない）ため、再読み込み待ちの試験は最後に置く。
// データはすべて架空（testuser_001・E2E_TEST_143b管理001・[E2E_TEST]・[UNIT_TEST_501]）。
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { MemoryRouter, Route, Routes } from "react-router";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  getAccessLossReloadState,
  requestAccessLossReload,
} from "./features/access-loss";
import { getPageRestoreState } from "./features/access-loss/page-restore-guard";
import { ReauthProvider } from "./features/auth/ReauthProvider";
import { ChannelDetailView } from "./features/channels";
import { ChannelsPage } from "./pages/ChannelsPage";
import { TEST_PASSWORD } from "./test/auth-handlers";
import {
  adminChannelId,
  adminChannelName,
  respondManageWrites,
} from "./test/channel-admin-handlers";
import { respondChannels } from "./test/channel-handlers";
import { respondMessages } from "./test/message-handlers";
import {
  RESTORE_USER,
  cacheParticipantSummary,
  firePageHide,
  firePageShow,
  gate,
  installRestoreGuardLikeMain,
  newRestoreClient,
  renderInBoundary,
  respondRestoreWorld,
} from "./test/page-restore-harness";
import { server } from "./test/server";

// test/setup.ts の入口の差し替えを外し、本物の再読み込みの入口を使う（読み込み直し自体はしない）
vi.unmock("./features/access-loss/reload-after-access-loss");
vi.mock("./features/access-loss/browser-location", () => ({
  reloadPage: vi.fn(),
  replacePage: vi.fn(),
}));

const ID = adminChannelId(1);
const NAME = adminChannelName(1);
const VERSION = 3;
const DIALOG = `チャンネル「${NAME}」をアーカイブしますか`;
const DONE = /アーカイブしました/;

/** 人数の取得。hold() の後に届いた要求は、返した関数を呼ぶまで保留する（0人を返す） */
function respondCounts() {
  let held: Promise<void> | null = null;
  const calls: string[] = [];
  server.use(
    http.get("/api/channels/:channelId/composers", async ({ params }) => {
      calls.push(String(params.channelId));
      const waiting = held;
      if (waiting !== null) await waiting;
      return HttpResponse.json({ count: 0 });
    }),
  );
  return {
    calls,
    hold: () => {
      const paused = gate();
      held = paused.promise;
      onTestFinished(() => paused.release());
      return () => {
        if (held === paused.promise) held = null;
        paused.release();
      };
    },
  };
}

/** S-05 の詳細（参加中・投稿可・アーカイブできる通常のチャンネル） */
function respondDetail() {
  server.use(
    http.get("/api/channels/:channelId", ({ params }) =>
      String(params.channelId) === ID
        ? HttpResponse.json({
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
            canPost: true,
            readOnly: false,
            archived: false,
            memberCount: 1,
            members: [
              { id: RESTORE_USER.id, displayName: RESTORE_USER.displayName },
            ],
            version: VERSION,
            manage: {
              canRename: true,
              canEditDescription: true,
              canArchive: true,
            },
          })
        : HttpResponse.json(
            { code: "NOT_FOUND", message: "[UNIT_TEST_501]なし" },
            { status: 404 },
          ),
    ),
  );
  respondMessages([]);
  respondChannels([]);
}

/**
 * 保護の境界（AccessLossBoundary）の中に S-05 を描画し、アーカイブを0人で確定して再認証を通す。
 * 再認証の応答の時点から人数の要求を保留し、送る直前の人数の要求が届くまで待つ。返した release で、その要求に0人を返す
 */
async function confirmAndHoldBeforeSend(
  client: ReturnType<typeof newRestoreClient>,
) {
  const counts = respondCounts();
  const sent = respondManageWrites();
  let release: (() => void) | null = null;
  let atReauth = 0;
  server.use(
    http.post("/api/auth/reauthenticate", () => {
      sent.reauths += 1;
      release = counts.hold();
      atReauth = counts.calls.length;
      return HttpResponse.json({ reauthenticatedAt: new Date().toISOString() });
    }),
  );
  respondDetail();
  renderInBoundary(
    client,
    <MemoryRouter initialEntries={[`/channels/${ID}`]}>
      <ReauthProvider>
        <Routes>
          <Route
            path="/channels/:channelId"
            element={<ChannelDetailView channelId={ID} />}
          />
          <Route path="/channels" element={<ChannelsPage />} />
        </Routes>
      </ReauthProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await user.click(
    await screen.findByRole("button", { name: `${NAME}の操作` }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "アーカイブ" }));
  const dialog = await screen.findByRole("dialog", { name: DIALOG });
  await user.click(
    await within(dialog).findByRole("button", { name: "アーカイブ" }),
  );
  const reauth = await screen.findByRole("dialog", { name: "再認証" });
  await user.type(within(reauth).getByLabelText("パスワード"), TEST_PASSWORD);
  await user.click(within(reauth).getByRole("button", { name: "再認証" }));
  await waitFor(() => expect(sent.reauths).toBe(1));
  await waitFor(() => expect(counts.calls.length).toBeGreaterThan(atReauth));
  return {
    counts,
    sent,
    dialog,
    releaseCount: () => release?.(),
  };
}

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("#501 C1-確認 補い3回目 重大3 文書の保護中は、前の確定を送らない（S-05）", () => {
  it("#501 重大3: 送る直前の人数の要求を待つ間に復元の確認（verifying）に入ったら、0人が届いても送らない。同じ本人と対象と確かめられた後も自動では送らず、通常の取得だけが戻る", async () => {
    const client = newRestoreClient();
    const world = respondRestoreWorld();
    world.addCase(1);
    cacheParticipantSummary(client, 1);
    installRestoreGuardLikeMain(client);
    const { counts, sent, releaseCount } =
      await confirmAndHoldBeforeSend(client);
    const session = gate();
    onTestFinished(() => session.release());
    world.session.gates.push(session.promise);
    firePageHide();
    firePageShow();
    expect(getPageRestoreState()).toBe("verifying");
    releaseCount();
    await advance(1000);
    expect(sent.archives).toHaveLength(0);
    session.release();
    await waitFor(() => expect(getPageRestoreState()).toBe("idle"));
    await advance(6000);
    expect(sent.archives).toHaveLength(0);
    expect(screen.queryByText(DONE)).toBeNull();
    const before = counts.calls.length;
    await advance(2100);
    await waitFor(() => expect(counts.calls.length).toBeGreaterThan(before));
    expect(sent.archives).toHaveLength(0);
  });

  // 再読み込み待ちは idle に戻らないため、このファイルの最後に置く
  it("#501 重大3: 送る直前の人数の要求を待つ間に、資格の喪失による再読み込み待ち（waiting）に入ったら、0人が届いても送らない", async () => {
    const client = newRestoreClient();
    respondRestoreWorld();
    const { sent, releaseCount } = await confirmAndHoldBeforeSend(client);
    act(() => {
      void requestAccessLossReload(client, {
        ownerId: RESTORE_USER.id,
        reason: "lost",
      });
    });
    expect(getAccessLossReloadState()).toBe("waiting");
    releaseCount();
    await advance(1000);
    expect(sent.archives).toHaveLength(0);
    expect(screen.queryByText(DONE)).toBeNull();
  });
});
