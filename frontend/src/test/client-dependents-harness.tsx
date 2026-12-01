import { useQuery } from "@tanstack/react-query";
import { fetchClientChoices } from "../features/case-requests/api/case-request-api";
import { caseRequestChoiceKeys } from "../features/case-requests/api/query-keys";

export { clientKeys } from "../features/clients/query-keys";

// #409：画面のテストから API 層を直接参照せず、申請と同じ取得先・キーで、開いている候補の更新を確かめる。
export function ClientChoicesProbe() {
  const choices = useQuery({
    queryKey: caseRequestChoiceKeys.clients,
    queryFn: fetchClientChoices,
    retry: false,
  });
  return (
    <section aria-label="申請の取引先候補（テスト用）">
      {choices.isPending ? (
        <p role="status">候補を読み込み中です</p>
      ) : choices.isError ? (
        <p role="alert">候補を取得できませんでした</p>
      ) : choices.data.length === 0 ? (
        <p>候補はありません</p>
      ) : (
        <ul>
          {choices.data.map((choice) => (
            <li key={choice.id}>{choice.name}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
