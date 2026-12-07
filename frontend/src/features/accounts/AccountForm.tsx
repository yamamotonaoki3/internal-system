// S-23 の入力フォーム。送信（submitAccount）は onSubmit で直接 await し、
// 成功の応答は onRegistered に渡すだけで、このコンポーネントには残さない（初期パスワードをキャッシュに残さない）。
// 入力値は React の状態の中だけに置き、localStorage・sessionStorage・URL には保存しない。
import { zodResolver } from "@hookform/resolvers/zod";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { useLeaveGuard } from "../leave-guard";
import { isConflictError, type ApiError } from "../../services/api-client";
import {
  submitAccount,
  type AccountCreated,
  type AccountCreateRequest,
  type DepartmentOption,
} from "./account-api";
import { SelectField } from "../../components/SelectField";
import {
  accountFieldNames,
  accountFormSchema,
  initialDisplayName,
  type AccountFieldName,
  type AccountFormInput,
  type AccountFormValues,
} from "./schemas/account-form";
import type { Registered } from "./useOneTimeSecret";

type Submission = { id: number; phase: "pending" | "settled" };
type Attempt = Submission & { doc: "active" | "hidden" | "unmounted" };

type AccountFormProps = {
  departments: DepartmentOption[];
  onIssued?: () => void;
  onRegistered: (registered: Registered) => void;
  focusOnMount?: boolean;
};

function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    "code" in error
  );
}

function toRequest(values: AccountFormValues): AccountCreateRequest {
  const { extension, jobTitle, ...required } = values;
  return {
    ...required,
    ...(extension !== "" && { extension }),
    ...(jobTitle !== "" && { jobTitle }),
  };
}

export function AccountForm({
  departments,
  onIssued,
  onRegistered,
  focusOnMount = false,
}: AccountFormProps) {
  const navigate = useNavigate();
  const attempt = useRef<Attempt>({ id: 0, phase: "settled", doc: "active" });
  const [submission, setSubmission] = useState<Submission>({
    id: 0,
    phase: "settled",
  });
  const submitting = submission.phase === "pending";
  const {
    register,
    handleSubmit,
    reset,
    setError,
    setFocus,
    setValue,
    formState: { errors, isDirty },
  } = useForm<AccountFormInput, unknown, AccountFormValues>({
    resolver: zodResolver(accountFormSchema),
    defaultValues: {
      loginId: "",
      legalName: "",
      displayName: "",
      email: "",
      departmentId: "",
      extension: "",
      jobTitle: "",
      emailConfirmed: false,
    },
  });
  useLeaveGuard({
    isDirty,
    busy: () => attempt.current.phase === "pending",
    onDiscard: reset,
    focus: () => setFocus("loginId"),
  });
  const confirmErrorId = useId();
  // 表示名を利用者が書き換えたら、本名に合わせた初期値の入れ替えをやめる
  const displayNameEdited = useRef(false);

  useLayoutEffect(() => {
    attempt.current.doc = "active";
    function onPageHide() {
      attempt.current.doc = "hidden";
    }
    window.addEventListener("pagehide", onPageHide);
    return () => {
      attempt.current.doc = "unmounted";
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  useLayoutEffect(() => {
    // エラーが文書に反映されるまでは、フォーカスの移動などから始まる離脱も待たせる。
    if (submission.phase === "settled" && submission.id === attempt.current.id)
      attempt.current.phase = "settled";
  }, [submission]);

  useLayoutEffect(() => {
    if (focusOnMount) setFocus("loginId");
  }, [focusOnMount, setFocus]);

  const legalName = register("legalName");
  const displayName = register("displayName");

  const showSubmitError = (e: ApiError) => {
    if (e.status === 422) {
      // サーバーが返した fields を、該当する入力欄のエラーにする
      const message = e.message || "入力内容を確かめてください";
      const fields = (e.fields ?? []).filter(
        (field): field is AccountFieldName =>
          (accountFieldNames as string[]).includes(field),
      );
      if (fields.length === 0) setError("root.server", { message });
      for (const field of fields) setError(field, { message });
    } else if (isConflictError(e)) {
      const message = `${e.message}　別の値に直して再送信してください`;
      const field = e.fields?.find(
        (field) => field === "loginId" || field === "email",
      );
      if (field === undefined) setError("root.server", { message });
      else setError(field, { message }, { shouldFocus: true });
    } else if (e.status === 403) {
      setError("root.server", {
        message: "この操作を行う権限がありません",
      });
    } else if (e.status === 503) {
      setError("root.server", {
        message:
          "アカウントの登録を利用できません。運用者に、設定を確かめるよう伝えてください",
      });
    } else {
      setError("root.server", {
        message: "登録できませんでした。時間をおいて、もう一度お試しください",
      });
    }
  };

  const currentAttempt = (id: number) => {
    const current = attempt.current;
    return current.id === id && current.doc !== "unmounted" ? current : null;
  };

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    const id = attempt.current.id + 1;
    attempt.current = { id, phase: "pending", doc: "active" };
    setSubmission({ id, phase: "pending" });

    let completed = false;
    try {
      await handleSubmit(async (values) => {
        if (currentAttempt(id)?.doc !== "active") return;

        let result: AccountCreated;
        try {
          result = await submitAccount(toRequest(values));
        } catch (error) {
          if (!isApiError(error)) throw error;
          if (currentAttempt(id) !== null) showSubmitError(error);
          return;
        }

        onIssued?.();
        const current = currentAttempt(id);
        if (current === null) return;
        onRegistered({
          loginId: result.loginId,
          initialPassword:
            current.doc === "active" ? result.initialPassword : null,
        });
        completed = true;
      })(event);
    } catch {
      if (currentAttempt(id) !== null) {
        setError("root.server", {
          message: "登録できたか確かめられませんでした。一覧で確かめてください",
        });
      }
      // 例外には初期パスワードや個人情報が含まれ得るので、値や原因を渡さずに報告する。
      reportError(new Error("アカウントの登録結果を処理できませんでした"));
    } finally {
      // handleSubmit のエラー反映を待つ。成功の場合はフォームの取り外しまで待たせる。
      if (!completed && currentAttempt(id) !== null)
        setSubmission({ id, phase: "settled" });
    }
  }

  const message = (name: AccountFieldName) => errors[name]?.message;

  return (
    <form onSubmit={onSubmit} noValidate>
      <p className="mb-4 text-sm text-text-muted">
        「必須」の項目は入力してください。
      </p>
      <TextField
        label="社員ID"
        requiredMark
        hint="半角英数字と「.」「_」「-」の3〜32文字。大文字と小文字は区別せず、重複できません"
        autoComplete="off"
        error={message("loginId")}
        {...register("loginId")}
      />
      <TextField
        label="本名"
        requiredMark
        hint="1〜50文字。表示名の初期値になります"
        autoComplete="off"
        error={message("legalName")}
        {...legalName}
        onChange={(event) => {
          void legalName.onChange(event);
          if (!displayNameEdited.current)
            setValue("displayName", initialDisplayName(event.target.value), {
              shouldDirty: true,
            });
        }}
      />
      <TextField
        label="表示名"
        requiredMark
        hint="1〜30文字。ほかの人に表示される名前です"
        autoComplete="off"
        error={message("displayName")}
        {...displayName}
        onChange={(event) => {
          displayNameEdited.current = true;
          void displayName.onChange(event);
        }}
      />
      <TextField
        label="メールアドレス"
        requiredMark
        type="email"
        autoComplete="off"
        error={message("email")}
        {...register("email")}
      />
      <SelectField
        label="所属部署"
        requiredMark
        error={message("departmentId")}
        {...register("departmentId")}
      >
        <option value="">選択してください</option>
        {departments.map((department) => (
          <option key={department.id} value={department.id}>
            {department.name}
          </option>
        ))}
      </SelectField>
      <TextField
        label="内線番号（任意）"
        hint="半角数字とハイフンの10文字以内"
        autoComplete="off"
        error={message("extension")}
        {...register("extension")}
      />
      <TextField
        label="役職（任意）"
        autoComplete="off"
        error={message("jobTitle")}
        {...register("jobTitle")}
      />
      <div className="mb-4">
        <div className="flex items-baseline gap-2">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1 size-5 shrink-0"
              aria-required="true"
              aria-invalid={errors.emailConfirmed ? true : undefined}
              aria-describedby={
                errors.emailConfirmed ? confirmErrorId : undefined
              }
              {...register("emailConfirmed")}
            />
            会社が発行したメールアドレスだと確認しました
          </label>
          <span
            aria-hidden="true"
            className="shrink-0 text-xs font-bold text-danger"
          >
            必須
          </span>
        </div>
        {errors.emailConfirmed && (
          <p id={confirmErrorId} className="mt-1 text-sm text-danger">
            {errors.emailConfirmed.message}
          </p>
        )}
      </div>
      <p className="mb-3">
        初期パスワードは、登録の成功後に一度だけ表示します。
      </p>
      {errors.root?.server && (
        <Alert tone="error" role="alert" as="p">
          {errors.root.server.message}
        </Alert>
      )}
      {submitting && (
        <p role="status" className="mb-3">
          登録しています。完了するまで、この画面から移動できません
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={submitting}>
          登録する
        </Button>
        <Button
          variant="secondary"
          disabled={submitting}
          onClick={() => void navigate("/accounts")}
        >
          キャンセル
        </Button>
      </div>
    </form>
  );
}
