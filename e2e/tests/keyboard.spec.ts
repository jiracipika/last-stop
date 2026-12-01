import { expect, test } from "@playwright/test";

test("denied mouse capture leaves keyboard play available and pause releases movement", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLElement.prototype.requestPointerLock = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
  });
  await page.goto("http://127.0.0.1:5173");
  await page.getByText("More ways to play", { exact: true }).click();
  await page.getByRole("button", { name: "Solo run (online)" }).click();
  await page.getByRole("button", { name: "Clock in" }).click();
  await page.locator(".click-catch").click();
  await expect(page.locator(".lock-hint")).toBeVisible();
  const forward = () => page.evaluate<number>("window.__laststop.engine().input.frame().mz");
  await page.keyboard.down("w");
  await expect.poll(forward).toBe(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Back to work" })).toBeVisible();
  await expect.poll(forward).toBe(0);
  await page.keyboard.up("w");
  await page.keyboard.down("w");
  expect(await forward()).toBe(0);
  await page.keyboard.up("w");
  await page.getByRole("button", { name: "Back to work" }).click();
  await page.keyboard.down("w");
  await expect.poll(forward).toBe(1);
  await page.keyboard.up("w");
});
