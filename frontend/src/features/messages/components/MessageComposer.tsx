// メッセージの入力欄。Enter は改行、Ctrl+Enter（Mac は Cmd+Enter）か「送信」ボタンで送る。
// 送信中（投稿と一覧の取り直しが終わるまで）は「送信」を押せない。成功したら入力欄を空にする。
// 書きかけの本文は端末に下書きとして保存し（features/drafts）、入力欄を作り直すと復元する。送信に成功したら消す。
// ただし応答を待つ間に本文か宛先を変えていたら、成功しても空にせず消さない（#556 決まり2。書き足しを残す本人の決定）。
// 基準（最初は復元した値、なければ空。送信の成功の後は空）から変わっているあいだは、画面を離れる前に確認を出す（features/leave-guard）。
// 添付（#140）は選んだ順に送信前の一覧に持ち、送信時に1件ずつアップロードしてから投稿する。送信中は「送信を取り消す」で取り消せる。
// 失敗・取り消しでは投稿せず、一覧と本文を残す。添付は下書きに保存しない。
// parentMessageId を渡すと、そのスレッドへの返信の入力欄になる（名前は「返信」、下書きはスレッドごと）。部屋が替わっても、同じ部屋の別のスレッドへ替わっても、使う側が key で作り直す。
// publication を渡すと、添付ごとに公開範囲を選べる（#148。案件の部屋）。ファイルと選んだ値は1つの配列で持ち、取り消しで一緒に消える。
import { zodResolver } from "@hookform/resolvers/zod";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  DEFAULT_PUBLICATION_VISIBILITY,
  type PublicationVisibility,
} from "../../../../../shared/attachment-rules";
import type { Mention } from "../../../../../shared/message-rules";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Alert } from "../../../components/Alert";
import { Button } from "../../../components/Button";
import { WriteStoppedError } from "../../../lib/write-stop";
import {
  isBlankDraft,
  roomDraftScope,
  threadDraftScope,
  useDraft,
} from "../../drafts";
import { useLeaveGuard } from "../../leave-guard";
import { describeError, isApiError } from "../describe-error";
import {
  AttachmentList,
  type AttachmentPublicationConfig,
} from "./AttachmentList";
import { AttachmentPicker } from "./AttachmentPicker";
import { LockedDraft } from "./LockedDraft";
import { MentionTextArea } from "./MentionTextArea";
import { AttachmentUploadError, usePostMessage } from "../hooks/usePostMessage";
import {
  messageFormSchemaFor,
  type MessageFormValues,
} from "../schemas/message-form";

type MessageComposerProps = {
  roomId: string;
  /** 返信の入力欄にするときの、スレッドの親の ID */
  parentMessageId?: string;
  /** ログイン中の利用者のID。下書きのキーに使う。なければ下書きを読み書きしない */
  userId?: string;
  onPosted?: () => void;
  onPostError?: (error: unknown) => void;
  /** 添付ごとの公開範囲の選択（渡したときだけ出す） */
  publication?: AttachmentPublicationConfig;
  /** アーカイブで書き込めなくなった。送る手段を出さず、書きかけを選んでコピーできる欄に残す */
  locked?: boolean;
};

type PendingAttachment = { file: File; visibility: PublicationVisibility };

/** 読むだけに切り替わって打ち切った送信の、取り消しの理由 */
const STOPPED_BY_LOCK = "locked";

/** 宛先が同じか（利用者と、本文の中の始まり・終わりの組が、同じ順に並ぶ） */
function sameMentions(a: readonly Mention[], b: readonly Mention[]): boolean {
  return (
    a.length === b.length &&
    a.every((mention, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        mention.userId === other.userId &&
        mention.start === other.start &&
        mention.end === other.end
      );
    })
  );
}

/** 失敗の HTTP ステータス（読み取り専用の欄で、アーカイブによる拒否を言い分ける） */
function errorStatus(error: unknown): string | undefined {
  return isApiError(error) ? String(error.status) : undefined;
}

export function MessageComposer({
  roomId,
  parentMessageId,
  userId,
  onPosted,
  onPostError,
  publication,
  locked,
}: MessageComposerProps) {
  const lockedDraftRef = useRef<HTMLTextAreaElement>(null);
  const post = usePostMessage(roomId, parentMessageId);
  const draft = useDraft(
    userId,
    parentMessageId === undefined
      ? roomDraftScope(roomId)
      : threadDraftScope(roomId, parentMessageId),
  );
  const [mentions, setMentions] = useState<Mention[]>(draft.initialMentions);
  // 離れる前の確認で比べる相手。送信の成功で入力が残った後は、空と比べる
  const [baselineBody, setBaselineBody] = useState(draft.initialBody);
  // 入力のたびに本文と宛先を一緒に写す。送信の応答の時に、入力欄が作り直された後でも、この欄の最後の値と比べるため
  const latest = useRef({ body: draft.initialBody, mentions });
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const files = attachments.map((attachment) => attachment.file);
  const [canceled, setCanceled] = useState(false);
  const [uploadController, setUploadController] =
    useState<AbortController | null>(null);
  // 描画を切り替えただけでは次の添付や投稿が出るため、投稿の要求を出す前の送信は、切り替えと同時に打ち切る
  useLayoutEffect(() => {
    if (locked) uploadController?.abort(STOPPED_BY_LOCK);
  }, [locked, uploadController]);
  const {
    handleSubmit,
    reset,
    setError,
    setFocus,
    control,
    formState: { errors, isSubmitting },
  } = useForm<MessageFormValues>({
    // 添付を選んでいれば、本文は空でもよい（#270）。件数が変わるたびに選び直す
    resolver: zodResolver(
      messageFormSchemaFor({ hasAttachments: attachments.length > 0 }),
    ),
    defaultValues: { body: draft.initialBody },
  });
  const body = useWatch({ control, name: "body" });
  useLeaveGuard({
    isDirty: !isBlankDraft(body) && body !== baselineBody,
    onDiscard: draft.discard,
    // 読み取り専用の欄に替わった後は入力欄がないため、そちらへ戻す
    focus: () => {
      setFocus("body");
      lockedDraftRef.current?.focus();
    },
    searchParam: parentMessageId == null ? undefined : "thread",
  });

  /** 送信の成功の後始末。送った時のままなら空にして下書きを消し、待つ間に本文か宛先を変えていたら残す（#556 決まり2） */
  const settlePosted = (sent: { body: string; mentions: Mention[] }) => {
    setAttachments([]);
    setBaselineBody("");
    const unchanged =
      latest.current.body === sent.body &&
      sameMentions(latest.current.mentions, sent.mentions);
    if (!unchanged) return;
    // 復元した値に戻さず、空にする
    reset({ body: "" });
    setMentions([]);
    latest.current = { body: "", mentions: [] };
    draft.discard();
  };

  const onSubmit = async (values: MessageFormValues) => {
    const sent = { body: values.body, mentions };
    const controller = new AbortController();
    setUploadController(controller);
    setCanceled(false);
    try {
      await post.mutateAsync({
        body: values.body,
        mentions,
        files,
        ...(publication !== undefined && {
          publicationVisibilities: attachments.map(
            (attachment) => attachment.visibility,
          ),
        }),
        signal: controller.signal,
        // 投稿の要求を始めたら取り消せないため、ボタンを消す
        onUploaded: () => setUploadController(null),
      });
    } catch (e) {
      // 発行済みの投稿の失敗（API の応答）は、そのまま下で知らせる
      // WriteStoppedError は、入力欄が外れた後などに送る直前で止めた場合
      if (
        e instanceof WriteStoppedError ||
        (!isApiError(e) && controller.signal.reason === STOPPED_BY_LOCK)
      ) {
        // 読み取り専用の欄は、404 をアーカイブによる拒否として知らせる
        setError("root.server", {
          type: "404",
          message: "アーカイブされたため送信できませんでした",
        });
        return;
      }
      // 利用者が取り消したときは失敗として扱わず、取り消したことだけを伝える（投稿はしていない）
      if (e instanceof AttachmentUploadError && controller.signal.aborted) {
        setCanceled(true);
        return;
      }
      onPostError?.(e);
      if (e instanceof AttachmentUploadError) {
        setError("root.server", {
          type: errorStatus(e.cause),
          message: `${e.fileName}：アップロードできませんでした（${describeError(e.cause)}）`,
        });
        return;
      }
      if (!isApiError(e)) throw e;
      // サーバーが返した fields に body があれば入力欄のエラーに、それ以外は上に出す
      if (e.status === 422 && (e.fields ?? []).includes("body"))
        setError("body", { message: e.message });
      else
        setError("root.server", {
          type: errorStatus(e),
          message: describeError(e),
        });
      return;
    } finally {
      setUploadController(null);
    }
    settlePosted(sent);
    // 呼び出し側の後始末（一覧の取り直しなど）の失敗は、送信の失敗として表示しない。その場では受け止めず、外へ伝える（利用者の決定）
    onPosted?.();
  };

  const submitByShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      !event.nativeEvent.isComposing &&
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (!isSubmitting) void handleSubmit(onSubmit)();
    }
  };

  // 切り替えの後に届いた失敗も同じ部品が受けるので、送り直さずに知らせるだけでよい
  if (locked)
    return <LockedDraft ref={lockedDraftRef} body={body} errors={errors} />;

  return (
    // handleSubmit は送信の操作の中で組む（onSubmit は応答の後に入力の最後の値を参照から読むため、描画の間には渡さない）
    <form onSubmit={(event) => void handleSubmit(onSubmit)(event)} noValidate>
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
            label={parentMessageId === undefined ? "メッセージ" : "返信"}
            hint="Enter で改行、Ctrl+Enter（Mac は Cmd+Enter）で送信します"
            error={errors.body?.message}
            body={field.value}
            mentions={mentions}
            onChange={(nextBody, nextMentions) => {
              latest.current = { body: nextBody, mentions: nextMentions };
              field.onChange(nextBody);
              setMentions(nextMentions);
              draft.save(nextBody, nextMentions);
            }}
            inputRef={field.ref}
            onKeyDown={submitByShortcut}
          />
        )}
      />
      <AttachmentPicker
        files={files}
        disabled={isSubmitting}
        onAdd={(added) =>
          setAttachments((current) => [
            ...current,
            ...added.map((file) => ({
              file,
              visibility:
                publication?.defaultValue ?? DEFAULT_PUBLICATION_VISIBILITY,
            })),
          ])
        }
      />
      <AttachmentList
        files={files}
        disabled={isSubmitting}
        onRemove={(index) =>
          setAttachments((current) => current.filter((_, i) => i !== index))
        }
        publication={
          publication === undefined
            ? undefined
            : {
                config: publication,
                values: attachments.map((attachment) => attachment.visibility),
                onChange: (index, visibility) =>
                  setAttachments((current) =>
                    current.map((attachment, i) =>
                      i === index ? { ...attachment, visibility } : attachment,
                    ),
                  ),
              }
        }
      />
      {canceled && (
        <Alert tone="info" role="status">
          送信を取り消しました。
        </Alert>
      )}
      {draft.unavailable && (
        <Alert tone="info" role="status">
          この環境では下書きを一時保存できません。
        </Alert>
      )}
      <Button type="submit" disabled={isSubmitting}>
        送信
      </Button>
      {uploadController !== null && files.length > 0 && (
        <Button variant="secondary" onClick={() => uploadController?.abort()}>
          送信を取り消す
        </Button>
      )}
    </form>
  );
}
