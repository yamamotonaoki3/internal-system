// メッセージのその場の編集欄。Enter は改行、Ctrl+Enter（Mac は Cmd+Enter）か「保存」で保存、Esc か「キャンセル」でやめる。
// 画面を離れる前に確認を出し、編集中の本文は端末に保存しない（#245）。
import { zodResolver } from "@hookform/resolvers/zod";
import { useState, type KeyboardEvent } from "react";
import type { Mention } from "../../../../../shared/message-rules";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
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
  originalBody: string;
  originalMentions: readonly Mention[];
  /** 見える添付があるか（あれば本文を空にして保存できる。#270） */
  hasAttachments: boolean;
  onClose: () => void;
};

export function MessageEditForm({
  roomId,
  parentMessageId,
  messageId,
  originalBody,
  originalMentions,
  hasAttachments,
  onClose,
}: MessageEditFormProps) {
  const edit = useEditMessage(roomId, parentMessageId);
  const [mentions, setMentions] = useState<Mention[]>([...originalMentions]);
  const {
    handleSubmit,
    reset,
    setError,
    setFocus,
    control,
    formState: { errors, isSubmitting },
  } = useForm<MessageFormValues>({
    // 見える添付がある投稿は、本文を空にして保存できる（#270・決定3）
    resolver: zodResolver(messageFormSchemaFor({ hasAttachments })),
    defaultValues: { body: originalBody },
  });
  const unchanged =
    useWatch({ control, name: "body" }) === originalBody &&
    JSON.stringify(mentions) === JSON.stringify(originalMentions);
  useLeaveGuard({
    isDirty: !unchanged,
    onDiscard: () => {
      reset();
      setMentions([...originalMentions]);
    },
    focus: () => setFocus("body"),
    searchParam: parentMessageId == null ? undefined : "thread",
  });

  const onSubmit = async (values: MessageFormValues) => {
    try {
      await edit.mutateAsync({ messageId, body: values.body, mentions });
    } catch (e) {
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
      if (!isSubmitting && !unchanged) void handleSubmit(onSubmit)();
    }
  };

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
            }}
            inputRef={field.ref}
            onKeyDown={handleKey}
          />
        )}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={isSubmitting || unchanged}>
          保存
        </Button>
        <Button variant="secondary" onClick={onClose}>
          キャンセル
        </Button>
      </div>
    </form>
  );
}
