import { useLayoutEffect, useRef, useState } from "react";

type Submission = { id: number; phase: "pending" | "settled" };
export type AttemptDocument = "active" | "hidden";
type Attempt = Submission & { doc: AttemptDocument | "unmounted" };

export function useSubmissionAttempt() {
  const attempt = useRef<Attempt>({ id: 0, phase: "settled", doc: "active" });
  const [submission, setSubmission] = useState<Submission>({
    id: 0,
    phase: "settled",
  });

  useLayoutEffect(() => {
    attempt.current.doc = "active";
    function onPageHide() {
      attempt.current.doc = "hidden";
    }
    window.addEventListener("pagehide", onPageHide);
    return () => {
      attempt.current.doc = "unmounted";
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  useLayoutEffect(() => {
    // エラーが文書に反映されるまでは、フォーカスの移動などから始まる離脱も待たせる。
    if (submission.phase === "settled" && submission.id === attempt.current.id)
      attempt.current.phase = "settled";
  }, [submission]);

  function start() {
    const id = attempt.current.id + 1;
    attempt.current = { id, phase: "pending", doc: "active" };
    setSubmission({ id, phase: "pending" });
    return id;
  }

  function documentOf(id: number): AttemptDocument | null {
    const current = attempt.current;
    return current.id === id && current.doc !== "unmounted"
      ? current.doc
      : null;
  }

  function settle(id: number) {
    if (documentOf(id) !== null) setSubmission({ id, phase: "settled" });
  }

  return {
    submitting: submission.phase === "pending",
    busy: () => attempt.current.phase === "pending",
    start,
    documentOf,
    settle,
  };
}
