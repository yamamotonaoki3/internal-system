// #506 AC-2：守りの中断の合図を、ダイアログ自身の中断とまとめる小さな関数
import { describe, expect, it } from "vitest";
import { linkAbort } from "./link-abort";

describe("#506 AC-2 linkAbort", () => {
  it("#506 AC-2: 元の合図が止まると、つないだ子も止まる", () => {
    const parent = new AbortController();
    const child = linkAbort(parent.signal);
    expect(child.signal.aborted).toBe(false);
    parent.abort();
    expect(child.signal.aborted).toBe(true);
  });

  it("#506 AC-2: 子だけ止めても、元は止まらない", () => {
    const parent = new AbortController();
    const child = linkAbort(parent.signal);
    child.abort();
    expect(child.signal.aborted).toBe(true);
    expect(parent.signal.aborted).toBe(false);
  });

  it("#506 AC-2: すでに止まった合図につなぐと、最初から止まっている", () => {
    const parent = new AbortController();
    parent.abort();
    expect(linkAbort(parent.signal).signal.aborted).toBe(true);
  });

  it("#506 AC-2: 合図が無いときは、独立した AbortController を返す", () => {
    const child = linkAbort();
    expect(child.signal.aborted).toBe(false);
    child.abort();
    expect(child.signal.aborted).toBe(true);
  });
});
