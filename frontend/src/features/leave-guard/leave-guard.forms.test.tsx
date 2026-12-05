import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { expect, it, vi } from "vitest";
import {
  continueEditing,
  discardAndLeave,
  leaveDialogName,
  leaveLink,
  renderLeaveGuard,
} from "../../test/leave-guard-harness";
import { useLeaveConfirmation, useLeaveGuard } from "./index";

function Field({
  label,
  searchParam,
  onDiscard = () => undefined,
}: {
  label: string;
  searchParam?: string;
  onDiscard?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const navigate = useNavigate();
  const confirmation = useLeaveConfirmation();
  const focus = () => input.current?.focus();
  const { release } = useLeaveGuard({
    isDirty: value !== "",
    onDiscard,
    focus,
    searchParam,
  });
  return (
    <>
      <label>
        {label}
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      <button
        type="button"
        onClick={() => {
          release();
          release();
        }}
      >
        解除 {label}
      </button>
      <button
        type="button"
        onClick={() => {
          release();
          void navigate("/other");
        }}
      >
        保存して移る {label}
      </button>
      <button
        type="button"
        onClick={() => void confirmation?.confirmLeave({ focus })}
      >
        閉じる {label}
      </button>
      <button type="button" onClick={() => void confirmation?.confirmLeave()}>
        ログアウト {label}
      </button>
    </>
  );
}

const field = (name: string) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });
const dialog = () => screen.queryByRole("dialog", { name: leaveDialogName });
const beforeUnload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

it("#245 AC-2 T-1: 保存で解除した直後の移動は確認なしで進む", async () => {
  const { user } = renderLeaveGuard(<Field label="A" />);
  await user.type(field("A"), "testuser_001");
  await user.click(button("保存して移る A"));
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(dialog()).toBeNull();
});

it("#245 AC-2 T-1b: 片方を解除しても、もう片方の入力に対して確認する", async () => {
  const discardA = vi.fn();
  const discardB = vi.fn();
  const { user } = renderLeaveGuard(
    <>
      <Field label="A" onDiscard={discardA} />
      <Field label="B" onDiscard={discardB} />
    </>,
  );
  await user.type(field("A"), "testuser_001");
  await user.type(field("B"), "testuser_002");
  await user.click(button("保存して移る A"));
  await user.click(await discardAndLeave());
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(discardA).not.toHaveBeenCalled();
  expect(discardB).toHaveBeenCalledTimes(1);
});

it("#245 AC-1・AC-2 T-1c/T-1d: 同じ変更期間の警告を解除し、次の変更で確認を再開する", async () => {
  const { user } = renderLeaveGuard(<Field label="A" />);
  await user.type(field("A"), "testuser_001");
  expect(beforeUnload()).toBe(true);
  fireEvent.click(button("解除 A"));
  expect(beforeUnload()).toBe(false);
  await user.clear(field("A"));
  await user.type(field("A"), "testuser_002");
  expect(beforeUnload()).toBe(true);
  await user.click(leaveLink());
  await user.click(await discardAndLeave());
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(beforeUnload()).toBe(false);
});

it("#245 AC-4 T-3: 明示した入力欄に戻り、引数なしでは先に登録された入力欄に戻る", async () => {
  const { user } = renderLeaveGuard(
    <>
      <Field label="A" />
      <Field label="B" />
    </>,
  );
  await user.type(field("A"), "testuser_001");
  await user.type(field("B"), "testuser_002");
  await user.click(button("閉じる B"));
  await user.click(await continueEditing());
  await waitFor(() => expect(document.activeElement).toBe(field("B")));
  await user.click(button("ログアウト B"));
  await user.click(await continueEditing());
  await waitFor(() => expect(document.activeElement).toBe(field("A")));
});

function ThreadFields({
  onRoomDiscard,
  onReplyDiscard,
}: {
  onRoomDiscard: () => void;
  onReplyDiscard: () => void;
}) {
  const [showReply, setShowReply] = useState(true);
  return (
    <>
      <Field label="部屋" onDiscard={onRoomDiscard} />
      {showReply && (
        <Field label="返信" searchParam="thread" onDiscard={onReplyDiscard} />
      )}
      <Link to="/form?thread=B">切り替える</Link>
      <Link to="/form">閉じる</Link>
      <button type="button" onClick={() => setShowReply(false)}>
        送信完了
      </button>
    </>
  );
}

function renderThreadFields() {
  const roomDiscard = vi.fn();
  const replyDiscard = vi.fn();
  return {
    roomDiscard,
    replyDiscard,
    ...renderLeaveGuard(
      <ThreadFields
        onRoomDiscard={roomDiscard}
        onReplyDiscard={replyDiscard}
      />,
      "/form?thread=A",
    ),
  };
}

it("#245 AC-4・AC-5 T-5/T-5b: スレッド内の移動は返信だけを確認し、部屋を離れると両方を破棄する", async () => {
  const { user, router, roomDiscard, replyDiscard } = renderThreadFields();
  await user.type(field("部屋"), "testuser_001");
  await user.click(screen.getByRole("link", { name: "切り替える" }));
  expect(router.state.location.search).toBe("?thread=B");
  expect(dialog()).toBeNull();
  await user.type(field("返信"), "testuser_002");
  await user.click(screen.getByRole("link", { name: "閉じる" }));
  await user.click(await discardAndLeave());
  expect(router.state.location.search).toBe("");
  expect(replyDiscard).toHaveBeenCalledTimes(1);
  expect(roomDiscard).not.toHaveBeenCalled();
  expect(field("部屋")).toHaveProperty("value", "testuser_001");
  await user.click(leaveLink());
  await user.click(await discardAndLeave());
  await screen.findByRole("heading", { name: "別の画面です" });
  expect(replyDiscard).toHaveBeenCalledTimes(2);
  expect(roomDiscard).toHaveBeenCalledTimes(1);
});

it("#245 AC-5 T-5c: 返信の変更が消えたら、部屋の変更が残っていてもスレッドを閉じる", async () => {
  const { user, router, roomDiscard, replyDiscard } = renderThreadFields();
  await user.type(field("部屋"), "testuser_001");
  await user.type(field("返信"), "testuser_002");
  await user.click(screen.getByRole("link", { name: "閉じる" }));
  await screen.findByRole("dialog", { name: leaveDialogName });
  fireEvent.click(button("送信完了"));
  await waitFor(() => expect(router.state.location.search).toBe(""));
  expect(dialog()).toBeNull();
  expect(roomDiscard).not.toHaveBeenCalled();
  expect(replyDiscard).not.toHaveBeenCalled();
  expect(field("部屋")).toHaveProperty("value", "testuser_001");
});
