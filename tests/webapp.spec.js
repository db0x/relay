// Relay als installierbare Web-App (backend/webapp.js): Manifest und Icons
// muessen ohne Anmeldung abrufbar sein, sonst bietet kein Browser es an.
const { test, expect } = require("@playwright/test");
const { loginAsAdmin } = require("./helpers/relay");

test("Manifest und Icons sind ohne Anmeldung da", async ({ page, request }) => {
  await page.goto("/login");
  const href = await page.locator("link[rel=manifest]").getAttribute("href");
  const r = await request.get(href);
  expect(r.headers()["content-type"]).toContain("application/manifest+json");
  const m = await r.json();
  expect(m).toMatchObject({ display: "standalone", start_url: "/", scope: "/" });
  for (const i of m.icons) {
    const png = await (await request.get(i.src)).body();
    // Breite und Hoehe stehen im PNG-Kopf
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes);
  }
});

test("Chromium haelt Relay fuer installierbar", async ({ page }) => {
  await loginAsAdmin(page);
  const cdp = await page.context().newCDPSession(page);
  const { errors } = await cdp.send("Page.getAppManifest");
  expect(errors).toEqual([]);
  // Der Testbrowser laeuft wie inkognito — alles andere waere ein echtes Hindernis
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== "in-incognito")).toEqual([]);
});

test("Statusleiste folgt der Darstellung", async ({ page }) => {
  await loginAsAdmin(page);
  const farbe = page.locator("meta[name=theme-color]");
  await page.click("#notif-btn");
  await page.click("[data-theme-wahl=dunkel]");
  await expect(farbe).toHaveAttribute("content", "#212529");
  await page.click("[data-theme-wahl=system]");
  await expect(farbe).toHaveAttribute("content", "#ffffff");
});
