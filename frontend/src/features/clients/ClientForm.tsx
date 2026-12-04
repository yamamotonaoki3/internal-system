import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import {
  clientCodeSchema,
  clientNameSchema,
} from "../../../../shared/client-rules";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { isConflictError, type ApiError } from "../../services/api-client";
import { useLeaveGuard } from "../leave-guard";
import type { Client } from "./client-api";

const formSchema = z.object({
  code: clientCodeSchema,
  name: clientNameSchema,
});
const formSchemas = {
  create: formSchema,
  rename: formSchema.pick({ name: true }),
  code: formSchema.pick({ code: true }),
};

type FormValues = { code?: string; name?: string };
type ClientFormProps = {
  onCancel: () => void;
} & (
  | {
      mode: "create";
      onSave: (values: z.infer<typeof formSchemas.create>) => Promise<void>;
    }
  | {
      mode: "rename";
      client: Client;
      onSave: (values: z.infer<typeof formSchemas.rename>) => Promise<void>;
    }
  | {
      mode: "code";
      client: Client;
      onSave: (values: z.infer<typeof formSchemas.code>) => Promise<void>;
    }
);

const FORM_FIELDS: Record<ClientFormProps["mode"], (keyof FormValues)[]> = {
  create: ["code", "name"],
  rename: ["name"],
  code: ["code"],
};

function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    "code" in error
  );
}

export function ClientForm(props: ClientFormProps) {
  const { mode, onCancel } = props;
  const schema: z.ZodType<FormValues, FormValues> = formSchemas[mode];
  const {
    register,
    handleSubmit,
    reset,
    setError,
    setFocus,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues:
      props.mode === "create"
        ? { code: "", name: "" }
        : props.mode === "rename"
          ? { name: props.client.name }
          : { code: props.client.code },
  });
  useLeaveGuard({
    isDirty,
    onDiscard: reset,
    focus: () => setFocus(mode === "rename" ? "name" : "code"),
  });
  const fields = FORM_FIELDS[mode];

  const submit = async (values: FormValues) => {
    try {
      if (props.mode === "create")
        await props.onSave(formSchemas.create.parse(values));
      else if (props.mode === "rename")
        await props.onSave(formSchemas.rename.parse(values));
      else await props.onSave(formSchemas.code.parse(values));
    } catch (error) {
      if (!isApiError(error)) throw error;
      const errorFields = (error.fields ?? []).filter(
        (field): field is keyof FormValues =>
          fields.some((name) => name === field),
      );
      if (error.status === 422 && errorFields.length) {
        for (const field of errorFields) {
          setError(field, {
            message: error.message || "入力内容を確認してください",
          });
        }
        return;
      }
      if (isConflictError(error)) {
        if (errorFields.length > 0) {
          errorFields.forEach((field, index) => {
            setError(
              field,
              {
                type: "server",
                message:
                  error.message ||
                  (field === "code"
                    ? "同じ取引先コードの取引先があります。別のコードを入力してください"
                    : "同じ名前の取引先があります。別の名前を入力してください"),
              },
              { shouldFocus: index === 0 },
            );
          });
          return;
        }
      }
      setError("root.server", {
        message: isConflictError(error)
          ? error.message ||
            "保存できませんでした。入力内容を確認してください。"
          : error.status === 403
            ? "取引先を管理する権限がありません。"
            : "保存できませんでした。時間をおいて、もう一度お試しください。",
      });
    }
  };

  return (
    <form onSubmit={handleSubmit(submit)} noValidate>
      {props.mode === "rename" && (
        <p className="mb-4">取引先コード：{props.client.code}</p>
      )}
      {props.mode === "code" && (
        <p className="mb-4">取引先名：{props.client.name}</p>
      )}
      {fields.map((field) =>
        field === "code" ? (
          <TextField
            key={field}
            label="取引先コード"
            hint={
              mode === "code"
                ? "英大文字3文字で入力してください。案件で使ったり案件番号を発行したりした後は変更できません"
                : "英大文字3文字で入力してください"
            }
            maxLength={3}
            error={
              errors.code?.type === "server"
                ? errors.code.message
                : errors.code?.message
                  ? "取引先コードは英大文字3文字で入力してください"
                  : undefined
            }
            {...register("code")}
          />
        ) : (
          <TextField
            key={field}
            label="取引先名"
            maxLength={50}
            error={
              errors.name?.type === "server"
                ? errors.name.message
                : errors.name?.message
                  ? "取引先名を1〜50文字で入力してください"
                  : undefined
            }
            {...register("name")}
          />
        ),
      )}
      {errors.root?.server && (
        <Alert tone="error" role="alert">
          {errors.root.server.message}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "保存中" : mode === "create" ? "登録" : "保存"}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={isSubmitting}>
          キャンセル
        </Button>
      </div>
    </form>
  );
}
