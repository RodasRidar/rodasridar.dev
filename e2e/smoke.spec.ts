import { expect, test } from "@playwright/test";

test("home route responds", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.ok()).toBe(true);
});
