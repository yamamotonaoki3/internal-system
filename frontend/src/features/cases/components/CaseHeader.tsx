// S-17 のヘッダー（件名の見出しと概要の項目）。参加者・非参加者の両方に出す。
import { RegisterToPersonalSpaceButton } from "../../personal-space";
import type { CaseSummary, TodoProgress } from "../api/case-api";
import { CaseSummaryFacts } from "./CaseSummaryFacts";

export function CaseHeader({
  item,
  progress,
}: {
  item: CaseSummary;
  /** TODO の進捗（出どころは CaseSummaryFacts の説明のとおり） */
  progress: TodoProgress | undefined;
}) {
  return (
    <header className="mb-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h1 className="text-2xl font-bold">{item.title}</h1>
        {item.isParticipant && (
          <RegisterToPersonalSpaceButton
            key={item.id}
            targetType="case"
            targetId={item.id}
            targetLabel={`案件「${item.title}」`}
          />
        )}
      </div>
      <CaseSummaryFacts item={item} progress={progress} />
    </header>
  );
}
