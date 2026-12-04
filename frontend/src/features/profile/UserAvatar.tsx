import { avatarUrl } from "./api/profile-api";

const SIZES = {
  sm: "inline-flex h-8 w-8",
  lg: "inline-flex h-16 w-16",
} as const;

type UserAvatarProps = {
  userId: string;
  displayName: string;
  avatarVersion: string | null;
  size: keyof typeof SIZES;
  decorative?: boolean;
};

export function UserAvatar({
  userId,
  displayName,
  avatarVersion,
  size,
  decorative = false,
}: UserAvatarProps) {
  return (
    <span
      className={`${SIZES[size]} shrink-0 items-center justify-center overflow-hidden rounded-full bg-bg font-bold text-text`}
    >
      {avatarVersion === null ? (
        <span aria-hidden={decorative || undefined}>
          {Array.from(displayName)[0]}
        </span>
      ) : (
        <img
          className="h-full w-full object-contain"
          src={avatarUrl(userId, avatarVersion)}
          alt={decorative ? "" : displayName}
        />
      )}
    </span>
  );
}
