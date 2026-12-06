// オーナーの選択欄と、必要なときだけ出す元部署の後任の選択欄（部署作成とオーナー変更で共通）。
import { useState, type Ref } from "react";
import { SelectField } from "../../components/SelectField";
import { TextField } from "../../components/TextField";
import type { OwnerCandidate } from "./department-api";
import {
  filterOwnerCandidates,
  needsSuccessor,
  successorCandidates,
} from "./owner-selection";

type Props = {
  ownerLabel: string;
  /** 先頭に出す「指名しない」の選択肢の文。省略すると、必ず誰かを選ぶ */
  noneLabel?: string;
  candidates: readonly OwnerCandidate[];
  candidatesReady: boolean;
  ownerUserId: string;
  successorUserId: string;
  ownerError?: string;
  successorError?: string;
  ownerRef?: Ref<HTMLSelectElement>;
  successorRef?: Ref<HTMLSelectElement>;
  onOwnerChange: (userId: string) => void;
  onSuccessorChange: (userId: string) => void;
};

type CandidateSelectProps = {
  label: string;
  noneLabel?: string;
  candidates: readonly OwnerCandidate[];
  candidatesReady: boolean;
  selectedId: string;
  error?: string;
  selectRef?: Ref<HTMLSelectElement>;
  onChange: (userId: string) => void;
};

function CandidateSelect({
  label,
  noneLabel = "選択してください",
  candidates,
  candidatesReady,
  selectedId,
  error,
  selectRef,
  onChange,
}: CandidateSelectProps) {
  const [keyword, setKeyword] = useState("");
  const matches = filterOwnerCandidates(candidates, keyword, selectedId);
  return (
    <>
      <TextField
        type="search"
        label={`${label}を探す（社員ID・表示名）`}
        value={keyword}
        onChange={(event) => setKeyword(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing)
            event.preventDefault();
        }}
      />
      {candidatesReady && matches.length === 0 && keyword.trim() !== "" && (
        <p className="mb-2 text-sm" role="status">
          該当する社員がいません
        </p>
      )}
      <SelectField
        ref={selectRef}
        label={label}
        value={selectedId}
        error={error}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <option value="">{noneLabel}</option>
        {matches.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {`${candidate.displayName}（${candidate.loginId}）`}
          </option>
        ))}
      </SelectField>
    </>
  );
}

export function OwnerSelectFields({
  ownerLabel,
  noneLabel,
  candidates,
  candidatesReady,
  ownerUserId,
  successorUserId,
  ownerError,
  successorError,
  ownerRef,
  successorRef,
  onOwnerChange,
  onSuccessorChange,
}: Props) {
  const owner = candidates.find((candidate) => candidate.id === ownerUserId);
  const successors = successorCandidates(owner, candidates);
  return (
    <>
      <CandidateSelect
        label={ownerLabel}
        candidates={candidates}
        candidatesReady={candidatesReady}
        noneLabel={noneLabel}
        selectedId={ownerUserId}
        error={ownerError}
        selectRef={ownerRef}
        onChange={(id) => {
          onOwnerChange(id);
          onSuccessorChange("");
        }}
      />
      {needsSuccessor(owner) && (
        <CandidateSelect
          key={ownerUserId}
          label="元部署の後任"
          candidates={successors}
          candidatesReady={candidatesReady}
          selectedId={successorUserId}
          error={successorError}
          selectRef={successorRef}
          onChange={onSuccessorChange}
        />
      )}
    </>
  );
}
