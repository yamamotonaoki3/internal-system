import { expect, test } from "../e2e/console-guard";
import { buildPng } from "../backend/test/attachment-files";

const USER = {
  id: "01JTE2E1410000000000000A01",
  loginId: "e2euser_avatar_prod",
  displayName: "画像試験の社員",
};
const VERSION = "01JTE2E1410000000000000A02";

test("#141 AC-1・AC-4: 本番相当の文書 CSP の下で同一オリジンのアバター画像を表示する", async ({
  page,
}) => {
  const png = Buffer.from(await buildPng());
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/api/users/${USER.id}/avatar`) {
      await route.fulfill({ contentType: "image/png", body: png });
      return;
    }
    const body = new Map<string, object>([
      [
        "/api/auth/session",
        {
          user: USER,
          permissions: [],
          mustChangePassword: false,
          reauthenticatedAt: null,
        },
      ],
      [
        "/api/me/profile",
        {
          ...USER,
          avatarVersion: VERSION,
          legalName: USER.displayName,
          department: null,
          jobTitle: null,
          email: "e2euser_avatar_prod@example.com",
          extension: null,
          status: { kind: "available", returnAt: null, message: null },
        },
      ],
      ["/api/me/notifications/unread-count", { count: 0 }],
    ]);
    await route.fulfill({
      json: body.get(path) ?? { items: [], nextCursor: null },
    });
  });
  const response = await page.goto("/profile");
  expect(response?.headers()["content-security-policy"]).toContain(
    "img-src 'self' data:",
  );
  const profile = page
    .getByRole("main")
    .getByRole("img", { name: USER.displayName });
  const header = page
    .getByRole("button", { name: `アカウントメニュー（${USER.displayName}）` })
    .locator("img");
  for (const image of [profile, header]) {
    await expect(image).toHaveAttribute(
      "src",
      `/api/users/${USER.id}/avatar?v=${VERSION}`,
    );
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(1);
  }
});
