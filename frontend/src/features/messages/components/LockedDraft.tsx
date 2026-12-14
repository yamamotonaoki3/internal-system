// アーカイブで書き込めなくなった入力欄の残り（#500）。書きかけを選んでコピーできる読み取り専用の欄にする。送る手段は持たない。
import type { Ref } from "react";
import type { FieldErrors } from "react-hook-form";
import { Alert } from "../../../components/Alert";
import { TextAreaField } from "../../../components/TextAreaField";
import { isBlankDraft } from "../../drafts";
import type { MessageFormValues } from "../schemas/message-form";

/** 送ろうとして失敗していたら、その知らせ。404 はアーカイブによる拒否として言い分ける */
function failureText(
  errors: FieldErrors<MessageFormValues>,
): string | undefined {
  const server = errors.root?.server;
  if (server?.type === "404") return "アーカイブされたため送信できませんでした";
  const message = server?.message ?? errors.body?.message;
  return message === undefined ? undefined : `送信できませんでした。${message}`;
}

export function LockedDraft({
  body,
  errors,
  ref,
}: {
  body: string;
  errors: FieldErrors<MessageFormValues>;
  ref?: Ref<HTMLTextAreaElement>;
}) {
  const failure = failureText(errors);
  const hasBody = !isBlankDraft(body);
  if (!hasBody && failure === undefined) return null;
  return (
    <div>
      {failure !== undefined && (
        <Alert tone="error" role="alert">
          {failure}
        </Alert>
      )}
      {hasBody && (
        <TextAreaField
          ref={ref}
          label="書きかけの文"
          hint="アーカイブされたため送信できません。必要なら選択してコピーしてください"
          value={body}
          readOnly
        />
      )}
    </div>
  );
}
