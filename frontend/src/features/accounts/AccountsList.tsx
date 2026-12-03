// S-22 の一覧。ユーザーIDの順にカーソルで続きを取得する。本名は取得しない（サーバーが返さない）。
// 行の操作：有効な行に「情報を変更」「異動」「無効化」（無効化は自分の行を除く）、無効な行に「再有効化」。
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { useSignedInUserId } from "../auth";
import { fetchAdminAccounts, type AccountListItem } from "./account-api";
import { AccountInfoDialog } from "./AccountInfoDialog";
import { DeactivateDialog } from "./DeactivateDialog";
import { accountKeys } from "./query-keys";
import { ReactivateDialog } from "./ReactivateDialog";
import { TransferDialog } from "./TransferDialog";

const COLUMNS = [
  "社員ID",
  "表示名",
  "所属部署",
  "メールアドレス",
  "内線番号",
  "役職",
  "状態",
  "操作",
] as const;

type Operation = {
  kind: "deactivate" | "reactivate" | "transfer" | "info";
  account: AccountListItem;
};

export function AccountsList() {
  const accounts = useInfiniteQuery({
    queryKey: accountKeys.list,
    queryFn: ({ pageParam }) => fetchAdminAccounts(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const signedInUserId = useSignedInUserId();
  const [operation, setOperationState] = useState<Operation | null>(null);
  // 完了のメッセージ。次の操作を始めたら消す（時間では消さない）
  const [done, setDone] = useState<string | null>(null);
  const setOperation = (next: Operation) => {
    setDone(null);
    setOperationState(next);
  };
  const finish = (message: string) => {
    setOperationState(null);
    setDone(message);
  };

  // ダイアログは一覧の状態の分岐の外に置く（再取得の失敗・読み込み中でも、一時パスワードの表示や入力を失わない）
  function listContent() {
    if (accounts.isPending) return <p role="status">読み込み中です</p>;
    if (accounts.isError)
      return (
        <Alert tone="error" role="alert">
          アカウントを取得できませんでした。時間をおいて、もう一度お試しください。
        </Alert>
      );
    const items = accounts.data.pages.flatMap((page) => page.items);
    if (items.length === 0) return <p>アカウントがありません</p>;
    return (
      <>
        <div className="mb-4 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr>
                {COLUMNS.map((column) => (
                  <th key={column} scope="col" className="p-2">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((account) => (
                <tr key={account.id} className="border-t border-border-strong">
                  <td className="p-2">{account.loginId}</td>
                  <td className="p-2">{account.displayName}</td>
                  <td className="p-2">{account.department?.name ?? ""}</td>
                  <td className="p-2">{account.email}</td>
                  <td className="p-2">{account.extension ?? ""}</td>
                  <td className="p-2">{account.jobTitle ?? ""}</td>
                  <td className="p-2">{account.active ? "有効" : "無効"}</td>
                  <td className="p-2">
                    {account.active ? (
                      <div className="flex gap-2">
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setOperation({ kind: "info", account })
                          }
                        >
                          情報を変更
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setOperation({ kind: "transfer", account })
                          }
                        >
                          異動
                        </Button>
                        {account.id !== signedInUserId && (
                          <Button
                            variant="danger"
                            onClick={() =>
                              setOperation({ kind: "deactivate", account })
                            }
                          >
                            無効化
                          </Button>
                        )}
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        onClick={() =>
                          setOperation({ kind: "reactivate", account })
                        }
                      >
                        再有効化
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {accounts.hasNextPage && (
          <Button
            variant="secondary"
            disabled={accounts.isFetchingNextPage}
            onClick={() => void accounts.fetchNextPage()}
          >
            次のページ
          </Button>
        )}
      </>
    );
  }

  return (
    <>
      {done !== null && (
        <Alert tone="info" role="status">
          {done}
        </Alert>
      )}
      {listContent()}
      {operation?.kind === "info" && (
        <AccountInfoDialog
          account={operation.account}
          onClose={() => setOperationState(null)}
          onDone={() => finish("社員情報を変更しました")}
        />
      )}
      {operation?.kind === "deactivate" && (
        <DeactivateDialog
          account={operation.account}
          onClose={() => setOperationState(null)}
          onDone={() => finish("アカウントを無効化しました")}
        />
      )}
      {operation?.kind === "reactivate" && (
        <ReactivateDialog
          account={operation.account}
          onClose={() => setOperationState(null)}
          onDone={() => finish("アカウントを再有効化しました")}
        />
      )}
      {operation?.kind === "transfer" && (
        <TransferDialog
          account={operation.account}
          onClose={() => setOperationState(null)}
          onDone={() => finish("アカウントを異動しました")}
        />
      )}
    </>
  );
}
