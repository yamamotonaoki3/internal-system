import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import {
  caseAttachment,
  respondCaseAttachments,
} from "../../test/case-attachment-handlers";
import { caseId } from "../../test/case-handlers";
import { PERSONAL_ITEMS, personalId } from "../../test/personal-space-handlers";
import { server } from "../../test/server";
import { renderInApp } from "../../test/thread-harness";
import { CaseAttachments } from "./components/CaseAttachments";
import { useCaseAttachments } from "./hooks/useCaseAttachments";

it("#436 2-8 AC-1 FE-11: 案件の添付一覧からファイルを登録できる", async () => {
  const id = caseId(436);
  const file = caseAttachment(1);
  respondCaseAttachments([file]);
  const posts: unknown[] = [];
  server.use(
    http.post(PERSONAL_ITEMS, async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json(
        {
          itemId: personalId(45),
          targetType: "file",
          targetId: file.id,
          folderId: null,
          alreadyRegistered: false,
        },
        { status: 201 },
      );
    }),
  );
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

  const { user } = renderInApp(<Attachments />);
  const region = screen.getByRole("region", { name: "添付ファイル" });
  await within(region).findByRole("link", { name: file.name });
  expect(posts).toEqual([]);
  await user.click(
    within(region).getByRole("button", {
      name: `${file.name}を整理スペースに登録`,
    }),
  );
  expect(await within(region).findByText("登録しました")).toBeDefined();
  expect(posts).toEqual([{ targetType: "file", targetId: file.id }]);
});
