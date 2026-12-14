// 部署作成の入力（S-08）。オーナーを指名しなければ、作った全体管理者がオーナーになる。成功したら一覧へ移る。
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useNavigate } from "react-router";
import { z } from "zod";
import {
  departmentDescriptionSchema,
  departmentNameSchema,
} from "../../../../shared/department-rules";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { useLeaveGuard } from "../leave-guard";
import { TextField } from "../../components/TextField";
import { useSignedInUserId } from "../auth";
import { fetchOwnerCandidates } from "./department-api";
import { needsSuccessor } from "./owner-selection";
import { OwnerSelectFields } from "./OwnerSelectFields";
import { linkAbort, reportForbiddenRead } from "../management-access";
import { departmentKeys } from "./query-keys";
import { useDepartmentMutations } from "./useDepartmentMutations";
import { describeWriteError, isDepartmentAccessDenied } from "./write-errors";

const formSchema = z.object({
  name: departmentNameSchema,
  description: departmentDescriptionSchema,
});
type FormValues = z.infer<typeof formSchema>;

export const DEPARTMENT_CREATED_STATE = { departmentCreated: true } as const;

export function DepartmentCreateForm({
  onForbidden,
  signal,
}: { onForbidden?: () => void; signal?: AbortSignal } = {}) {
  const navigate = useNavigate();
  const userId = useSignedInUserId();
  const { create } = useDepartmentMutations();
  const candidates = useQuery({
    queryKey: departmentKeys.ownerCandidates(userId),
    queryFn: ({ signal }) =>
      reportForbiddenRead(fetchOwnerCandidates(signal), onForbidden),
    enabled: userId !== undefined,
    retry: false,
  });
  const [ownerUserId, setOwnerUserId] = useState("");
  const [successorUserId, setSuccessorUserId] = useState("");
  const [successorError, setSuccessorError] = useState<string>();
  const [serverError, setServerError] = useState<string>();
  const [writeDenied, setWriteDenied] = useState(false);
  const pendingCreate = useRef<AbortController | null>(null);
  const readDenied = isDepartmentAccessDenied(candidates.error);
  useLayoutEffect(() => () => pendingCreate.current?.abort(), []);
  useLayoutEffect(() => {
    if (!readDenied) return;
    pendingCreate.current?.abort();
    onForbidden?.();
  }, [readDenied, onForbidden]);
  const {
    register,
    handleSubmit,
    reset,
    setFocus,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: "", description: "" },
  });
  const { release } = useLeaveGuard({
    isDirty: isDirty || ownerUserId !== "" || successorUserId !== "",
    onDiscard: reset,
    focus: () => setFocus("name"),
  });

  const submit = async (values: FormValues) => {
    setServerError(undefined);
    const owner = candidates.data?.find((c) => c.id === ownerUserId);
    if (needsSuccessor(owner) && successorUserId === "") {
      setSuccessorError("元部署の後任を選んでください");
      return;
    }
    setSuccessorError(undefined);
    const operation = linkAbort(signal);
    pendingCreate.current = operation;
    try {
      await create.mutateAsync({
        name: values.name,
        description: values.description,
        signal: operation.signal,
        ...(ownerUserId === "" ? {} : { ownerUserId }),
        ...(successorUserId === ""
          ? {}
          : { previousDepartmentSuccessorUserId: successorUserId }),
      });
    } catch (error) {
      if (operation.signal.aborted) return;
      if (isDepartmentAccessDenied(error)) {
        setWriteDenied(true);
        onForbidden?.();
        return;
      }
      const message = describeWriteError(error);
      if (message === null) throw error;
      setServerError(message);
      return;
    } finally {
      pendingCreate.current = null;
    }
    if (operation.signal.aborted) return;
    release();
    await navigate("/departments", { state: DEPARTMENT_CREATED_STATE });
  };

  if (readDenied || writeDenied) return null;
  return (
    <form onSubmit={(event) => void handleSubmit(submit)(event)} noValidate>
      <TextField
        label="部署名"
        maxLength={50}
        error={errors.name ? "部署名を1〜50文字で入力してください" : undefined}
        {...register("name")}
      />
      <TextField
        label="説明"
        maxLength={500}
        error={
          errors.description ? "説明は500文字以内で入力してください" : undefined
        }
        {...register("description")}
      />
      {candidates.isError && (
        <Alert tone="error" role="alert">
          オーナーの候補を取得できませんでした。再読み込みしてください。
        </Alert>
      )}
      <OwnerSelectFields
        ownerLabel="オーナー"
        noneLabel="指名しない（作成した自分がオーナー）"
        candidates={candidates.data ?? []}
        candidatesReady={candidates.isSuccess && !candidates.isFetching}
        ownerUserId={ownerUserId}
        successorUserId={successorUserId}
        successorError={successorError}
        onOwnerChange={setOwnerUserId}
        onSuccessorChange={setSuccessorUserId}
      />
      {serverError && (
        <Alert tone="error" role="alert">
          {serverError}
        </Alert>
      )}
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? "作成中" : "作成"}
      </Button>
    </form>
  );
}
