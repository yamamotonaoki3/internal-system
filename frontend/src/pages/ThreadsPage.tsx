// S-35 スレッド一覧（/threads）。自分が関わるスレッドの一覧と、開いているスレッド（S-07）を並べる。
// 案件のスレッドへの返信でも添付の公開範囲を選べるよう、案件の設定を渡す（出すかは、返信の取得の応答で案件の部屋かを見て決まる）。
// 案件のスレッドの返信には「案件全体に共有」を出す（#561。案件の部屋でなければ何も出さない）。
import { useLocation } from "react-router";
import { Alert } from "../components/Alert";
import {
  CASE_ATTACHMENT_PUBLICATION,
  renderCaseDecisionShare,
} from "../features/cases";
import {
  cameFromThreadAccessLoss,
  ThreadList,
  ThreadPane,
  useThreadParam,
} from "../features/threads";

export function ThreadsPage() {
  const { parentMessageId } = useThreadParam();
  const lost = cameFromThreadAccessLoss(useLocation().state);
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 md:flex-row md:items-start">
      <section className="min-w-0 flex-1 rounded-lg bg-surface p-4 md:p-6">
        <h1 className="mb-4 text-2xl font-bold">スレッド</h1>
        {lost && (
          <Alert tone="info" role="status">
            このスレッドを表示できなくなったため、閉じました
          </Alert>
        )}
        <ThreadList />
      </section>
      {parentMessageId !== null && (
        <ThreadPane
          parentMessageId={parentMessageId}
          publication={CASE_ATTACHMENT_PUBLICATION}
          renderReplyAction={renderCaseDecisionShare}
          closeOnAccessLoss
        />
      )}
    </div>
  );
}
