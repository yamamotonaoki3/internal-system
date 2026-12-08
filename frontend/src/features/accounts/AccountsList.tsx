import { useLayoutEffect, useRef, useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { useSignedInUserId } from "../auth";
import type { AccountListFilter } from "./account-api";
import { AccountInfoDialog } from "./AccountInfoDialog";
import { AccountsFilterForm } from "./AccountsFilterForm";
import { AccountsTable, type AccountOperation } from "./AccountsTable";
import { DeactivateDialog } from "./DeactivateDialog";
import { PasswordReissueDialog } from "./PasswordReissueDialog";
import { ReactivateDialog } from "./ReactivateDialog";
import { TransferDialog } from "./TransferDialog";
import { useAdminAccounts } from "./useAdminAccounts";

function keywordError(error: Error | null): string | undefined {
  if (error === null || !("status" in error) || error.status !== 422) return;
  if (!("code" in error) || error.code !== "VALIDATION_ERROR") return;
  if (
    "fields" in error &&
    Array.isArray(error.fields) &&
    error.fields.includes("q")
  ) {
    return error.message || "検索する言葉を確かめてください";
  }
}

type FocusReturn = {
  trigger: HTMLButtonElement | null;
  restored: boolean;
};

function restoreOperationFocus(
  trigger: HTMLButtonElement | null,
  list: HTMLElement | null,
): boolean {
  if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  if (trigger !== null && document.activeElement === trigger) return true;
  list?.focus();
  return false;
}

export function AccountsList() {
  const [filter, setFilter] = useState<AccountListFilter>({ state: "all" });
  const accounts = useAdminAccounts(filter);
  const signedInUserId = useSignedInUserId();
  const [operation, setOperation] = useState<AccountOperation | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const listRegion = useRef<HTMLElement>(null);
  const returnFocus = useRef<FocusReturn | null>(null);
  const fieldError = keywordError(accounts.error);

  useLayoutEffect(() => {
    const focus = returnFocus.current;
    if (operation !== null || focus === null) return;
    const { trigger } = focus;
    if (focus.restored) {
      if (accounts.isFetching) return;
      // 再有効化では、閉じた後の取得でフォーカス中のボタンが消える場合がある。
      if (
        trigger?.isConnected === false &&
        document.activeElement === document.body
      )
        listRegion.current?.focus();
      returnFocus.current = null;
      return;
    }
    if (
      restoreOperationFocus(trigger, listRegion.current) &&
      accounts.isFetching
    ) {
      focus.restored = true;
      return;
    }
    returnFocus.current = null;
  }, [operation, accounts.isFetching]);

  function apply(next: AccountListFilter) {
    if (
      next.q === filter.q &&
      next.department === filter.department &&
      next.state === filter.state
    ) {
      if (accounts.isError && !accounts.isFetching)
        void accounts.refetch({ cancelRefetch: false });
      return;
    }
    setFilter(next);
  }

  function select(next: AccountOperation) {
    setDone(null);
    setOperation(next);
  }

  function close() {
    returnFocus.current = {
      trigger: operation?.trigger ?? null,
      restored: false,
    };
    setOperation(null);
  }

  function finish(message: string) {
    close();
    setDone(message);
  }

  function listContent() {
    if (accounts.isPending) return <p role="status">読み込み中です</p>;
    if (accounts.isError) {
      if (fieldError !== undefined) return null;
      return (
        <>
          <Alert tone="error" role="alert">
            アカウントを取得できませんでした。時間をおいて、もう一度お試しください。
          </Alert>
          <Button
            variant="secondary"
            disabled={accounts.isFetching}
            onClick={() => void accounts.refetch({ cancelRefetch: false })}
          >
            再読み込み
          </Button>
        </>
      );
    }
    const items = accounts.data.pages.flatMap((page) => page.items);
    if (items.length === 0) {
      const filtered =
        filter.q !== undefined ||
        filter.department !== undefined ||
        filter.state !== "all";
      return (
        <p>
          {filtered
            ? "該当するアカウントがありません"
            : "アカウントがありません"}
        </p>
      );
    }
    return (
      <>
        <AccountsTable
          items={items}
          signedInUserId={signedInUserId}
          onSelect={select}
        />
        {accounts.hasNextPage && (
          <Button
            variant="secondary"
            disabled={accounts.isFetching}
            onClick={() =>
              void accounts.fetchNextPage({ cancelRefetch: false })
            }
          >
            次のページ
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      <AccountsFilterForm
        applied={filter}
        keywordError={fieldError}
        onApply={apply}
      />
      <section ref={listRegion} aria-label="アカウントの一覧" tabIndex={-1}>
        {done !== null && (
          <Alert tone="info" role="status">
            {done}
          </Alert>
        )}
        <div aria-busy={accounts.isFetching}>{listContent()}</div>
      </section>
      {/* 状態の切り替わりや再取得の失敗が起きても、操作中の入力と一時パスワードを保つ。 */}
      {operation?.kind === "info" && (
        <AccountInfoDialog
          account={operation.account}
          onClose={close}
          onDone={() => finish("社員情報を変更しました")}
        />
      )}
      {operation?.kind === "deactivate" && (
        <DeactivateDialog
          account={operation.account}
          onClose={close}
          onDone={() => finish("アカウントを無効化しました")}
        />
      )}
      {operation?.kind === "reactivate" && (
        <ReactivateDialog
          account={operation.account}
          onClose={close}
          onDone={() => finish("アカウントを再有効化しました")}
        />
      )}
      {operation?.kind === "reissue" && (
        <PasswordReissueDialog
          account={operation.account}
          onClose={close}
          onDone={() => finish("パスワードを再発行しました")}
        />
      )}
      {operation?.kind === "transfer" && (
        <TransferDialog
          account={operation.account}
          onClose={close}
          onDone={() => finish("アカウントを異動しました")}
        />
      )}
    </>
  );
}
