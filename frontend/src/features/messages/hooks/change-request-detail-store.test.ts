import { expect, it, vi } from "vitest";
import { ROOM_ID } from "../../../test/message-handlers";
import { newClient, SELF } from "../../../test/thread-harness";
import { changeRequestKeys } from "../api/query-keys";
import {
  ChangeRequestDetailStore,
  type Marks,
} from "./change-request-detail-store";

it("#481 7-2 AC-6: 削除済みの対象に閉じる詳細があるときだけ購読者に伝える", () => {
  const client = newClient();
  const store = new ChangeRequestDetailStore(client, ROOM_ID, SELF.id);
  const marked = "01JTESTMSG0000000000000481";
  const unmarked = "01JTESTMSG0000000000000482";
  client.setQueryData<Marks>(
    changeRequestKeys.marks(ROOM_ID),
    new Map([[marked, ["edit"]]]),
  );
  const notify = vi.fn();
  const unsubscribe = store.subscribe(notify);
  const stopTracking = store.trackDeletions();
  try {
    store.open("room", marked, ["edit"]);
    const opened = store.current("room", marked);
    if (opened === undefined) throw new Error("対象の詳細が必要です");
    client.setQueryData(opened.key, []);
    expect(notify).toHaveBeenCalledTimes(1);
    store.expireDeletedTarget("別の部屋", marked);
    store.expireDeletedTarget(ROOM_ID, unmarked);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(opened.key)).toBeDefined();

    store.confirmDeleted(marked);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(opened.key)).toBeUndefined();
    expect(store.canOpen(marked)).toBe(false);
    store.confirmDeleted(marked);
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    stopTracking();
    unsubscribe();
  }
});

it("#481 7-2 AC-6: 古い詳細の成功は、新しい回や別の投稿の詳細を閉じない", () => {
  const client = newClient();
  const store = new ChangeRequestDetailStore(client, ROOM_ID, SELF.id);
  const marked = "01JTESTMSG0000000000000481";
  const another = "01JTESTMSG0000000000000482";
  const thread = `thread:${marked}` as const;
  client.setQueryData<Marks>(
    changeRequestKeys.marks(ROOM_ID),
    new Map([
      [marked, ["edit"]],
      [another, ["edit"]],
    ]),
  );
  store.open("room", another, ["edit"]);
  store.open("room", marked, ["edit"]);
  store.open(thread, marked, ["edit"]);
  const old = store.current("room", marked);
  const latest = store.current(thread, marked);
  if (old === undefined || latest === undefined)
    throw new Error("2回分の詳細が必要です");
  client.setQueryData(old.key, []);
  client.setQueryData(latest.key, []);

  store.confirmDetailLoaded(old.id);
  expect(store.current(thread, marked)).toBe(latest);
  expect(store.current("room", another)).toBeDefined();
  expect(client.getQueryState(old.key)).toBeDefined();
  store.confirmDetailLoaded(latest.id);
  expect(store.current("room", marked)).toBeUndefined();
  expect(client.getQueryState(old.key)).toBeUndefined();
  expect(store.current(thread, marked)).toBe(latest);
  expect(client.getQueryState(latest.key)).toBeDefined();
  expect(store.current("room", another)).toBeDefined();
});

it("#481 7-2 AC-6: 要約が未取得か印の一部しか返っていないときは詳細を開かない", () => {
  const client = newClient();
  const store = new ChangeRequestDetailStore(client, ROOM_ID, SELF.id);
  const first = "01JTESTMSG0000000000000481";
  const second = "01JTESTMSG0000000000000482";
  store.open("room", first, ["edit"]);
  expect(store.current("room", first)).toBeUndefined();
  client.setQueryData<Marks>(
    changeRequestKeys.marks(ROOM_ID),
    new Map([[first, ["edit"]]]),
  );
  store.open("room", second, ["edit"]);
  store.open("room", first, ["edit", "delete"]);
  expect(store.current("room", first)).toBeUndefined();
  expect(store.current("room", second)).toBeUndefined();
});

it("#481 7-2 AC-6: 開き直した回だけを使い、失効した回を閉じ直しても変更を通知しない", () => {
  const client = newClient();
  const store = new ChangeRequestDetailStore(client, ROOM_ID, SELF.id);
  const marked = "01JTESTMSG0000000000000481";
  client.setQueryData<Marks>(
    changeRequestKeys.marks(ROOM_ID),
    new Map([[marked, ["edit"]]]),
  );
  store.open("room", marked, ["edit"]);
  const earlier = store.current("room", marked);
  if (earlier === undefined) throw new Error("開き直す前の詳細が必要です");
  client.setQueryData(earlier.key, []);
  const notify = vi.fn();
  const unsubscribe = store.subscribe(notify);
  store.open("room", marked, ["edit"]);
  const current = store.current("room", marked);
  if (current === undefined) throw new Error("開き直した詳細が必要です");
  expect(store.isVisible(earlier.id)).toBe(false);
  expect(store.isVisible(current.id)).toBe(true);
  expect(client.getQueryState(earlier.key)).toBeUndefined();
  expect(notify).toHaveBeenCalledTimes(1);

  store.close(earlier.id);
  store.confirmDetailLoaded(earlier.id);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(store.current("room", marked)).toBe(current);
  unsubscribe();
  store.close(current.id);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("#481 7-2 AC-6: スレッドの拒否を購読者へ伝え、部屋一覧の詳細は維持する", () => {
  const client = newClient();
  const store = new ChangeRequestDetailStore(client, ROOM_ID, SELF.id);
  const marked = "01JTESTMSG0000000000000481";
  const thread = `thread:${marked}` as const;
  client.setQueryData<Marks>(
    changeRequestKeys.marks(ROOM_ID),
    new Map([[marked, ["edit"]]]),
  );
  store.open(thread, marked, ["edit"]);
  store.open("room", marked, ["edit"]);
  const opened = store.current(thread, marked);
  if (opened === undefined) throw new Error("スレッドの詳細が必要です");
  client.setQueryData(opened.key, []);
  const notify = vi.fn();
  const unsubscribe = store.subscribe(notify);
  store.expireSurface(thread);
  expect(client.getQueryState(opened.key)).toBeUndefined();
  expect(store.current("room", marked)).toBeDefined();
  expect(notify).toHaveBeenCalledTimes(1);
  store.expireSurface(thread);
  expect(notify).toHaveBeenCalledTimes(1);
  unsubscribe();
});
