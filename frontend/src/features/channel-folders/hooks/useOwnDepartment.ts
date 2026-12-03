import { useSession, useSignedInUserId } from "../../auth";
import { useMyProfile } from "../../profile";

export function useOwnDepartment() {
  const session = useSession();
  const userId = useSignedInUserId();
  const profile = useMyProfile();
  const errors = { sessionError: session.error, profileError: profile.error };

  // 取り直しに失敗しても、本人と確認できたデータは表示に使える。
  if (
    userId === undefined ||
    session.data?.user.id !== userId ||
    profile.data?.id !== userId
  ) {
    return { userId: undefined, department: undefined, ...errors };
  }

  return { userId, department: profile.data.department, ...errors };
}
