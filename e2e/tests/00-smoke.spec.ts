import { test, expect } from "@playwright/test";
test("stack serves /login", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
});
