import { env } from "cloudflare:workers";
import { afterEach, expect, it, vi } from "vitest";
import {
  insertDepartmentWithChannels,
  insertMember,
} from "../../test/department-fixtures";
import {
  cleanupMessageScenario,
  messageIds,
} from "../../test/message-fixtures";
import { deactivateDepartment } from "../../test/message-modify-fixtures";
import { insertUser } from "../../test/role-fixtures";
import { withMessages } from "../db/message.repository";
import { withRoleAssignments } from "../db/role-assignment.repository";
import { createLogger } from "../lib/logger/logger";
import { createAppAuthorizer } from "./authorizer";
import { createMessageService } from "./message.service";

afterEach(cleanupMessageScenario);

it("#154 AC-1 A-4: 投稿の確認後に部署が無効になると、IDを作り直さずに409で、行は増えない", async () => {
  const dept = await insertDepartmentWithChannels("154a 投稿の競合");
  const userId = await insertUser("testuser_154a_post_race", dept.id);
  const roomId = dept.dedicatedChannelId;
  await insertMember(roomId, userId);
  const traceId = "unit-154a-post-race";
  await withMessages(env, (repository) =>
    withRoleAssignments(env, async (roles) => {
      const maxId = vi.fn(repository.maxId);
      const insertIfOrdered = vi.fn<typeof repository.insertIfOrdered>(
        async (input) => {
          await deactivateDepartment(dept.id);
          return repository.insertIfOrdered(input);
        },
      );
      const authorizer = createAppAuthorizer(roles, {
        logger: createLogger({ traceId }),
      });
      const service = createMessageService(
        { ...repository, maxId, insertIfOrdered },
        { authorizer },
      );
      await expect(
        service.post({ userId, traceId }, roomId, "[UNIT_TEST] 投稿"),
      ).rejects.toMatchObject({
        code: "CONFLICT",
        status: 409,
        message: "部署が無効になっているため、投稿できません",
      });
      expect(insertIfOrdered).toHaveBeenCalledTimes(1);
      expect(maxId).not.toHaveBeenCalled();
    }),
  );
  expect(await messageIds(roomId)).toEqual([]);
});
