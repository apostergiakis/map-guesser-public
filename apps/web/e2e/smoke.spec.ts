import { test, expect } from "@playwright/test";

test.describe("Map Guesser smoke", () => {
  test("solo round reveal keeps scorecard above map", async ({ page }) => {
    await page.goto("/");
    await page.fill('input[placeholder="Captain Cartographer"]', "E2E");
    await page.getByRole("button", { name: "Play solo" }).click();
    await expect(page.locator(".lobby")).toBeVisible({ timeout: 15000 });
    await page.getByRole("button", { name: "Start game" }).click();
    await expect(page.locator(".round__hud")).toBeVisible({ timeout: 120000 });

    const guessBtn = page.getByRole("button", { name: /Guess map|Hide map/i });
    if (await guessBtn.count()) {
      const label = await guessBtn.first().innerText();
      if (/Guess map/i.test(label)) await guessBtn.first().click();
    }
    await page.waitForTimeout(600);
    const map = page.locator(".round__guess .leaflet-container").first();
    await expect(map).toBeVisible();
    const box = await map.boundingBox();
    expect(box).toBeTruthy();
    await page.mouse.click(box!.x + box!.width * 0.55, box!.y + box!.height * 0.45);
    await page.getByRole("button", { name: /Submit guess/i }).click();

    await expect(page.locator(".reveal__card")).toBeVisible({ timeout: 60000 });
    const hit = await page.evaluate(() => {
      const card = document.querySelector(".reveal__card");
      if (!card) return false;
      const r = card.getBoundingClientRect();
      const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(el?.closest(".reveal__card"));
    });
    expect(hit).toBe(true);
  });
});
