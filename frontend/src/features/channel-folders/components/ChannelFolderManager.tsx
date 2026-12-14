import { zodResolver } from "@hookform/resolvers/zod";
import { isCancelledError, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useSearchParams } from "react-router";
import { z } from "zod";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { SelectField } from "../../../components/SelectField";
import { COMPANY_SCOPE } from "../../../constants/channel-scope";
import {
  authKeys,
  useSession,
  useSignedInUserId,
  type SessionInfo,
} from "../../auth";
import { useAllDepartments } from "../../departments";
import { discardMutations, useManagementAccess } from "../../management-access";
import {
  getMyProfile,
  isTemporaryRefreshError,
  profileKeys,
  StatusRefreshNotice,
  useMyProfile,
} from "../../profile";
import type {
  ChannelFolder,
  FolderChannel,
  MoveDirection,
} from "../api/channel-folder-api";
import { channelFolderKeys } from "../api/query-keys";
import { describeError, isApiError } from "../describe-error";
import { useChannelFolders } from "../hooks/useChannelFolders";
import { useFolderDesktop } from "../hooks/useFolderDesktop";
import { useManageChannelFolders } from "../hooks/useManageChannelFolders";
import { FolderDeleteDialog } from "./FolderDeleteDialog";
import { FolderNameDialog } from "./FolderNameDialog";
import {
  ChannelRows,
  FolderRows,
  type FolderTarget,
  type FolderWithChannels,
} from "./FolderRows";
import { ScopeSelect, type FolderScopeOption } from "./ScopeSelect";

const DENIED = "この画面を使う権限がありません";
const RANGE_LOST =
  "この範囲のフォルダを管理できなくなったため、表示を切り替えました";
type Deny = (scope: string) => Promise<void>;
type Target = FolderTarget | { action: "create" | "put" };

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
  return (
    <ManagerBody
      key={userId}
      userId={userId}
      isAdmin={session.data.permissions.includes("perm.workspace.create")}
    />
  );
}

/** 範囲の知らせは、全体管理者とオーナーの表示が入れ替わっても残すため、その上で持つ */
function ManagerBody({
  userId,
  isAdmin,
}: {
  userId: string;
  isAdmin: boolean;
}) {
  const [rangeLost, setRangeLost] = useState(false);
  const deny = useRangeCheck(userId, setRangeLost);
  const clearNotice = () => setRangeLost(false);
  return (
    <>
      {rangeLost && (
        <Alert tone="info" role="status">
          {RANGE_LOST}
        </Alert>
      )}
      {isAdmin ? (
        <AdminScopes userId={userId} deny={deny} onSelectScope={clearNotice} />
      ) : (
        <OwnerScope userId={userId} deny={deny} onSelectScope={clearNotice} />
      )}
    </>
  );
}

/** 管理の一覧・書き込みの 403 の後に、資格と範囲を確かめる（同じ範囲の確かめは重ねない） */
function useRangeCheck(userId: string, setRangeLost: (lost: boolean) => void) {
  const queryClient = useQueryClient();
  const { recheck } = useManagementAccess();
  const running = useRef(new Map<string, Promise<void>>());
  return useCallback<Deny>(
    (scope) => {
      async function check() {
        // 画面全体の資格を失っていれば、守りが片付ける
        if ((await recheck()).kind !== "kept") return;
        const session = queryClient.getQueryData<SessionInfo>(authKeys.session);
        // 全体管理者は、すべての範囲を管理できる
        if (session?.permissions?.includes("perm.workspace.create")) return;
        await queryClient.cancelQueries({
          queryKey: profileKeys.me,
          exact: true,
        });
        let profile;
        try {
          profile = await queryClient.fetchQuery({
            queryKey: profileKeys.me,
            queryFn: getMyProfile,
            staleTime: 0,
            retry: false,
          });
        } catch (error) {
          // 確かめられなければ、今の表示と文のままにする
          if (isCancelledError(error) || isApiError(error)) return;
          throw error;
        }
        if (profile.id !== userId || profile.department?.id === scope) return;
        const list = {
          queryKey: channelFolderKeys.list(userId, scope, "manage"),
          exact: true,
        };
        await queryClient.cancelQueries(list);
        queryClient.removeQueries(list);
        discardMutations(queryClient, {
          mutationKey: channelFolderKeys.write(userId),
          exact: true,
        });
        setRangeLost(true);
      }
      let current = running.current.get(scope);
      if (current === undefined) {
        current = check().finally(() => running.current.delete(scope));
        running.current.set(scope, current);
      }
      return current;
    },
    [queryClient, recheck, setRangeLost, userId],
  );
}

type ScopeProps = {
  userId: string;
  deny: Deny;
  onSelectScope: () => void;
};

function AdminScopes({ userId, ...props }: ScopeProps) {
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
    { id: COMPANY_SCOPE, name: "会社直属" },
    ...departments.data.map((d) => ({
      id: d.id,
      name: d.isActive ? d.name : `${d.name}（無効）`,
    })),
  ];
  return <ScopedManager userId={userId} options={options} {...props} />;
}

function OwnerScope({ userId, ...props }: ScopeProps) {
  const profile = useMyProfile();
  if (profile.isPending) return <p role="status">読み込み中です</p>;
  const refreshFailed = isTemporaryRefreshError(profile.error);
  if (profile.data === undefined || (profile.isError && !refreshFailed))
    return (
      <QueryFailure
        error={profile.error}
        retry={() => void profile.refetch()}
      />
    );
  if (profile.data.id !== userId) return <p role="status">確認中です</p>;
  const department = profile.data.department;
  if (department === null) return <p role="alert">{DENIED}</p>;
  return (
    <>
      {refreshFailed && <StatusRefreshNotice />}
      <ScopedManager userId={userId} options={[department]} {...props} />
    </>
  );
}

function ScopedManager({
  userId,
  options,
  deny,
  onSelectScope,
}: ScopeProps & { options: FolderScopeOption[] }) {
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
    onSelectScope();
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set("scope", value);
      return next;
    });
  }
  return (
    <>
      <ScopeSelect value={scope} options={options} onChange={select} />
      <FolderContent
        key={`${userId}:${scope}`}
        userId={userId}
        scope={scope}
        deny={deny}
      />
    </>
  );
}

function FolderContent({
  userId,
  scope,
  deny,
}: {
  userId: string;
  scope: string;
  deny: Deny;
}) {
  const list = useChannelFolders(userId, scope, "manage");
  const operations = useManageChannelFolders(scope, {
    userId,
    onDenied: () => deny(scope),
  });
  const listForbidden =
    isApiError(list.error) && list.error.code === "FORBIDDEN";
  const listErrorAt = list.errorUpdatedAt;
  useEffect(() => {
    if (listForbidden) void deny(scope);
  }, [listForbidden, listErrorAt, deny, scope]);
  const desktop = useFolderDesktop();
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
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
    setSaved(false);
    try {
      await operations.removeChannel.mutateAsync({ folderId, channelId });
      setSaved(true);
    } catch (failure) {
      setError(describeError(failure));
    }
  }
  async function move(folder: ChannelFolder, direction: MoveDirection) {
    setError(null);
    setSaved(false);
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
      setSaved(true);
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
  function select(next: Target) {
    setError(null);
    setSaved(false);
    setTarget(next);
  }

  function content() {
    if (list.data?.pages.some((page) => !page.canManage))
      return <p role="alert">{DENIED}</p>;
    if (list.isError)
      return (
        <QueryFailure error={list.error} retry={() => void list.refetch()} />
      );
    if (list.data === undefined) return <p role="status">読み込み中です</p>;
    return (
      <>
        {saved && (
          <Alert tone="info" role="status">
            保存しました
          </Alert>
        )}
        {error !== null && (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        )}
        <div className="mb-4 flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => select({ action: "create" })}>
            フォルダを作成
          </Button>
          <Button
            variant="secondary"
            disabled={busy || folders.length === 0}
            onClick={() => select({ action: "put" })}
          >
            チャンネルをフォルダに入れる
          </Button>
        </div>
        {folders.length === 0 && (
          <p className="mb-4">フォルダはまだありません</p>
        )}
        <FolderRows
          items={folders}
          desktop={desktop}
          busy={busy}
          hasNext={hasNext}
          onSelect={select}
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
          <ChannelRows channels={unfiled} desktop={desktop} />
        </section>
        <div className="mt-4 space-y-2 text-sm text-text-muted">
          <p>
            フォルダに入れても、参加していない非公開チャンネルは、見えるようになりません（公開チャンネルは参加していなくても閲覧できます）
          </p>
          <p>
            空のフォルダも表示されます。フォルダ削除後もチャンネルは残り「フォルダなし」に移ります
          </p>
        </div>
      </>
    );
  }

  return (
    <>
      {content()}
      <FolderDialogs
        target={target}
        folders={folders}
        unfiled={unfiled}
        operations={operations}
        latest={latest}
        onClose={() => setTarget(null)}
        onSaved={() => setSaved(true)}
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
  onSaved,
}: {
  target: Target | null;
  folders: FolderWithChannels[];
  unfiled: FolderChannel[];
  operations: ReturnType<typeof useManageChannelFolders>;
  latest: (id: string) => Promise<ChannelFolder>;
  onClose: () => void;
  onSaved: () => void;
}) {
  if (target === null) return null;
  if (target.action === "delete")
    return (
      <FolderDeleteDialog
        folder={target.folder}
        onClose={onClose}
        onDelete={async () => {
          await operations.remove.mutateAsync(target.folder.id);
          onSaved();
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
          onSaved();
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
        onSaved();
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
