// Bildlaufleiste von Dateien und Board (js/core/rollleiste.js): schmal, ueber
// dem Inhalt, oben und unten 24px frei. <main> bleibt selbst der Rollbereich.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, createUser, logout, login, waitAppReady, zeigeAnsicht } = require("./helpers/relay");

const LEISTE = ".relay-mitte > .os-scrollbar-vertical";

test("Dateien rollen mit der schmalen Leiste, die Stelle bleibt beim Ansichtswechsel", async ({ page }) => {
  await loginAsAdmin(page);
  const u = await createUser(page);
  await logout(page);
  await login(page, u.username, u.password);
  await waitAppReady(page);
  await page.setViewportSize({ width: 1000, height: 400 });
  // Hoehe ohne 30 Uploads: der Inhalt zaehlt, nicht seine Herkunft
  await page.evaluate(() => {
    const d = document.createElement("div");
    d.style.height = "1200px";
    document.getElementById("page").append(d);
  });
  const main = page.locator("#ansichten");
  await expect(page.locator(LEISTE)).toHaveClass(/os-scrollbar-visible/);
  // die native Leiste ist weg und nimmt keinen Platz
  expect(await main.evaluate((m) => m.offsetWidth - m.clientWidth)).toBe(0);
  const m = await main.boundingBox();
  const spur = await page.locator(`${LEISTE} .os-scrollbar-track`).boundingBox();
  expect(Math.round(spur.y - m.y)).toBe(24);
  expect(Math.round(m.y + m.height - spur.y - spur.height)).toBe(24);

  await page.mouse.move(400, 250);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(300);
  await zeigeAnsicht(page, "board");
  await expect(page.locator(LEISTE)).not.toHaveClass(/os-scrollbar-visible/);
  await zeigeAnsicht(page, "page");
  await expect.poll(() => main.evaluate((e) => e.scrollTop)).toBe(300);
});
