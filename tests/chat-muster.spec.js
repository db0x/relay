// Hintergrundmuster im Gespraech: ab Werk aus, je Geraet gemerkt, Farbe nach Theme.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin, login, logout, createUser, waitAppReady, zeigeAnsicht } = require("./helpers/relay");
const { EXTERNAL } = require("./test-env");

test.skip(EXTERNAL, "braucht den circle-Container aus global-setup.js");
test.setTimeout(90000);

const muster = (page) => page.evaluate(() => {
  const s = getComputedStyle(document.getElementById("chat-thread"), "::before");
  return { da: s.content !== "none", maske: s.maskImage, farbe: s.backgroundImage, deckkraft: Number(s.opacity) };
});

test("Muster einschalten, behalten und mit dem Theme faerben", async ({ page }) => {
  await loginAsAdmin(page);
  const [anna, ben] = [await createUser(page), await createUser(page)];
  await logout(page);
  await login(page, anna.username, anna.password);
  await waitAppReady(page);
  await zeigeAnsicht(page, "chat");
  await page.fill("#chat-unlock-pw", anna.password);
  await page.click("#chat-unlock-go");
  await page.locator("#chat-unlock[hidden]").waitFor({ state: "attached", timeout: 20000 });
  await page.click("#chat-new");
  await page.locator("#dlg-chat .chat-pick-row", { hasText: ben.display }).click();
  await page.click("#dlg-chat button[type=submit]");
  await expect(page.locator("#chat-title-name")).toHaveText(ben.display);
  for (const text of ["Kinoabend am Freitag?", "Ich bringe Popcorn mit, und danach gehen wir noch etwas essen."]) {
    await page.fill("#chat-input", text);
    await page.click("#chat-send");
    await expect(page.locator(".chat-msg", { hasText: text })).not.toHaveClass(/chat-msg-pending/);
  }
  expect((await muster(page)).da).toBe(false);

  await page.evaluate(() => document.dispatchEvent(new CustomEvent("relay:chat-einstellungen")));
  const schalter = page.locator("#dlg-chat .switch-label", { hasText: "Hintergrundmuster" });
  await schalter.click();
  await page.locator("#dlg-chat .dialog-x").click();
  const hell = await muster(page);
  expect(hell.da).toBe(true);
  const url = hell.maske.match(/url\("(.+)"\)/)[1];
  expect((await page.request.get(url)).headers()["content-type"]).toContain("image/svg+xml");

  // Neu geladen: noch an; dunkel: andere Farbe oder Staerke
  await page.reload();
  await waitAppReady(page);
  await expect(page.locator("#chat")).toHaveClass(/chat-muster/);
  await page.evaluate(() => { document.documentElement.dataset.bsTheme = "dark"; });
  expect((await muster(page)).deckkraft).not.toBe(hell.deckkraft);
  await zeigeAnsicht(page, "chat");
  await page.locator(".chat-row").first().click();
  await expect(page.locator(".chat-msg").first()).toBeVisible();
  if (process.env.BILDER) for (const [name, w, h] of [["breit", 1400, 850], ["schmal", 400, 800]]) for (const th of ["light", "dark"]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((x) => { document.documentElement.dataset.bsTheme = x; }, th);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${process.env.BILDER}/${name}-${th}.png` });
  }

  await page.evaluate(() => document.dispatchEvent(new CustomEvent("relay:chat-einstellungen")));
  await schalter.click();
  await expect(page.locator("#chat")).not.toHaveClass(/chat-muster/);
});
