import type { ReactNode } from "react";
import { Button } from "../../components/Button";
import { RowActionsMenu } from "../../components/RowActionsMenu";
import type { AccountListItem } from "./account-api";

const COLUMNS = {
  loginId: "社員ID",
  displayName: "表示名",
  department: "所属部署",
  email: "メールアドレス",
  extension: "内線番号",
  jobTitle: "役職",
  active: "状態",
  actions: "操作",
} as const;

const ACTION_LABELS = {
  info: "情報を変更",
  transfer: "異動",
  reissue: "再発行",
  deactivate: "無効化",
  reactivate: "再有効化",
} as const;

type Action = keyof typeof ACTION_LABELS;
export type AccountOperation = {
  kind: Action;
  account: AccountListItem;
  trigger: HTMLButtonElement | null;
};

type ActionsProps = {
  account: AccountListItem;
  isOwnAccount: boolean;
  onSelect: (operation: AccountOperation) => void;
};

function AccountActions({ account, isOwnAccount, onSelect }: ActionsProps) {
  const actions: Action[] = account.active
    ? ["info", "transfer"]
    : ["reactivate"];
  if (account.active && !isOwnAccount) actions.push("reissue", "deactivate");
  const buttonLabel = (kind: Action) =>
    `${account.loginId}${kind === "info" ? "の" : kind === "reissue" ? "のパスワードを" : "を"}${ACTION_LABELS[kind]}`;

  function selectFromMenu(kind: Action) {
    // RowActionsMenu は項目を実行する前に、開いたボタンへフォーカスを戻す。
    const focused = document.activeElement;
    const trigger = focused instanceof HTMLButtonElement ? focused : null;
    onSelect({ kind, account, trigger });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 max-md:flex-row-reverse">
      <div className="md:hidden">
        <RowActionsMenu
          label={`${account.loginId}の操作`}
          actions={actions.map((kind) => ({
            label: ACTION_LABELS[kind],
            ariaLabel: buttonLabel(kind),
            onSelect: () => selectFromMenu(kind),
          }))}
        />
      </div>
      <div
        className={
          account.active ? "flex flex-wrap gap-2 max-md:hidden" : "flex gap-2"
        }
      >
        {actions.map((kind) => (
          <Button
            key={kind}
            variant={kind === "deactivate" ? "danger" : "secondary"}
            aria-label={buttonLabel(kind)}
            onClick={(event) =>
              onSelect({ kind, account, trigger: event.currentTarget })
            }
          >
            {ACTION_LABELS[kind]}
          </Button>
        ))}
      </div>
    </div>
  );
}

function AccountCell({
  column,
  children,
}: {
  column: keyof typeof COLUMNS;
  children: ReactNode;
}) {
  return (
    <td className="p-2 align-top max-md:block max-md:break-all">
      <span className="mr-1 font-bold md:hidden">{COLUMNS[column]}</span>
      {children}
    </td>
  );
}

type Props = {
  items: readonly AccountListItem[];
  signedInUserId: string | undefined;
  onSelect: (operation: AccountOperation) => void;
};

export function AccountsTable({ items, signedInUserId, onSelect }: Props) {
  return (
    <div className="mb-4 md:overflow-x-auto">
      <table className="w-full border-collapse text-left max-md:block">
        <thead className="max-md:sr-only">
          <tr>
            {Object.values(COLUMNS).map((column) => (
              <th key={column} scope="col" className="p-2">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="max-md:block">
          {items.map((account) => (
            <tr
              key={account.id}
              className="border-t border-border-strong max-md:mb-3 max-md:block max-md:rounded-md max-md:border"
            >
              <AccountCell column="loginId">{account.loginId}</AccountCell>
              <AccountCell column="displayName">
                {account.displayName}
              </AccountCell>
              <AccountCell column="department">
                {account.department?.name ?? ""}
              </AccountCell>
              <AccountCell column="email">{account.email}</AccountCell>
              <AccountCell column="extension">
                {account.extension ?? ""}
              </AccountCell>
              <AccountCell column="jobTitle">
                {account.jobTitle ?? ""}
              </AccountCell>
              <AccountCell column="active">
                <span>{account.active ? "有効" : "無効"}</span>
              </AccountCell>
              <AccountCell column="actions">
                <AccountActions
                  account={account}
                  isOwnAccount={account.id === signedInUserId}
                  onSelect={onSelect}
                />
              </AccountCell>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
