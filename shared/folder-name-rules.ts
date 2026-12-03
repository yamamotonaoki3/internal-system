import { z } from "zod";

/** 名前の長さは UTF-16 の単位で数える（2-7 AC-9）。 */
export const FOLDER_NAME_MAX_LENGTH = 50;
export const FOLDER_NAME_TAKEN_MESSAGE = "同じ名前のフォルダがあります";

export const folderNameSchema = z
  .string()
  .trim()
  .min(1, "フォルダ名を入力してください")
  .refine((value) => value.length <= FOLDER_NAME_MAX_LENGTH, {
    message: `フォルダ名は${FOLDER_NAME_MAX_LENGTH}文字以内で入力してください`,
  })
  .refine(
    (value) =>
      ![...value].some((character) => {
        const code = character.charCodeAt(0);
        return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
      }),
    { message: "フォルダ名に制御文字は使えません" },
  );

export function folderNameKey(name: string): string {
  return name.trim().toLowerCase();
}
