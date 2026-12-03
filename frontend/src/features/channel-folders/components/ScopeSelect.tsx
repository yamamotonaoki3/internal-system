import { SelectField } from "../../../components/SelectField";

export type FolderScopeOption = { id: string; name: string };
export function ScopeSelect({
  options,
  value,
  onChange,
}: {
  options: readonly FolderScopeOption[];
  value: string;
  onChange: (scope: string) => void;
}) {
  return (
    <SelectField
      label="管理対象"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </SelectField>
  );
}
