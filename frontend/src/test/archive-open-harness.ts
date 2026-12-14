// #500：開いているチャンネルがアーカイブされた場面の MSW（架空のデータのみ）。
// 詳細（EP-2-06）の状態を持ち、応答の保留・失敗を切り替えられる。一覧・返信の側は message-handlers の archived を切り替える。
import { http, HttpResponse } from "msw";
import { apiErrorResponse } from "./message-handlers";
import { server } from "./server";
import { SELF } from "./thread-harness";

export type DetailServer = {
  archived: boolean;
  readOnly: boolean;
  joined: boolean;
  canArchive: boolean;
  canRename: boolean;
  /** 次の GET からずっと、この状態で失敗させる（null なら成功） */
  failStatus: number | null;
  /** 解除するまで、詳細の応答を保留する */
  hold: Promise<void> | null;
  /** GET の回数 */
  reads: number;
};

export function respondChannelDetail(
  roomId: string,
  initial: Partial<
    Pick<DetailServer, "archived" | "readOnly" | "joined" | "canArchive">
  > = {},
): DetailServer {
  const state: DetailServer = {
    archived: initial.archived ?? false,
    readOnly: initial.readOnly ?? false,
    joined: initial.joined ?? true,
    canArchive: initial.canArchive ?? false,
    canRename: false,
    failStatus: null,
    hold: null,
    reads: 0,
  };
  server.use(
    http.get(`/api/channels/${roomId}`, async () => {
      state.reads += 1;
      if (state.hold !== null) await state.hold;
      if (state.failStatus !== null)
        return apiErrorResponse(
          state.failStatus,
          state.failStatus === 404 ? "NOT_FOUND" : "INTERNAL_ERROR",
          "[UNIT_TEST] 詳細の失敗",
        );
      return HttpResponse.json({
        id: roomId,
        roomId,
        name: "[UNIT_TEST] #500 チャンネル",
        description: "",
        visibility: "public",
        departmentId: null,
        joined: state.joined,
        canPost: state.joined && !state.archived && !state.readOnly,
        readOnly: state.readOnly,
        archived: state.archived,
        isCaseChannel: false,
        caseId: null,
        moderation: null,
        version: 1,
        manage: {
          canRename: state.canRename,
          canEditDescription: false,
          canArchive: state.canArchive,
        },
        ...(state.joined
          ? {
              memberCount: 1,
              members: [{ id: SELF.id, displayName: "testuser_500_member" }],
            }
          : {}),
      });
    }),
  );
  return state;
}

/** 部屋の既読（PUT）を数える。failTimes 回だけ 500 にする */
export function respondRoomRead(
  roomId: string,
  options: { failTimes?: number } = {},
) {
  const reads: string[] = [];
  let failures = options.failTimes ?? 0;
  server.use(
    http.put(`/api/rooms/${roomId}/read-position`, async ({ request }) => {
      const { lastReadMessageId } = (await request.json()) as {
        lastReadMessageId: string;
      };
      reads.push(lastReadMessageId);
      if (failures > 0) {
        failures -= 1;
        return apiErrorResponse(500, "INTERNAL_ERROR");
      }
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return reads;
}
