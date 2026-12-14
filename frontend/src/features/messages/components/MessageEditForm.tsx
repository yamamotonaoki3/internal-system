// メッセージのその場の編集欄。Enter は改行、Ctrl+Enter（Mac は Cmd+Enter）か「保存」で保存、Esc か「キャンセル」でやめる。
// 画面を離れる前に確認を出し、編集中の本文は端末に保存しない（#245）。
import { zodResolver } from "@hookform/resolvers/zod";
import { useState, type KeyboardEvent } from "react";
import type { Mention } from "../../../../../shared/message-rules";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { WriteStoppedError } from "../../../lib/write-stop";
import { useLeaveGuard } from "../../leave-guard";
import { describeError, isApiError } from "../describe-error";
import { MentionTextArea } from "./MentionTextArea";
import { useEditMessage } from "../hooks/useEditMessage";
import {
  messageFormSchemaFor,
  type MessageFormValues,
} from "../schemas/message-form";

type MessageEditFormProps = {
  roomId: string;
  /** 返信のときは、スレッドの親の ID（結果をスレッドのキャッシュに反映する） */
  parentMessageId?: string | null;
  messageId: string;
  /** 編集の前の本文 */
  originalBody: string | undefined;
  originalMentions: readonly Mention[] | undefined;
  /** 見える添付があるか（あれば本文を空にして保存できる。#270） */
  hasAttachments: boolean;
  showMissingSourceNotice?: boolean;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};

export function MessageEditForm({
  roomId,
  parentMessageId,
  messageId,
  originalBody,
  originalMentions,
  hasAttachments,
  showMissingSourceNotice,
  onClose,
  onDirtyChange,
}: MessageEditFormProps) {
  const edit = useEditMessage(roomId, parentMessageId);
  const [initialMentions] = useState(() => [...(originalMentions ?? [])]);
  const [mentions, setMentions] = useState(initialMentions);
  const {
    handleSubmit,
    reset,
    setError,
    setFocus,
    control,
    formState: { errors, isSubmitting, defaultValues },
  } = useForm<MessageFormValues>({
    // 見える添付がある投稿は、本文を空にして保存できる（#270・決定3）
    resolver: zodResolver(messageFormSchemaFor({ hasAttachments })),
    defaultValues: { body: originalBody ?? "" },
  });
  const body = useWatch({ control, name: "body" });
  const sourceAvailable = originalBody !== undefined;
  const referenceBody = originalBody ?? defaultValues?.body;
  const referenceMentions = originalMentions ?? initialMentions;
  const isUnchanged = (body: string, mentions: readonly Mention[]) =>
    body === referenceBody &&
    JSON.stringify(mentions) === JSON.stringify(referenceMentions);
  const unchanged = isUnchanged(body, mentions);
  const canSubmit = sourceAvailable && !isSubmitting && !unchanged;
  useLeaveGuard({
    isDirty: !unchanged,
    onDiscard: () => {
      reset();
      setMentions([...referenceMentions]);
      onDirtyChange?.(false);
    },
    focus: () => setFocus("body"),
    searchParam: parentMessageId == null ? undefined : "thread",
  });

  const onSubmit = async (values: MessageFormValues) => {
    if (!sourceAvailable) return;
    try {
      await edit.mutateAsync({ messageId, body: values.body, mentions });
    } catch (e) {
      // 読むだけに切り替わって送らなかった。欄は切り替えで外れる
      if (e instanceof WriteStoppedError) return;
      if (!isApiError(e)) throw e;
      // サーバーが返した fields に body があれば入力欄のエラーに、それ以外は上に出す
      if (e.status === 422 && (e.fields ?? []).includes("body"))
        setError("body", { message: e.message });
      else setError("root.server", { message: describeError(e) });
      return;
    }
    onClose();
  };

  const handleKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      onClose();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (canSubmit) void handleSubmit(onSubmit)();
    }
  };

  // 取得前の本文は、利用者が手を入れていなければ表示しない。
  if (!sourceAvailable && unchanged) return null;
  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      {errors.root?.server?.message && (
        <Alert tone="error" role="alert">
          {errors.root.server.message}
        </Alert>
      )}
      <Controller
        name="body"
        control={control}
        render={({ field }) => (
          <MentionTextArea
            roomId={roomId}
            label="メッセージの編集"
            hint="Enter で改行、Ctrl+Enter（Mac は Cmd+Enter）で保存、Esc でやめます"
            error={errors.body?.message}
            body={field.value}
            mentions={mentions}
            onChange={(nextBody, nextMentions) => {
              field.onChange(nextBody);
              setMentions(nextMentions);
              onDirtyChange?.(!isUnchanged(nextBody, nextMentions));
            }}
            inputRef={field.ref}
            onKeyDown={handleKey}
          />
        )}
      />
      {showMissingSourceNotice && (
        <Alert tone="info" role="status" as="p">
          {parentMessageId == null
            ? "元の投稿が読み込まれていないため、保存できません。「キャンセル」を押し、投稿を開いて編集し直してください。"
            : "元の返信が読み込まれていないため、保存できません。「以前の返信を表示」で読み込むと保存できます。「キャンセル」を押し、返信を開いて編集し直すこともできます。"}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" disabled={!canSubmit}>
          保存
        </Button>
        <Button variant="secondary" onClick={onClose}>
          キャンセル
        </Button>
      </div>
    </form>
  );
}
