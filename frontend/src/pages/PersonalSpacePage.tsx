import { PersonalSpaceView } from "../features/personal-space";

export function PersonalSpacePage({ userId }: { userId: string }) {
  return <PersonalSpaceView userId={userId} />;
}
