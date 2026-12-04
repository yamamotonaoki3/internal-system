import { describe, expect, it, vi } from "vitest";
import { ascii } from "../../test/attachment-files";
import { readExactBody } from "./read-exact-body";

describe("#141 AC-4 申告の長さと一致する本文だけを受け付ける", () => {
  it("#141 AC-4: 複数の断片を連結する", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(ascii("ab"));
        controller.enqueue(ascii("c"));
        controller.close();
      },
    });
    expect(await readExactBody(stream, 3)).toEqual(ascii("abc"));
  });

  it("#141 AC-4: 本文が不足すると 422 になる", async () => {
    await expect(
      readExactBody(new Response("ab").body, 3),
    ).rejects.toMatchObject({
      status: 422,
      details: { fields: ["Content-Length"] },
    });
  });

  it("#141 AC-4: 本文が削除されていた場合も申告値との不一致として扱う", async () => {
    await expect(readExactBody(null, 1)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      userMessage: "ファイルを最後まで受け取れませんでした",
      details: { fields: ["Content-Length"] },
    });
  });

  it("#141 AC-4: 上限を越えた時点で読み取りを取り消す", async () => {
    const cancel = vi.fn();
    const pull = vi.fn(
      (controller: ReadableStreamDefaultController<Uint8Array>) =>
        controller.enqueue(ascii("ab")),
    );
    const stream = new ReadableStream({ pull, cancel }, { highWaterMark: 0 });
    await expect(readExactBody(stream, 1)).rejects.toMatchObject({
      status: 422,
      details: { fields: ["Content-Length"] },
    });
    expect(pull).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
