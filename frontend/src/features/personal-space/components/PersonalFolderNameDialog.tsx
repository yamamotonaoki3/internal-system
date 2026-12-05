import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useRef, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import {
  FOLDER_NAME_MAX_LENGTH,
  FOLDER_NAME_TAKEN_MESSAGE,
  folderNameSchema,
} from "../../../../../shared/folder-name-rules";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { TextField } from "../../../components/TextField";
import { useGuardedClose } from "../../leave-guard";
import type { PersonalFolder } from "../api/personal-space-api";
import { describeError, isApiError } from "../describe-error";

export function PersonalSpaceDialog({
  title,
  busy,
  onClose,
  children,
}: {
  title: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h2 className="mb-4 text-xl font-bold wrap-anywhere">{title}</h2>
      {children}
    </dialog>
  );
}

const schema = z.object({ name: folderNameSchema });

export function PersonalFolderNameDialog({
  folder,
  onSave,
  onClose,
}: {
  folder: PersonalFolder | null;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { name: folder?.name ?? "" },
  });
  const { errors, isDirty, isSubmitting } = form.formState;
  const { requestClose } = useGuardedClose({
    isDirty,
    onDiscard: form.reset,
    focus: () => form.setFocus("name"),
    onClose,
    busy: isSubmitting,
  });
  const title =
    folder === null
      ? "フォルダを作成"
      : `フォルダ「${folder.name}」の名前を変更`;

  async function submit({ name }: z.infer<typeof schema>) {
    try {
      await onSave(name);
    } catch (error) {
      const nameError =
        isApiError(error) &&
        ((error.code === "CONFLICT" &&
          error.message === FOLDER_NAME_TAKEN_MESSAGE) ||
          (error.code === "VALIDATION_ERROR" &&
            error.fields?.includes("name")));
      form.setError(nameError ? "name" : "root.server", {
        type: "server",
        message: describeError(error),
      });
      return;
    }
    onClose();
  }

  return (
    <PersonalSpaceDialog
      title={title}
      busy={isSubmitting}
      onClose={() => void requestClose()}
    >
      <form onSubmit={form.handleSubmit(submit)} noValidate>
        <TextField
          label="名前"
          hint={`前後の空白を除いて1〜${FOLDER_NAME_MAX_LENGTH}文字`}
          autoComplete="off"
          {...form.register("name")}
          error={errors.name?.message}
          disabled={isSubmitting}
        />
        {errors.root?.server && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={isSubmitting}>
            {folder === null ? "作成する" : "保存する"}
          </Button>
          <Button
            variant="secondary"
            disabled={isSubmitting}
            onClick={() => void requestClose()}
          >
            キャンセル
          </Button>
        </div>
      </form>
    </PersonalSpaceDialog>
  );
}
