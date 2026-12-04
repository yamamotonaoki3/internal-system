import { useState, type ReactNode } from "react";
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

function AvatarImage({
  src,
  alt,
  fallback,
}: {
  src: string;
  alt: string;
  fallback: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <img
      className="h-full w-full object-contain"
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
    />
  );
}

export function UserAvatar({
  userId,
  displayName,
  avatarVersion,
  size,
  decorative = false,
}: UserAvatarProps) {
  const initial = (
    <span aria-hidden={decorative || undefined}>
      {Array.from(displayName)[0]}
    </span>
  );
  const src = avatarVersion === null ? null : avatarUrl(userId, avatarVersion);
  return (
    <span
      className={`${SIZES[size]} shrink-0 items-center justify-center overflow-hidden rounded-full bg-bg font-bold text-text`}
    >
      {src === null ? (
        initial
      ) : (
        <AvatarImage
          key={src}
          src={src}
          alt={decorative ? "" : displayName}
          fallback={initial}
        />
      )}
    </span>
  );
}
