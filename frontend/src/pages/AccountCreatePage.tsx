// S-23 アカウント登録（個別）。初期パスワードは useOneTimeSecret で一度だけ保持し、離脱や続けて登録で捨てる。
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Alert } from "../components/Alert";
import { Button } from "../components/Button";
import { fetchDepartmentOptions } from "../features/accounts/account-api";
import { AccountForm } from "../features/accounts/AccountForm";
import { accountKeys } from "../features/accounts/query-keys";
import { useOneTimeSecret } from "../features/accounts/useOneTimeSecret";
import { InitialPasswordNotice } from "../features/setup/components/InitialPasswordNotice";

export function AccountCreatePage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const departments = useQuery({
    queryKey: accountKeys.departmentOptions,
    queryFn: fetchDepartmentOptions,
    retry: false,
  });
  const { registered, show, clear } = useOneTimeSecret();
  const [focusOnMount, setFocusOnMount] = useState(false);

  return (
    <section className="mx-auto max-w-3xl rounded-lg bg-surface p-4 md:p-6">
      <h1 className="mb-4 text-2xl font-bold">アカウント登録</h1>
      {registered !== null ? (
        <InitialPasswordNotice
          loginId={registered.loginId}
          initialPassword={registered.initialPassword}
          proceedLabel="一覧へ戻る"
          secondaryAction={{
            label: "続けて登録",
            onClick: () => {
              setFocusOnMount(true);
              clear();
            },
          }}
          onProceed={() => {
            clear();
            void navigate("/accounts", { state: { registered: true } });
          }}
        />
      ) : (
        <>
          {departments.isPending && <p role="status">読み込み中です</p>}
          {departments.isError && (
            <Alert className="mb-4" tone="error" role="alert">
              <p className="mb-3">所属部署の候補を取得できませんでした。</p>
              <Button
                variant="secondary"
                disabled={departments.isFetching}
                onClick={() => void departments.refetch()}
              >
                再試行
              </Button>
            </Alert>
          )}
          {departments.data !== undefined && (
            <AccountForm
              departments={departments.data}
              focusOnMount={focusOnMount}
              onIssued={() =>
                void queryClient.invalidateQueries({
                  queryKey: accountKeys.list,
                })
              }
              onRegistered={show}
            />
          )}
        </>
      )}
    </section>
  );
}
