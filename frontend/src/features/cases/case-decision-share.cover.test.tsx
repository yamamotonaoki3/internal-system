// #561 AC-6（5-2 AC-15）：確認画面は、資格の喪失・ページの復元の確かめの間に画面を隠す境界（AccessLossBoundary）の包みの内側に出す。
// 返信一覧（読み上げの領域 role=log）の外に出しつつ、境界が包みを隠すと、確認画面（共有先・決定文）も一緒に隠れることを確かめる。
// ページの復元（bfcache）の守りは、main.tsx と同じ組み立て（test/page-restore-harness.tsx）で登録し、pagehide を合成する
// （合成したイベントは実際の bfcache の証拠ではない。実ブラウザの確かめは E2E と通しの試験）。データは架空（testuser_・[UNIT_TEST]）。
import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  caseId,
  caseNumberOf,
  caseRoomId,
  caseSummary,
  caseTitle,
  respondCases,
} from "../../test/case-handlers";
import {
  message,
  OTHER_AUTHOR,
  reply,
  respondReplies,
} from "../../test/message-handlers";
import {
  firePageHide,
  installRestoreGuardLikeMain,
  isCovered,
} from "../../test/page-restore-harness";
import { respondThreadReadOnly } from "../../test/thread-handlers";
import { renderInApp, respondSelf, SELF } from "../../test/thread-harness";
import { AccessLossBoundary } from "../access-loss";
import { ThreadPane } from "../threads";
import { caseKeys } from "./api/query-keys";
import { renderCaseDecisionShare } from "./index";

const N = 5613;
const PARENT = message(1, {
  roomId: caseRoomId(N),
  body: "[UNIT_TEST]561覆いの親",
});
const ANSWER = reply(PARENT, 2, {
  body: "[UNIT_TEST]561覆いの返信",
  author: OTHER_AUTHOR,
});

it("#561 AC-6: 確認画面は返信一覧の外で、境界の包みの内側に出て、ページを離れて包みが隠れると一緒に隠れる", async () => {
  respondSelf();
  respondThreadReadOnly();
  respondCases({ summaries: [caseSummary(N)] });
  respondReplies({
    parent: PARENT,
    replies: [ANSWER],
    caseRoom: true,
    caseId: caseId(N),
  });
  const { user, client } = renderInApp(
    <AccessLossBoundary>
      <ThreadPane
        parentMessageId={PARENT.id}
        renderReplyAction={renderCaseDecisionShare}
      />
    </AccessLossBoundary>,
    { path: `/threads?thread=${PARENT.id}` },
  );
  // 守りが対象にする案件（参加者の概要）を置いてから、main.tsx と同じ順で登録する
  client.setQueryData(caseKeys.summary(SELF.id, caseId(N)), caseSummary(N));
  installRestoreGuardLikeMain(client);
  await screen.findByText(ANSWER.body ?? "");
  await user.click(screen.getByRole("button", { name: /案件全体に共有/ }));
  const dialog = screen.getByRole("dialog", {
    name: "決定事項を案件全体に共有",
  });
  // 共有先は「{案件番号}　{件名}」。Testing Library は空白を半角1つにそろえて比べる
  await within(dialog).findByText(`${caseNumberOf(N)} ${caseTitle(N)}`);
  const log = screen.getByRole("log", { name: "返信一覧" });
  expect(log.contains(dialog)).toBe(false);
  const wrapper = screen.getByRole("region", { name: "スレッド" })
    .parentElement as HTMLElement;
  expect(wrapper.contains(dialog)).toBe(true);
  expect(isCovered(wrapper)).toBe(false);

  firePageHide();
  // 守りが包みを隠し、確認画面（決定文の入力欄）も包みの中にある
  expect(isCovered(wrapper)).toBe(true);
  const box = within(dialog).getByRole("textbox", {
    name: "決定文",
    hidden: true,
  });
  expect(box.closest("[hidden]")).toBe(wrapper);
});
