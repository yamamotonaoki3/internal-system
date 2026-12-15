import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { describeRejectReasonDialog } from "../../../test/reject-reason-dialog";
import { RejectReasonDialog } from "./RejectReasonDialog";

describeRejectReasonDialog("S-29", RejectReasonDialog);

it("#506 AC-3 S-29 の理由の欄の誤り（422）は、欄の文として出す", () => {
  render(
    <RejectReasonDialog
      pending={false}
      serverError="理由を入力し直してください"
      onSubmit={() => undefined}
      onClose={() => undefined}
    />,
  );
  expect(screen.getByRole("textbox").getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByText("理由を入力し直してください")).toBeTruthy();
});
