import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import {
  folderNameSchema,
  FOLDER_NAME_MAX_LENGTH,
  FOLDER_NAME_TAKEN_MESSAGE,
} from "../../../../../shared/folder-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextField } from "../../../components/TextField";
import { useGuardedClose } from "../../leave-guard";
import type { ChannelFolder } from "../api/channel-folder-api";
import { describeError, isApiError } from "../describe-error";

const schema = z.object({ name: folderNameSchema });
type Values = z.infer<typeof schema>;
type Props = {
  folder: ChannelFolder | null;
  onSave: (name: string, version: number | undefined) => Promise<void>;
  loadLatest: () => Promise<ChannelFolder>;
  onClose: () => void;
};

export function FolderNameDialog({
  folder,
  onSave,
  loadLatest,
  onClose,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [version, setVersion] = useState(folder?.version);
  const [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: folder?.name ?? "" },
  });
  const { errors, isDirty, isSubmitting } = form.formState;
  const busy = loading || isSubmitting;
  const { requestClose } = useGuardedClose({
    isDirty,
    onDiscard: form.reset,
    focus: () => form.setFocus("name"),
    onClose,
    busy,
  });
  const title =
    folder === null
      ? "フォルダを作成"
      : `フォルダ「${folder.name}」の名前を変更`;
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  async function reload(): Promise<void> {
    setLoading(true);
    try {
      const latest = await loadLatest();
      form.reset({ name: latest.name });
      setVersion(latest.version);
      setStale(false);
    } catch (error) {
      form.setError("root.server", { message: describeError(error) });
    } finally {
      setLoading(false);
    }
  }

  async function submit(values: Values): Promise<void> {
    if (stale) return;
    try {
      await onSave(values.name, version);
    } catch (error) {
      if (!isApiError(error)) {
        form.setError("root.server", { message: describeError(error) });
        return;
      }
      if (
        error.code === "CONFLICT" &&
        error.message !== FOLDER_NAME_TAKEN_MESSAGE &&
        folder !== null
      )
        setStale(true);
      const nameError =
        error.message === FOLDER_NAME_TAKEN_MESSAGE ||
        (error.code === "VALIDATION_ERROR" && error.fields?.includes("name"));
      form.setError(nameError ? "name" : "root.server", {
        type: "server",
        message: describeError(error),
      });
      return;
    }
    onClose();
  }

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{title}</h2>
      <form onSubmit={form.handleSubmit(submit)} noValidate>
        <TextField
          label="フォルダ名"
          hint={`前後の空白を除いて1〜${FOLDER_NAME_MAX_LENGTH}文字`}
          autoComplete="off"
          {...form.register("name")}
          error={errors.name?.message}
          disabled={busy}
        />
        {errors.root?.server && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        {stale && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void reload()}
          >
            最新の内容を読み込む
          </Button>
        )}
        <div className="mt-4 flex gap-2">
          <Button type="submit" disabled={busy || stale}>
            {folder === null ? "作成" : "保存"}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void requestClose()}
          >
            キャンセル
          </Button>
        </div>
      </form>
    </dialog>
  );
}
