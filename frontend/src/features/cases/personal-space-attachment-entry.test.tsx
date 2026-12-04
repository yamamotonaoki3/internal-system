import { screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  caseAttachment,
  respondCaseAttachments,
} from "../../test/case-attachment-handlers";
import { caseId } from "../../test/case-handlers";
import { renderInApp } from "../../test/thread-harness";
import { CaseAttachments } from "./components/CaseAttachments";
import { useCaseAttachments } from "./hooks/useCaseAttachments";

it("#450 AC-1: 案件の添付一覧に登録ボタンがない", async () => {
  const id = caseId(436);
  const file = caseAttachment(1);
  respondCaseAttachments([file]);
  function Attachments() {
    const data = useCaseAttachments(id, true);
    return (
      <CaseAttachments
        caseId={id}
        attachments={data}
        visibilityTarget={null}
        onVisibilityTargetChange={() => undefined}
      />
    );
  }

  renderInApp(<Attachments />);
  const region = within(screen.getByRole("region", { name: "添付ファイル" }));
  await region.findByRole("link", { name: file.name });
  expect(
    region.getByRole("button", { name: "元のメッセージへ" }),
  ).toBeDefined();
  expect(
    region.queryAllByRole("button", { name: /整理スペースに登録/ }),
  ).toHaveLength(0);
});
