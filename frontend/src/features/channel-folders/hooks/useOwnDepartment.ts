import { useSession, useSignedInUserId } from "../../auth";
import { useMyProfile } from "../../profile";
import { useChannelFolders } from "./useChannelFolders";

export function useOwnDepartment() {
  const session = useSession();
  const userId = useSignedInUserId();
  const profile = useMyProfile();
  // 取り直しに失敗しても、本人と確認できたデータは表示に使える。
  const ownDepartment =
    userId !== undefined &&
    session.data?.user.id === userId &&
    profile.data?.id === userId
      ? { userId, department: profile.data.department }
      : { userId: undefined, department: undefined };
  const folderList = useChannelFolders(
    ownDepartment.userId,
    ownDepartment.department?.id ?? "",
    "normal",
  );
  return {
    ...ownDepartment,
    folderList,
    sessionError: session.error,
    profileError: profile.error,
  };
}
