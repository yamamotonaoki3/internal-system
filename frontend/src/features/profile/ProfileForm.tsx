// S-19 プロフィール設定。表示名のフォームと、ステータス（種類・戻り予定・一言メッセージ）のフォーム。
// 部署・役職・メール・内線・本名は表示だけ。フォームは開いたときの値で作り、開いている間は自動で変えない（#448）。
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { useLeaveGuard } from "../leave-guard";
import type { MyProfile } from "./api/profile-api";
import { useMyProfile } from "./hooks/useMyProfile";
import { useUpdateMyProfile } from "./hooks/useUpdateMyProfile";
import { isoToLocal, localToIso, returnAtBounds } from "./return-at";
import {
  displayNameFieldNames,
  displayNameFormSchema,
  statusFieldNames,
  statusFormSchema,
  type DisplayNameFormInput,
  type DisplayNameFormValues,
  type StatusFormInput,
  type StatusFormValues,
} from "./schemas/profile-form";
import { applyServerError } from "./server-errors";
import { StatusKindRadios } from "./StatusKindRadios";
import { describeError } from "./describe-error";
import { isTemporaryRefreshError } from "./status-refresh";
import { StatusRefreshNotice } from "./StatusRefreshNotice";

function DisplayNameForm({ profile }: { profile: MyProfile }) {
  const update = useUpdateMyProfile();
  const {
    register,
    handleSubmit,
    getValues,
    reset,
    setError,
    setFocus,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<DisplayNameFormInput, unknown, DisplayNameFormValues>({
    resolver: zodResolver(displayNameFormSchema),
    defaultValues: { displayName: profile.displayName },
  });
  useLeaveGuard({
    isDirty,
    onDiscard: reset,
    focus: () => setFocus("displayName"),
  });

  const onSubmit = async (values: DisplayNameFormValues) => {
    const submitted = getValues();
    try {
      await update.mutateAsync({ displayName: values.displayName });
    } catch (error) {
      applyServerError(error, setError, displayNameFieldNames);
      return;
    }
    reset(submitted, { keepValues: true });
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="mb-8">
      <h2 className="mb-2 text-lg font-bold">表示名</h2>
      <TextField
        label="表示名"
        hint="1〜30文字。ほかの人に表示される名前です"
        autoComplete="off"
        error={errors.displayName?.message}
        {...register("displayName")}
      />
      {errors.root?.server && (
        <Alert tone="error" role="alert" as="p">
          {errors.root.server.message}
        </Alert>
      )}
      <Button type="submit" disabled={isSubmitting}>
        表示名を保存
      </Button>
    </form>
  );
}

function StatusForm({ profile }: { profile: MyProfile }) {
  const update = useUpdateMyProfile();
  const [bounds] = useState(() => returnAtBounds(new Date()));
  const {
    register,
    control,
    handleSubmit,
    getValues,
    reset,
    setError,
    setFocus,
    setValue,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<StatusFormInput, unknown, StatusFormValues>({
    resolver: zodResolver(statusFormSchema),
    defaultValues: {
      status: profile.status.kind,
      returnAt: isoToLocal(profile.status.returnAt),
      statusMessage: profile.status.message ?? "",
    },
  });
  useLeaveGuard({
    isDirty,
    onDiscard: reset,
    focus: () => setFocus("returnAt"),
  });

  const onSubmit = async (values: StatusFormValues) => {
    const submitted = getValues();
    try {
      await update.mutateAsync({
        status: values.status,
        ...(values.returnAt === ""
          ? {}
          : { returnAt: localToIso(values.returnAt) }),
        statusMessage: values.statusMessage,
      });
    } catch (error) {
      applyServerError(error, setError, statusFieldNames);
      return;
    }
    reset(submitted, { keepValues: true });
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="mb-8">
      <h2 className="mb-2 text-lg font-bold">ステータス</h2>
      <Controller
        control={control}
        name="status"
        render={({ field }) => (
          <StatusKindRadios
            value={field.value}
            onChange={(kind) => {
              field.onChange(kind);
              if (kind === "available")
                setValue("returnAt", "", { shouldDirty: true });
            }}
          />
        )}
      />
      <TextField
        label="戻り予定"
        type="datetime-local"
        min={bounds.min}
        max={bounds.max}
        error={errors.returnAt?.message}
        {...register("returnAt")}
      />
      <TextField
        label="一言メッセージ"
        hint="100文字まで"
        autoComplete="off"
        error={errors.statusMessage?.message}
        {...register("statusMessage")}
      />
      {errors.root?.server && (
        <Alert tone="error" role="alert" as="p">
          {errors.root.server.message}
        </Alert>
      )}
      <Button type="submit" disabled={isSubmitting}>
        ステータスを保存
      </Button>
    </form>
  );
}

function ReadOnlyItems({ profile }: { profile: MyProfile }) {
  const items: [string, string][] = [
    ["本名", profile.legalName],
    ["部署", profile.department?.name ?? "所属なし"],
    ["役職", profile.jobTitle ?? "未設定"],
    ["メール", profile.email],
    ["内線", profile.extension ?? "未設定"],
  ];
  return (
    <section aria-labelledby="profile-readonly-heading">
      <h2 id="profile-readonly-heading" className="mb-2 text-lg font-bold">
        登録されている情報
      </h2>
      <p className="mb-2 text-text-muted">
        この画面では変更できません。変更は管理者に依頼してください。
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        {items.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-text-muted">{term}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function ProfileForm() {
  const profile = useMyProfile();
  // 開いた後の取得を待って、フォームの初期値を決める。
  if (
    profile.isPending ||
    (profile.data !== undefined && !profile.isFetchedAfterMount)
  )
    return <p role="status">読み込み中です</p>;
  const refreshFailed = isTemporaryRefreshError(profile.error);
  if (profile.data === undefined || (profile.isError && !refreshFailed))
    return (
      <Alert tone="error" role="alert">
        {describeError(profile.error)}
      </Alert>
    );
  return (
    <>
      {refreshFailed && <StatusRefreshNotice />}
      <DisplayNameForm profile={profile.data} />
      <StatusForm profile={profile.data} />
      <ReadOnlyItems profile={profile.data} />
    </>
  );
}
