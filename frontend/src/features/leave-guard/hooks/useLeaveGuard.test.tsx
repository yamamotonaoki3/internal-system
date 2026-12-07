import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useLeaveGuard } from "./useLeaveGuard";

function mountGuard(isDirty: boolean, busy: () => boolean) {
  return renderHook(() =>
    useLeaveGuard({
      isDirty,
      busy,
      onDiscard: () => undefined,
      focus: () => undefined,
    }),
  );
}

function warnsBeforeUnload() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

it("#464 コードレビュー 軽微6: 未入力で送信していなければ画面を閉じるときに警告しない", () => {
  mountGuard(false, () => false);
  expect(warnsBeforeUnload()).toBe(false);
});

it("#464 コードレビュー 軽微6: 未入力でも送信を開始した処理の中で閉じるときは警告する", () => {
  let busy = false;
  mountGuard(false, () => busy);
  act(() => {
    busy = true;
    expect(warnsBeforeUnload()).toBe(true);
  });
});

it("#464 コードレビュー 軽微6: 入力を変更したら送信していなくても閉じるときに警告する", () => {
  mountGuard(true, () => false);
  expect(warnsBeforeUnload()).toBe(true);
});
