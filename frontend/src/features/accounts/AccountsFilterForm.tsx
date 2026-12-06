import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import {
  ACCOUNT_LIST_NO_DEPARTMENT,
  ACCOUNT_LIST_STATES,
  type AccountListState,
} from "../../../../shared/account-rules";
import { SEARCH_KEYWORD_MAX_LENGTH } from "../../../../shared/search-rules";
import { Button } from "../../components/Button";
import { SelectField } from "../../components/SelectField";
import { TextField } from "../../components/TextField";
import { fetchDepartmentOptions, type AccountListFilter } from "./account-api";
import { accountKeys } from "./query-keys";

const STATE_LABELS: Record<AccountListState, string> = {
  all: "すべて",
  active: "有効",
  inactive: "無効",
};

type Props = {
  applied: AccountListFilter;
  keywordError?: string;
  onApply: (filter: AccountListFilter) => void;
};

export function AccountsFilterForm({ applied, keywordError, onApply }: Props) {
  const [keyword, setKeyword] = useState("");
  const [department, setDepartment] = useState("");
  const [state, setState] = useState<AccountListState>("all");
  const [localError, setLocalError] = useState<string>();
  const departments = useQuery({
    queryKey: accountKeys.departmentOptions,
    queryFn: fetchDepartmentOptions,
    retry: false,
  });
  const q = keyword.trim();

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (q.length > SEARCH_KEYWORD_MAX_LENGTH) {
      setLocalError(
        `検索する言葉は${SEARCH_KEYWORD_MAX_LENGTH}文字以内で入力してください`,
      );
      return;
    }
    setLocalError(undefined);
    onApply({ q: q || undefined, department: department || undefined, state });
  }

  return (
    <form className="mb-4" onSubmit={apply}>
      <div className="grid min-w-0 gap-x-4 md:grid-cols-3">
        <TextField
          label="ユーザーIDか表示名で検索"
          value={keyword}
          onChange={(event) => {
            setKeyword(event.currentTarget.value);
            setLocalError(undefined);
          }}
          error={localError ?? (q === applied.q ? keywordError : undefined)}
        />
        <SelectField
          label="所属部署"
          value={department}
          onChange={(event) => setDepartment(event.currentTarget.value)}
          hint={
            departments.isError
              ? "所属部署の候補を取得できませんでした。"
              : undefined
          }
        >
          <option value="">すべて</option>
          <option value={ACCOUNT_LIST_NO_DEPARTMENT}>所属なし</option>
          {departments.data?.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="状態"
          value={state}
          onChange={(event) => {
            const next = ACCOUNT_LIST_STATES.find(
              (value) => value === event.currentTarget.value,
            );
            if (next !== undefined) setState(next);
          }}
        >
          {ACCOUNT_LIST_STATES.map((value) => (
            <option key={value} value={value}>
              {STATE_LABELS[value]}
            </option>
          ))}
        </SelectField>
      </div>
      <Button type="submit">検索</Button>
    </form>
  );
}
