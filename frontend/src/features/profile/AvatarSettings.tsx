import { useLayoutEffect, useRef, useState } from "react";
import { validateAvatarCandidate } from "../../../../shared/profile-rules";
import { Alert } from "../../components/Alert";
import { Button } from "../../components/Button";
import { FileInput } from "../../components/FileInput";
import { describeError, isApiError } from "./describe-error";
import { useDeleteMyAvatar } from "./hooks/useDeleteMyAvatar";
import { useMyProfile } from "./hooks/useMyProfile";
import { useUploadMyAvatar } from "./hooks/useUploadMyAvatar";
import { UserAvatar } from "./UserAvatar";

const ERRORS = {
  type: "JPEG・PNG・WebP の画像を選んでください",
  size: "2MB 以下の画像を選んでください",
} as const;
type Feedback = { kind: "file" | "error" | "success" | "notice"; text: string };

export function AvatarSettings() {
  const profile = useMyProfile();
  const upload = useUploadMyAvatar();
  const remove = useDeleteMyAvatar();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [checkingImage, setCheckingImage] = useState(false);
  const imageCheck = useRef<AbortController | null>(null);
  const pending = checkingImage || upload.isPending || remove.isPending;
  // 画面を離れたり利用者が替わったりした後に、復号結果で送信を始めない。
  useLayoutEffect(() => () => imageCheck.current?.abort(), [profile.data?.id]);
  // プロフィール全体の読み込み・取得失敗は、同じ画面の ProfileForm が表示する。
  if (profile.data === undefined) return null;
  const { id, displayName, avatarVersion } = profile.data;

  async function select(files: File[]) {
    const file = files[0];
    if (file === undefined || pending || imageCheck.current !== null) return;
    const invalid = validateAvatarCandidate(file);
    if (invalid !== null) {
      setFeedback({ kind: "file", text: ERRORS[invalid] });
      return;
    }
    setFeedback(null);
    const check = new AbortController();
    imageCheck.current = check;
    setCheckingImage(true);
    try {
      const bitmap = await createImageBitmap(file);
      bitmap.close();
    } catch {
      if (!check.signal.aborted)
        setFeedback({ kind: "file", text: "画像を読み取れませんでした" });
      return;
    } finally {
      imageCheck.current = null;
      setCheckingImage(false);
    }
    if (check.signal.aborted) return;
    upload.mutate(file, {
      onSuccess: () =>
        setFeedback({ kind: "success", text: "アバター画像を変更しました" }),
      onError: (error: unknown) =>
        setFeedback({
          kind: isApiError(error) && error.status === 422 ? "file" : "error",
          text: describeError(error),
        }),
    });
  }

  function confirmRemoval() {
    setFeedback(null);
    remove.mutate(undefined, {
      onSuccess: () =>
        setFeedback({ kind: "success", text: "アバター画像を削除しました" }),
      onError: (error: unknown) => {
        if (
          error instanceof Error &&
          error.message === "再認証を中止しました"
        ) {
          setFeedback({ kind: "notice", text: error.message });
          return;
        }
        setFeedback({ kind: "error", text: describeError(error) });
      },
    });
  }

  return (
    <section className="mb-6 space-y-2" aria-label="アバター画像">
      {feedback?.kind === "error" && (
        <Alert tone="error" role="alert">
          {feedback.text}
        </Alert>
      )}
      <UserAvatar
        userId={id}
        displayName={displayName}
        avatarVersion={avatarVersion}
        size="lg"
      />
      <p className="text-sm text-text-muted">JPEG・PNG・WebP、2MB 以下</p>
      <FileInput
        label="アバター画像を選ぶ"
        disabled={pending}
        onSelect={(files) => void select(files)}
      />
      {feedback?.kind === "file" && (
        <Alert tone="error" role="alert">
          {feedback.text}
        </Alert>
      )}
      {avatarVersion !== null && (
        <Button variant="secondary" disabled={pending} onClick={confirmRemoval}>
          アバター画像を削除
        </Button>
      )}
      {upload.isPending && <p role="status">アバター画像を送信しています</p>}
      {(feedback?.kind === "success" || feedback?.kind === "notice") && (
        <p role="status">{feedback.text}</p>
      )}
    </section>
  );
}
