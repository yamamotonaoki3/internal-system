// #506 AC-2：通信の復帰を待ってから送る。待つ間の取り消しと、利用者の切り替えでは送らない。
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authKeys } from "../auth";
import { sendWhenOnline } from "./send-when-online";

const ME = "testuser_506_waiting";
const session = (id = ME) => ({ user: { id } });

let client: QueryClient;
let send: ReturnType<typeof vi.fn<() => Promise<string>>>;
beforeEach(() => {
  client = new QueryClient();
  client.setQueryData(authKeys.session, session());
  send = vi.fn(() => Promise.resolve("送信"));
});
afterEach(() => onlineManager.setOnline(true));

const start = (...stops: (AbortSignal | undefined)[]) =>
  sendWhenOnline(client, stops, send).then(
    (value) => value,
    (error: Error) => error.name,
  );

describe("#506 AC-2 sendWhenOnline", () => {
  it("#506 AC-2: オンラインなら、そのまま送る（合図の扱いは送る側に任せる）", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(start(controller.signal)).resolves.toBe("送信");
  });

  it("#506 AC-2: 復帰を待って1回だけ送り、合図の無い欄があってもよい", async () => {
    onlineManager.setOnline(false);
    const controller = new AbortController();
    const result = start(undefined, controller.signal);
    onlineManager.setOnline(false);
    expect(send).not.toHaveBeenCalled();
    onlineManager.setOnline(true);
    await expect(result).resolves.toBe("送信");
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    controller.abort();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it.each(["待つ前", "待つ間"])(
    "#506 AC-2: 合図が%sに止まれば、取り消しで決着して送らない",
    async (when) => {
      onlineManager.setOnline(false);
      const first = new AbortController();
      const second = new AbortController();
      if (when === "待つ前") second.abort();
      const result = start(first.signal, second.signal);
      second.abort();
      await expect(result).resolves.toBe("AbortError");
      onlineManager.setOnline(true);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(["復帰した", "取り消した"])(
    "#506 AC-2: %sら、通信の購読と合図の登録を外す",
    async (end) => {
      const unsubscribed = vi.fn();
      const subscribe = onlineManager.subscribe.bind(onlineManager);
      const spy = vi
        .spyOn(onlineManager, "subscribe")
        .mockImplementation((listener) => {
          const unsubscribe = subscribe(listener);
          return () => {
            unsubscribed();
            unsubscribe();
          };
        });
      const controller = new AbortController();
      const added = vi.spyOn(controller.signal, "addEventListener");
      const removed = vi.spyOn(controller.signal, "removeEventListener");
      onlineManager.setOnline(false);
      const result = start(controller.signal);
      expect(unsubscribed).not.toHaveBeenCalled();
      if (end === "復帰した") onlineManager.setOnline(true);
      else controller.abort();
      await result;
      expect(unsubscribed).toHaveBeenCalledTimes(1);
      expect(removed.mock.calls).toEqual([added.mock.calls[0].slice(0, 2)]);
      spy.mockRestore();
    },
  );

  it.each([
    [
      "別の利用者に替わった",
      () =>
        client.setQueryData(authKeys.session, session("testuser_506_other")),
    ],
    [
      "ログアウトした",
      () => {
        client.clear();
      },
    ],
  ])("#506 AC-2: 待つ間に%sら、送らない", async (_, change) => {
    onlineManager.setOnline(false);
    const result = start();
    change();
    onlineManager.setOnline(true);
    await expect(result).resolves.toBe("AbortError");
    expect(send).not.toHaveBeenCalled();
  });
});
