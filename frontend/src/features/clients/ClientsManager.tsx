import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { clientSearchSchema } from "../../../../shared/client-rules";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { isConflictError, type ApiError } from "../../services/api-client";
import { useSignedInUserId } from "../auth";
import {
  changeClientCode,
  createClient,
  deactivateClient,
  fetchAdminClients,
  renameClient,
  type AdminClient,
  type Client,
  type ClientListOptions,
} from "./client-api";
import { ClientForm } from "./ClientForm";
import { invalidateClientDependents } from "./invalidate-client-dependents";
import { clientKeys } from "./query-keys";

type Editor =
  | { kind: "create" }
  | { kind: "rename"; client: Client }
  | { kind: "code"; client: Client };
type ClientAction =
  | { kind: "create"; code: string; name: string }
  | { kind: "rename"; client: Client; name: string }
  | { kind: "code"; client: Client; code: string }
  | { kind: "deactivate"; client: Client };

const EDITOR_TITLES: Record<Editor["kind"], string> = {
  create: "取引先の登録",
  rename: "取引先名の変更",
  code: "取引先コードの変更",
};
const CODE_LOCK_LABELS: Record<NonNullable<AdminClient["codeLock"]>, string> = {
  reserved: "社内の取引先のため変更不可",
  in_use: "案件で使用中のため変更不可",
  number_issued: "案件番号の発行済みのため変更不可",
};

function EditorForm({
  editor,
  onSave,
  onCancel,
}: {
  editor: Editor;
  onSave: (action: ClientAction) => Promise<void>;
  onCancel: () => void;
}) {
  if (editor.kind === "create")
    return (
      <ClientForm
        key="create"
        mode="create"
        onSave={(values) => onSave({ kind: "create", ...values })}
        onCancel={onCancel}
      />
    );
  if (editor.kind === "rename")
    return (
      <ClientForm
        key={`rename:${editor.client.id}`}
        mode="rename"
        client={editor.client}
        onSave={(values) =>
          onSave({ kind: "rename", client: editor.client, ...values })
        }
        onCancel={onCancel}
      />
    );
  return (
    <ClientForm
      key={`code:${editor.client.id}`}
      mode="code"
      client={editor.client}
      onSave={(values) =>
        onSave({ kind: "code", client: editor.client, ...values })
      }
      onCancel={onCancel}
    />
  );
}

function CellLabel({ children }: { children: string }) {
  return <span className="mr-1 font-bold md:hidden">{children}：</span>;
}

export function ClientsManager() {
  const queryClient = useQueryClient();
  const userId = useSignedInUserId();
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [status, setStatus] = useState<ClientListOptions["status"]>("all");
  const [cursor, setCursor] = useState<string>();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const clients = useQuery({
    queryKey: clientKeys.admin(search, status ?? "all", cursor),
    queryFn: () =>
      fetchAdminClients({ q: search || undefined, status, cursor }),
    retry: false,
  });

  const update = useMutation({
    mutationFn: async (action: ClientAction) => {
      if (action.kind === "create")
        return createClient({ code: action.code, name: action.name });
      if (action.kind === "rename")
        return renameClient(action.client.id, {
          name: action.name,
          version: action.client.version,
        });
      if (action.kind === "code")
        return changeClientCode(action.client.id, {
          code: action.code,
          version: action.client.version,
        });
      return deactivateClient(action.client.id, action.client.version);
    },
    onSuccess: async () => {
      await invalidateClientDependents(queryClient, userId);
    },
    onError: async (error, action) => {
      if (action.kind === "code" && isConflictError(error))
        await queryClient.invalidateQueries({ queryKey: clientKeys.all });
    },
  });

  const save = async (action: ClientAction) => {
    await update.mutateAsync(action);
    setEditor(null);
  };

  const deactivate = async (client: Client) => {
    setActionError(null);
    try {
      await update.mutateAsync({ kind: "deactivate", client });
    } catch (error) {
      const apiError = error as ApiError;
      setActionError(
        isConflictError(apiError)
          ? "ほかの操作で情報が更新されました。一覧を確認してください。"
          : apiError.status === 403
            ? "取引先を管理する権限がありません。"
            : "無効にできませんでした。時間をおいて、もう一度お試しください。",
      );
    }
  };

  return (
    <section className="mx-auto max-w-5xl rounded-lg bg-surface p-4 md:p-6">
      <h1 className="mb-4 text-2xl font-bold">取引先管理</h1>
      <div className="mb-4">
        <Button
          onClick={() => {
            setActionError(null);
            setEditor({ kind: "create" });
          }}
          disabled={update.isPending}
        >
          取引先を登録
        </Button>
      </div>
      {editor && (
        <section
          className="mb-6 rounded-md border border-border-strong p-4"
          aria-label={EDITOR_TITLES[editor.kind]}
        >
          <h2 className="mb-3 text-lg font-bold">
            {EDITOR_TITLES[editor.kind]}
          </h2>
          <EditorForm
            editor={editor}
            onSave={save}
            onCancel={() => setEditor(null)}
          />
        </section>
      )}
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = clientSearchSchema.safeParse(searchInput);
          if (!parsed.success) {
            setSearchError("検索語は100文字以内で入力してください");
            return;
          }
          setSearchError(null);
          setCursor(undefined);
          setSearch(parsed.data);
        }}
        className="mb-4 flex flex-wrap items-end gap-2"
      >
        <TextField
          type="search"
          label="取引先を検索"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          error={searchError ?? undefined}
        />
        <Button type="submit" variant="secondary">
          検索
        </Button>
      </form>
      <label className="mb-4 block text-sm font-bold">
        状態
        <select
          className="ml-2 min-h-11 rounded-md border border-border-strong bg-surface px-3"
          value={status}
          onChange={(event) => {
            setCursor(undefined);
            setStatus(event.target.value as ClientListOptions["status"]);
          }}
        >
          <option value="all">すべて</option>
          <option value="active">有効</option>
          <option value="inactive">無効</option>
        </select>
      </label>
      {actionError && (
        <Alert tone="error" role="alert">
          {actionError}
        </Alert>
      )}
      {clients.isPending ? (
        <p role="status">読み込み中です</p>
      ) : clients.isError ? (
        <Alert tone="error" role="alert">
          取引先を取得できませんでした。再試行してください。
        </Alert>
      ) : clients.data.items.length === 0 ? (
        <p>該当する取引先がありません</p>
      ) : (
        <div className="mb-4 md:overflow-x-auto">
          <table className="w-full border-collapse text-left max-md:block">
            <thead className="max-md:sr-only">
              <tr>
                <th scope="col" className="p-2">
                  コード
                </th>
                <th scope="col" className="p-2">
                  取引先名
                </th>
                <th scope="col" className="p-2">
                  状態
                </th>
                <th scope="col" className="p-2">
                  操作
                </th>
              </tr>
            </thead>
            <tbody className="max-md:block">
              {clients.data.items.map((client) => (
                <tr
                  key={client.id}
                  className="border-t border-border-strong max-md:mb-3 max-md:block max-md:rounded-md max-md:border"
                >
                  <td className="p-2 align-top max-md:block min-w-0">
                    <CellLabel>コード</CellLabel>
                    {client.code}
                    {client.codeLock !== null && (
                      <p className="mt-1 text-sm">
                        {CODE_LOCK_LABELS[client.codeLock]}
                      </p>
                    )}
                  </td>
                  <td className="p-2 align-top max-md:block min-w-0">
                    <CellLabel>取引先名</CellLabel>
                    <span className="break-all">{client.name}</span>
                  </td>
                  <td className="p-2 align-top max-md:block">
                    <CellLabel>状態</CellLabel>
                    {client.active ? "有効" : "無効"}
                  </td>
                  <td className="p-2 align-top max-md:block">
                    <CellLabel>操作</CellLabel>
                    <div className="flex flex-wrap gap-2">
                      {client.codeLock === null && (
                        <Button
                          variant="ghost"
                          aria-label={`${client.name}のコードを変更`}
                          onClick={() => {
                            setActionError(null);
                            setEditor({ kind: "code", client });
                          }}
                          disabled={update.isPending}
                        >
                          コードを変更
                        </Button>
                      )}
                      {client.active && (
                        <Button
                          variant="ghost"
                          aria-label={`${client.name}の名前を変更`}
                          onClick={() => {
                            setActionError(null);
                            setEditor({ kind: "rename", client });
                          }}
                          disabled={update.isPending}
                        >
                          名前を変更
                        </Button>
                      )}
                      {client.active && client.code !== "INT" && (
                        <Button
                          variant="danger"
                          aria-label={`${client.name}を無効にする`}
                          onClick={() => void deactivate(client)}
                          disabled={update.isPending}
                        >
                          無効にする
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {clients.data?.nextCursor && (
        <Button
          variant="secondary"
          onClick={() => setCursor(clients.data.nextCursor ?? undefined)}
        >
          次のページ
        </Button>
      )}
    </section>
  );
}
