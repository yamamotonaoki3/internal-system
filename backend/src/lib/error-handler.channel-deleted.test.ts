import { Hono } from "hono";
import { expect, it } from "vitest";
import { AppError } from "./app-error";
import { handleError } from "./error-handler";

it("#498 2-6 AC-7（AC-4）: CHANNEL_DELETED はコードとメッセージを持つ 404 になる", async () => {
  const app = new Hono();
  app.onError(handleError);
  app.get("/", () => {
    throw new AppError("CHANNEL_DELETED", "このチャンネルは削除されました");
  });
  const response = await app.request("/");
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({
    code: "CHANNEL_DELETED",
    message: "このチャンネルは削除されました",
  });
});
