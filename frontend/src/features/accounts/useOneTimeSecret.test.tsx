import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { firePageHide } from "../../test/page-restore-harness";
import { useOneTimeSecret } from "./useOneTimeSecret";

const issued = {
  loginId: "testuser_464_secret",
  initialPassword: "TEST_ONLY_464!",
};

it.each([true, false])(
  "#464 計画レビュー 重大2: 描画前の pagehide（persisted=%s）でも秘密を捨てる",
  (persisted) => {
    const { result } = renderHook(useOneTimeSecret);
    act(() => {
      result.current.show(issued);
      firePageHide(persisted);
    });
    expect(result.current.registered).toEqual({
      loginId: issued.loginId,
      initialPassword: null,
    });
    act(() => result.current.clear());
    expect(result.current.registered).toBeNull();
  },
);

it("#464 計画レビュー 重大2: フックを取り外すと pagehide の購読を解除する", () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  try {
    const { unmount } = renderHook(useOneTimeSecret);
    const listener = add.mock.calls.find(
      ([name]) => String(name) === "pagehide",
    )?.[1];
    expect(listener).toEqual(expect.any(Function));
    unmount();
    expect(remove).toHaveBeenCalledWith("pagehide", listener);
  } finally {
    add.mockRestore();
    remove.mockRestore();
  }
});
