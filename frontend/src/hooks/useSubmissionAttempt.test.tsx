import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { expect, it } from "vitest";
import { firePageHide, firePageShow } from "../test/page-restore-harness";
import { useSubmissionAttempt } from "./useSubmissionAttempt";

it("#469 AC-4・AC-6 T-H1: 試行の開始は同期、終了は描画の反映まで待つ", () => {
  const { result } = renderHook(useSubmissionAttempt);
  expect(result.current.busy()).toBe(false);

  let id = 0;
  act(() => {
    id = result.current.start();
    expect(result.current.busy()).toBe(true);
    expect(result.current.documentOf(id)).toBe("active");
  });
  expect(result.current.submitting).toBe(true);
  act(() => {
    result.current.settle(id);
    expect(result.current.busy()).toBe(true);
  });
  expect(result.current.busy()).toBe(false);
  expect(result.current.submitting).toBe(false);
  expect(result.current.documentOf(id)).toBe("active");
});

it("#469 AC-2・AC-3 T-H1: 復元後も離れた試行を覚え、次の試行は有効な文書から始まる", () => {
  const { result, unmount } = renderHook(useSubmissionAttempt, {
    wrapper: StrictMode,
  });
  expect(result.current.documentOf(0)).toBe("active");
  let before = 0;
  act(() => {
    before = result.current.start();
  });
  firePageHide();
  firePageShow();
  expect(result.current.documentOf(before)).toBe("hidden");

  let after = 0;
  act(() => {
    after = result.current.start();
  });
  expect(after).not.toBe(before);
  expect(result.current.documentOf(before)).toBeNull();
  expect(result.current.documentOf(after)).toBe("active");
  act(() => result.current.settle(before));
  expect(result.current.busy()).toBe(true);
  expect(result.current.submitting).toBe(true);

  unmount();
  expect(result.current.documentOf(after)).toBeNull();
  firePageHide();
  expect(result.current.documentOf(after)).toBeNull();
  act(() => result.current.settle(after));
});
