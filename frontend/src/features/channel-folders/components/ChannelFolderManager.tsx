import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useForm } from "react-hook-form";
import { useSearchParams } from "react-router";
import { z } from "zod";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { SelectField } from "../../../components/SelectField";
import { useSession, useSignedInUserId } from "../../auth";
import { useAllDepartments } from "../../departments";
import { useMyProfile } from "../../profile";
import type {
  ChannelFolder,
  FolderChannel,
  MoveDirection,
} from "../api/channel-folder-api";
import { describeError, isApiError, isForbidden } from "../describe-error";
import { useChannelFolders } from "../hooks/useChannelFolders";
import { useManageChannelFolders } from "../hooks/useManageChannelFolders";
import { FolderDeleteDialog } from "./FolderDeleteDialog";
import { FolderNameDialog } from "./FolderNameDialog";
import { ScopeSelect, type FolderScopeOption } from "./ScopeSelect";

const DENIED = "この画面を使う権限がありません";
type FolderWithChannels = ChannelFolder & { channels: FolderChannel[] };
type Target =
  | { action: "rename" | "delete"; folder: ChannelFolder }
  | { action: "create" | "put" };

function QueryFailure({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Alert tone="error" role="alert">
      <p className="mb-2">{describeError(error)}</p>
      <Button variant="secondary" onClick={retry}>
        再読み込み
      </Button>
    </Alert>
  );
}

/** 同期的に読む利用者IDとの不一致時は、前の利用者の状態を描画しない。 */
export function ChannelFolderManager() {
  const session = useSession();
  const userId = useSignedInUserId();
  if (session.isPending) return <p role="status">確認中です</p>;
  if (session.isError)
    return (
      <QueryFailure
        error={session.error}
        retry={() => void session.refetch()}
      />
    );
  if (userId === undefined || session.data.user.id !== userId)
    return <p role="status">確認中です</p>;
  if (!session.data.permissions?.includes("perm.channel.folder.manage"))
    return <p role="alert">{DENIED}</p>;
  return session.data.permissions.includes("perm.workspace.create") ? (
    <AdminScopes key={userId} userId={userId} />
  ) : (
    <OwnerScope key={userId} userId={userId} />
  );
}

function AdminScopes({ userId }: { userId: string }) {
  const departments = useAllDepartments(userId, true);
  if (departments.isPending) return <p role="status">読み込み中です</p>;
  if (departments.isError)
    return (
      <QueryFailure
        error={departments.error}
        retry={() => void departments.refetch()}
      />
    );
  const options = [
    { id: "company", name: "会社直属" },
    ...departments.data.map((d) => ({
      id: d.id,
      name: d.isActive ? d.name : `${d.name}（無効）`,
    })),
  ];
  return <ScopedManager userId={userId} options={options} />;
}

function OwnerScope({ userId }: { userId: string }) {
  const profile = useMyProfile();
  if (profile.isPending) return <p role="status">読み込み中です</p>;
  if (profile.isError)
    return (
      <QueryFailure
        error={profile.error}
        retry={() => void profile.refetch()}
      />
    );
  if (profile.data.id !== userId) return <p role="status">確認中です</p>;
  const department = profile.data.department;
  if (department === null) return <p role="alert">{DENIED}</p>;
  return <ScopedManager userId={userId} options={[department]} />;
}

function ScopedManager({
  userId,
  options,
}: {
  userId: string;
  options: FolderScopeOption[];
}) {
  const [params, setParams] = useSearchParams();
  const requested = params.get("scope");
  const scope =
    options.find((option) => option.id === requested)?.id ?? options[0].id;
  useEffect(() => {
    if (requested === scope) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set("scope", scope);
        return next;
      },
      { replace: true },
    );
  }, [requested, scope, setParams]);
  function select(value: string) {
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("scope", value);
      return next;
    });
  }
  return (
    <>
      <ScopeSelect value={scope} options={options} onChange={select} />
      <FolderContent key={`${userId}:${scope}`} userId={userId} scope={scope} />
    </>
  );
}

type ChannelRowsProps = {
  channels: FolderChannel[];
  folder?: ChannelFolder;
  busy?: boolean;
  onRemove?: (folderId: string, channelId: string) => void;
};
function ChannelRows({ channels, folder, busy, onRemove }: ChannelRowsProps) {
  if (channels.length === 0) return <p>チャンネルがありません</p>;
  return (
    <ul className="space-y-2">
      {channels.map((channel) => (
        <li key={channel.id} className="flex flex-wrap items-center gap-2">
          <span>{channel.name}</span>
          <span className="text-sm text-text-muted">
            {channel.visibility === "private" ? "非公開" : "公開"}
          </span>
          {folder !== undefined && onRemove !== undefined && (
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={`チャンネル「${channel.name}」をフォルダ「${folder.name}」から外す`}
              onClick={() => onRemove(folder.id, channel.id)}
            >
              フォルダから外す
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}

type FolderRowsProps = {
  items: FolderWithChannels[];
  busy: boolean;
  hasNext: boolean;
  onSelect: (target: Target) => void;
  onRemove: (folderId: string, channelId: string) => void;
  onMove: (folder: ChannelFolder, direction: MoveDirection) => void;
  moveRefs: RefObject<Map<string, HTMLButtonElement>>;
};
function FolderRows({
  items,
  busy,
  hasNext,
  onSelect,
  onRemove,
  onMove,
  moveRefs,
}: FolderRowsProps) {
  return (
    <div className="space-y-4">
      {items.map((folder, index) => (
        <section
          key={folder.id}
          aria-label={`フォルダ「${folder.name}」`}
          className="rounded-md border border-border-strong p-4"
        >
          <h2 className="mb-3 text-lg font-bold">{folder.name}</h2>
          <ChannelRows
            channels={folder.channels}
            folder={folder}
            busy={busy}
            onRemove={onRemove}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              aria-label={`フォルダ「${folder.name}」の名前を変更`}
              onClick={() => onSelect({ action: "rename", folder })}
            >
              名前を変更
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              aria-label={`フォルダ「${folder.name}」を削除`}
              onClick={() => onSelect({ action: "delete", folder })}
            >
              削除
            </Button>
            <Button
              variant="secondary"
              disabled={busy || index === 0}
              aria-label={`フォルダ「${folder.name}」を上へ`}
              ref={(button) => {
                if (button) moveRefs.current.set(`${folder.id}:up`, button);
                else moveRefs.current.delete(`${folder.id}:up`);
              }}
              onClick={() => onMove(folder, "up")}
            >
              上へ
            </Button>
            <Button
              variant="secondary"
              disabled={busy || (index === items.length - 1 && !hasNext)}
              aria-label={`フォルダ「${folder.name}」を下へ`}
              ref={(button) => {
                if (button) moveRefs.current.set(`${folder.id}:down`, button);
                else moveRefs.current.delete(`${folder.id}:down`);
              }}
              onClick={() => onMove(folder, "down")}
            >
              下へ
            </Button>
          </div>
        </section>
      ))}
    </div>
  );
}

function FolderContent({ userId, scope }: { userId: string; scope: string }) {
  const list = useChannelFolders(userId, scope, "manage");
  const operations = useManageChannelFolders(scope);
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState<string | null>(null);
  const moveRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterMove = useRef<{
    id: string;
    direction: MoveDirection;
  } | null>(null);
  const folders = list.data?.pages.flatMap((page) => page.items) ?? [];
  const unfiled = list.data?.pages[0].unfiledChannels ?? [];
  const busy =
    list.isFetchingNextPage ||
    Object.values(operations).some((operation) => operation.isPending);
  const hasNext = list.hasNextPage;

  useEffect(() => {
    const pending = focusAfterMove.current;
    if (pending === null || operations.move.isPending || list.isFetching)
      return;
    const currentFolders = list.data?.pages.flatMap((page) => page.items) ?? [];
    const index = currentFolders.findIndex(
      (folder) => folder.id === pending.id,
    );
    const edge =
      pending.direction === "up"
        ? index === 0
        : index === currentFolders.length - 1 && !hasNext;
    const direction = edge
      ? pending.direction === "up"
        ? "down"
        : "up"
      : pending.direction;
    moveRefs.current.get(`${pending.id}:${direction}`)?.focus();
    focusAfterMove.current = null;
  }, [list.data, operations.move.isPending, list.isFetching, hasNext]);

  async function removeChannel(folderId: string, channelId: string) {
    setError(null);
    try {
      await operations.removeChannel.mutateAsync({ folderId, channelId });
    } catch (failure) {
      setError(describeError(failure));
    }
  }
  async function move(folder: ChannelFolder, direction: MoveDirection) {
    setError(null);
    try {
      // ページの境目で移動した行も表示に残し、移動後にフォーカスを戻せるようにする。
      if (
        direction === "down" &&
        list.hasNextPage &&
        folders.at(-1)?.id === folder.id
      )
        await list.fetchNextPage({ throwOnError: true });
      focusAfterMove.current = { id: folder.id, direction };
      await operations.move.mutateAsync({
        folderId: folder.id,
        direction,
        version: folder.version,
      });
    } catch (failure) {
      focusAfterMove.current = null;
      setError(describeError(failure));
    }
  }
  async function latest(folderId: string): Promise<ChannelFolder> {
    const result = await list.refetch({ throwOnError: true });
    const folder = result.data?.pages
      .flatMap((page) => page.items)
      .find((item) => item.id === folderId);
    if (folder === undefined)
      throw new Error("フォルダが見つかりません。画面を開き直してください");
    return folder;
  }
  if (
    isForbidden(list.error) ||
    Object.values(operations).some((operation) =>
      isForbidden(operation.error),
    ) ||
    list.data?.pages.some((page) => !page.canManage)
  )
    return <p role="alert">{DENIED}</p>;
  if (list.isError)
    return (
      <QueryFailure error={list.error} retry={() => void list.refetch()} />
    );
  if (list.data === undefined) return <p role="status">読み込み中です</p>;

  return (
    <>
      {error !== null && (
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      )}
      <div className="mb-4 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => setTarget({ action: "create" })}>
          フォルダを作成
        </Button>
        <Button
          variant="secondary"
          disabled={busy || folders.length === 0}
          onClick={() => setTarget({ action: "put" })}
        >
          チャンネルをフォルダに入れる
        </Button>
      </div>
      <FolderRows
        items={folders}
        busy={busy}
        hasNext={hasNext}
        onSelect={setTarget}
        onRemove={(f, c) => void removeChannel(f, c)}
        onMove={(folder, direction) => void move(folder, direction)}
        moveRefs={moveRefs}
      />
      {hasNext && (
        <Button
          variant="secondary"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          さらに表示
        </Button>
      )}
      <section
        aria-label="フォルダなし"
        className="mt-4 rounded-md border border-border-strong p-4"
      >
        <h2 className="mb-3 text-lg font-bold">フォルダなし</h2>
        <ChannelRows channels={unfiled} />
      </section>
      <FolderDialogs
        target={target}
        folders={folders}
        unfiled={unfiled}
        operations={operations}
        latest={latest}
        onClose={() => setTarget(null)}
      />
    </>
  );
}

function FolderDialogs({
  target,
  folders,
  unfiled,
  operations,
  latest,
  onClose,
}: {
  target: Target | null;
  folders: FolderWithChannels[];
  unfiled: FolderChannel[];
  operations: ReturnType<typeof useManageChannelFolders>;
  latest: (id: string) => Promise<ChannelFolder>;
  onClose: () => void;
}) {
  if (target === null) return null;
  if (target.action === "delete")
    return (
      <FolderDeleteDialog
        folder={target.folder}
        onClose={onClose}
        onDelete={async () => {
          await operations.remove.mutateAsync(target.folder.id);
        }}
      />
    );
  if (target.action === "put")
    return (
      <PutDialog
        folders={folders}
        channels={[...unfiled, ...folders.flatMap((folder) => folder.channels)]}
        onClose={onClose}
        onPut={async (folderId, channelId) => {
          await operations.put.mutateAsync({ folderId, channelId });
        }}
      />
    );
  const folder = target.action === "rename" ? target.folder : null;
  return (
    <FolderNameDialog
      folder={folder}
      onClose={onClose}
      loadLatest={async () => {
        if (folder === null)
          throw new Error("作成中のフォルダはまだありません");
        return latest(folder.id);
      }}
      onSave={async (name, version) => {
        if (folder === null) await operations.create.mutateAsync({ name });
        else {
          if (version === undefined)
            throw new Error("フォルダの版がありません");
          await operations.rename.mutateAsync({
            folderId: folder.id,
            name,
            version,
          });
        }
      }}
    />
  );
}

const putSchema = z.object({
  channelId: z.string().min(1, "チャンネルを選んでください"),
  folderId: z.string().min(1, "フォルダを選んでください"),
});
function PutDialog({
  folders,
  channels,
  onPut,
  onClose,
}: {
  folders: ChannelFolder[];
  channels: FolderChannel[];
  onPut: (folderId: string, channelId: string) => Promise<void>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState<string | null>(null);
  const form = useForm<z.infer<typeof putSchema>>({
    resolver: zodResolver(putSchema),
    defaultValues: { channelId: "", folderId: "" },
  });
  const busy = form.formState.isSubmitting;
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  async function submit(values: z.infer<typeof putSchema>) {
    setError(null);
    try {
      await onPut(values.folderId, values.channelId);
    } catch (failure) {
      if (isApiError(failure) && failure.code === "VALIDATION_ERROR") {
        const fields = (["channelId", "folderId"] as const).filter((field) =>
          failure.fields?.includes(field),
        );
        for (const field of fields)
          form.setError(field, { type: "server", message: failure.message });
        if (fields.length > 0) return;
      }
      setError(describeError(failure));
      return;
    }
    onClose();
  }
  const candidates = [
    ...new Map(
      channels
        .filter(
          (channel) =>
            channel.purpose !== "case" && channel.purpose !== "announcement",
        )
        .map((channel) => [channel.id, channel]),
    ).values(),
  ];
  return (
    <dialog
      ref={ref}
      aria-label="チャンネルをフォルダに入れる"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">チャンネルをフォルダに入れる</h2>
      <form onSubmit={form.handleSubmit(submit)} noValidate>
        <SelectField
          label="チャンネル"
          {...form.register("channelId")}
          disabled={busy}
          error={form.formState.errors.channelId?.message}
        >
          <option value="">選んでください</option>
          {candidates.map((channel) => (
            <option key={channel.id} value={channel.id}>
              {channel.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="フォルダ"
          {...form.register("folderId")}
          disabled={busy}
          error={form.formState.errors.folderId?.message}
        >
          <option value="">選んでください</option>
          {folders.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name}
            </option>
          ))}
        </SelectField>
        {error !== null && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>
            入れる
          </Button>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
        </div>
      </form>
    </dialog>
  );
}
