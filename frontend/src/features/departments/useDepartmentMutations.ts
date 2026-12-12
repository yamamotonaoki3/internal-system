import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useReauth } from "../auth/hooks/useReauth";
import { channelKeys } from "../channels";
import { channelFolderKeys } from "../channel-folders/keys";
import { caseRequestChoiceKeys, caseRequestKeys } from "../case-requests";
import { caseKeys } from "../cases/keys";
import { profileKeys } from "../profile";
import {
  changeDepartmentOwner,
  createDepartment,
  deactivateDepartment,
  renameDepartment,
  type Department,
  type OwnerAssignment,
} from "./department-api";
import { departmentKeys } from "./query-keys";
import { NotSentError } from "./write-errors";

/** 再認証（必要なら）を挟んで書き込む。再認証が完了しなかった場合は、要求を送らずに NotSentError にする */
async function sendWithReauth<T>(
  withReauth: <R>(
    title: string,
    operation: () => Promise<R>,
    signal?: AbortSignal,
  ) => Promise<R>,
  title: string,
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let sent = false;
  try {
    return await withReauth(
      title,
      () => {
        sent = true;
        return operation();
      },
      signal,
    );
  } catch (error) {
    if (sent) throw error;
    throw new NotSentError({ cause: error });
  }
}

/** 部署の作成・改名・オーナー交代。成功したら、一覧とオーナー候補を取り直す（再読込なしで画面に反映する） */
export function useDepartmentMutations() {
  const queryClient = useQueryClient();
  const { withReauth } = useReauth();
  const onSuccess = () =>
    Promise.all(
      [departmentKeys.all, channelFolderKeys.all, profileKeys.all].map(
        (queryKey) => queryClient.invalidateQueries({ queryKey }),
      ),
    );
  // 作成・交代で専用チャンネルへ自動参加し、改名でそのチャンネル名が変わる。
  const onSuccessWithChannels = async () => {
    await Promise.all([
      onSuccess(),
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
    ]);
  };
  return {
    create: useMutation({
      mutationFn: (input: {
        name: string;
        description: string;
        ownerUserId?: string;
        previousDepartmentSuccessorUserId?: string;
      }) =>
        sendWithReauth(withReauth, "部署の作成", () => createDepartment(input)),
      onSuccess: onSuccessWithChannels,
    }),
    rename: useMutation({
      mutationFn: (input: {
        department: Department;
        name: string;
        signal?: AbortSignal;
      }) =>
        sendWithReauth(
          withReauth,
          "部署名の変更",
          () =>
            renameDepartment(
              input.department.id,
              {
                name: input.name,
                version: input.department.version,
              },
              input.signal,
            ),
          input.signal,
        ),
      onSuccess: onSuccessWithChannels,
    }),
    changeOwner: useMutation({
      mutationFn: (input: {
        department: Pick<Department, "id" | "version">;
        assignment: OwnerAssignment;
        signal?: AbortSignal;
        expected?: {
          ownerDepartmentId: string | null;
          ownerIsGlobalAdmin: boolean;
        };
      }) =>
        sendWithReauth(
          withReauth,
          "オーナーの変更",
          () =>
            changeDepartmentOwner(
              input.department.id,
              {
                ...input.assignment,
                version: input.department.version,
                ...(input.expected === undefined
                  ? {}
                  : {
                      expectedOwnerDepartmentId:
                        input.expected.ownerDepartmentId,
                      expectedOwnerIsGlobalAdmin:
                        input.expected.ownerIsGlobalAdmin,
                    }),
              },
              input.signal,
            ),
          input.signal,
        ),
      onSuccess: onSuccessWithChannels,
    }),
    deactivate: useMutation({
      mutationFn: ({
        id,
        version,
        signal,
      }: {
        id: string;
        version: number;
        signal: AbortSignal;
      }) =>
        sendWithReauth(
          withReauth,
          "部署の無効化",
          () => deactivateDepartment(id, version, signal),
          signal,
        ),
      retry: false,
      async onSuccess() {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: departmentKeys.all,
            // 完了するダイアログの確認をもう一度開かず、一覧・他画面を更新する。
            predicate: ({ queryKey }) => queryKey[3] !== "deactivation",
          }),
          ...[
            channelKeys.all,
            channelFolderKeys.all,
            caseKeys.all,
            caseRequestKeys.all,
            caseRequestChoiceKeys.departments,
          ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        ]);
      },
    }),
  };
}
