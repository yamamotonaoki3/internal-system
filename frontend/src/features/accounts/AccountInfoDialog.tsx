import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useId, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { useGuardedClose } from "../leave-guard";
import type { AccountListItem } from "./account-api";
import {
  accountInfoErrorFields,
  describeLifecycleError,
} from "./lifecycle-errors";
import {
  accountInfoFormSchema,
  buildAccountInfoChanges,
  type AccountInfoFormValues,
} from "./schemas/account-info-form";
import { ACCOUNT_INFO_TITLE, useUpdateAccountInfo } from "./useAccountInfo";

type Props = {
  account: AccountListItem;
  onClose: () => void;
  onDone: () => void;
};

const EDITABLE_FIELDS = [
  "jobTitle",
  "email",
  "extension",
  "emailConfirmed",
] as const;

export function AccountInfoDialog({ account, onClose, onDone }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmErrorId = useId();
  const { mutateAsync } = useUpdateAccountInfo();
  const {
    register,
    handleSubmit,
    reset,
    setError,
    setFocus,
    setValue,
    control,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<AccountInfoFormValues>({
    resolver: zodResolver(accountInfoFormSchema(account.email)),
    defaultValues: {
      email: account.email,
      extension: account.extension ?? "",
      jobTitle: account.jobTitle ?? "",
      emailConfirmed: false,
    },
  });
  const { requestClose } = useGuardedClose({
    isDirty,
    onDiscard: reset,
    focus: () => setFocus("jobTitle"),
    onClose,
    busy: isSubmitting,
  });
  const emailChanged =
    useWatch({ control, name: "email" }).trim() !== account.email;

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    dialog?.querySelector("input")?.focus();
  }, []);

  async function submit(values: AccountInfoFormValues) {
    const changes = buildAccountInfoChanges(values, account);
    if (Object.keys(changes).length === 0) {
      setError("root.server", { message: "変更された項目がありません" });
      return;
    }
    try {
      await mutateAsync({ id: account.id, changes });
    } catch (error) {
      const message = describeLifecycleError(error);
      if (message === null) throw error;
      const fields = accountInfoErrorFields(error);
      const matched = EDITABLE_FIELDS.filter((field) => fields.includes(field));
      if (matched.length === 0) setError("root.server", { message });
      for (const field of matched) setError(field, { message });
      return;
    }
    onDone();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={ACCOUNT_INFO_TITLE}
      onCancel={(event) => {
        event.preventDefault();
        void requestClose();
      }}
      className="w-full max-w-md rounded-lg bg-surface p-6 text-text shadow-float backdrop:bg-overlay"
    >
      <h2 className="mb-4 text-xl font-bold">{ACCOUNT_INFO_TITLE}</h2>
      <p className="mb-4">
        {account.displayName}（社員ID {account.loginId}）
      </p>
      <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
        <TextField
          label="役職（任意）"
          error={errors.jobTitle?.message}
          {...register("jobTitle")}
        />
        <TextField
          type="email"
          label="メールアドレス"
          error={errors.email?.message}
          {...register("email", {
            onChange: () =>
              setValue("emailConfirmed", false, { shouldDirty: true }),
          })}
        />
        {emailChanged && (
          <div className="mb-4">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1 size-5 shrink-0"
                aria-invalid={errors.emailConfirmed ? true : undefined}
                aria-describedby={
                  errors.emailConfirmed ? confirmErrorId : undefined
                }
                {...register("emailConfirmed")}
              />
              新しいメールアドレスが会社発行のものだと確認しました
            </label>
            {errors.emailConfirmed && (
              <p id={confirmErrorId} className="mt-1 text-sm text-danger">
                {errors.emailConfirmed.message}
              </p>
            )}
          </div>
        )}
        <TextField
          label="内線番号（任意）"
          error={errors.extension?.message}
          {...register("extension")}
        />
        <p className="mb-4">
          確認した管理者・日時と変更した項目を監査ログに記録します。変更前後の値は記録しません。表示名は本人が変更します。
        </p>
        {errors.root?.server && (
          <Alert tone="error" role="alert">
            {errors.root.server.message}
          </Alert>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={isSubmitting}>
            保存する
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
    </dialog>
  );
}
