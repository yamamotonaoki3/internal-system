import { useEffect, useRef } from "react";

export type DecisionFeedback = {
  text: string;
  kind:
    "success" | "error" | "checking" | "checked" | "checkFailed" | "forbidden";
};

export function DecisionNotice({ notice }: { notice: DecisionFeedback }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (notice.kind !== "forbidden") ref.current?.focus();
  }, [notice]);
  return (
    <p
      ref={ref}
      tabIndex={-1}
      role={
        notice.kind === "success" || notice.kind === "checked"
          ? "status"
          : "alert"
      }
      className="mb-4 rounded-md border border-border-strong px-3 py-2"
    >
      {notice.text}
    </p>
  );
}
