import { AppError } from "./app-error";

const lengthMismatch = () =>
  new AppError("VALIDATION_ERROR", "ファイルを最後まで受け取れませんでした", {
    fields: ["Content-Length"],
  });

/** 呼び出し元で検証済みの Content-Length だけを読み、超過したら途中で止める。 */
export async function readExactBody(
  body: ReadableStream<Uint8Array> | null,
  expected: number,
): Promise<Uint8Array> {
  const out = new Uint8Array(expected);
  let total = 0;
  if (body !== null) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.length > expected) {
        await reader.cancel();
        throw lengthMismatch();
      }
      out.set(value, total);
      total += value.length;
    }
  }
  if (total !== expected) throw lengthMismatch();
  return out;
}
