import {
  useMutation,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useSignedInUserId } from "../auth";
import { useReauth } from "../auth/hooks/useReauth";
import { cancelFirstOtherAnnouncements, channelKeys } from "../channels";
import { channelFolderKeys } from "../channel-folders/keys";
import { caseRequestChoiceKeys, caseRequestKeys } from "../case-requests";
import { caseKeys } from "../cases/keys";
import { profileKeys } from "../profile";
import {
  discardMutations,
  sendWhenOnline,
  WAIT_IN_MUTATION_FN,
} from "../management-access";
import {
  changeDepartmentOwner,
  createDepartment,
  deactivateDepartment,
  reassignDepartment,
  renameDepartment,
  type Department,
  type OwnerAssignment,
  type ReassignInput,
} from "./department-api";
import { departmentKeys } from "./query-keys";
import { ConfirmationChangedError, NotSentError } from "./write-errors";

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
  const userId = useSignedInUserId();
  const mutationKey = departmentKeys.write(userId);
  const { withReauth: reauth } = useReauth();
  // 通信の復帰待ちは、喪失の合図で取り消せるように mutationFn の中で待つ（各操作の networkMode で指定する）
  const withReauth = <R>(
    title: string,
    operation: () => Promise<R>,
    signal?: AbortSignal,
  ) =>
    sendWhenOnline(queryClient, [signal], () =>
      reauth(title, operation, signal),
    );
  const onSuccess = () =>
    Promise.all(
      [departmentKeys.all, channelFolderKeys.all, profileKeys.all].map(
        (queryKey) => queryClient.invalidateQueries({ queryKey }),
      ),
    );
  // 作成・交代で専用チャンネルへ自動参加し、改名でそのチャンネル名が変わる。
  const onSuccessWithChannels = async () => {
    // 新しい部署・名前・本人の自動参加を、他部署の欄の最初の取得が操作の前の応答で確定させない
    await cancelFirstOtherAnnouncements(queryClient, userId);
    await Promise.all([
      onSuccess(),
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
    ]);
  };
  return {
    create: useMutation({
      mutationKey,
      networkMode: WAIT_IN_MUTATION_FN,
      mutationFn: ({
        signal,
        ...input
      }: {
        name: string;
        description: string;
        ownerUserId?: string;
        previousDepartmentSuccessorUserId?: string;
        signal?: AbortSignal;
      }) =>
        sendWithReauth(
          withReauth,
          "部署の作成",
          () => createDepartment(input, signal),
          signal,
        ),
      onSuccess: onSuccessWithChannels,
    }),
    rename: useMutation({
      mutationKey,
      networkMode: WAIT_IN_MUTATION_FN,
      mutationFn: (input: {
        id: string;
        version: number;
        name: string;
        signal?: AbortSignal;
      }) =>
        sendWithReauth(
          withReauth,
          "部署名の変更",
          () =>
            renameDepartment(
              input.id,
              {
                name: input.name,
                version: input.version,
              },
              input.signal,
            ),
          input.signal,
        ),
      onSuccess: onSuccessWithChannels,
    }),
    changeOwner: useMutation({
      mutationKey,
      networkMode: WAIT_IN_MUTATION_FN,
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
      mutationKey,
      networkMode: WAIT_IN_MUTATION_FN,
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
        // 「（無効）」を付けるため、他部署の欄の最初の取得を、無効化の前の応答で確定させない
        await cancelFirstOtherAnnouncements(queryClient, userId);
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
    reassign: useMutation({
      mutationKey,
      networkMode: WAIT_IN_MUTATION_FN,
      mutationFn: ({
        id,
        input,
        confirmed,
        signal,
      }: {
        id: string;
        input: ReassignInput;
        confirmed: () => boolean;
        signal: AbortSignal;
      }) =>
        sendWithReauth(
          withReauth,
          "担当部署の付け替え",
          () => {
            if (!confirmed())
              return Promise.reject(new ConfirmationChangedError());
            return reassignDepartment(id, input, signal);
          },
          signal,
        ),
      retry: false,
      async onSuccess() {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: departmentKeys.all,
            // ダイアログの結果を案内してから、条件と対象一覧を取り直す。
            predicate: ({ queryKey }) =>
              queryKey[3] !== "deactivation" &&
              queryKey[3] !== "reassignment-targets",
          }),
          ...[
            channelKeys.all,
            caseKeys.all,
            caseRequestKeys.all,
            caseRequestChoiceKeys.departments,
          ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
        ]);
      },
    }),
  };
}

export function discardDepartmentMutations(
  queryClient: QueryClient,
  userId: string,
) {
  discardMutations(queryClient, {
    mutationKey: departmentKeys.write(userId),
    exact: true,
  });
}
