// Zugang "Nur Media": sieht allein die Media-Ansicht, kein Relay-Symbol, kein
// Chat — das Konto-Menue mit "Abmelden" bleibt. Entscheidend ist die SERVER-
// Regel (nurmedia.js, Positivliste), nicht nur die ausgeblendete Oberflaeche.
const { test, expect } = require("@playwright/test");
const {
  loginAsAdmin, login, logout, createUser, waitAppReady, postForm,
} = require("./helpers/relay");

async function nurMediaNutzer(page) {
  await loginAsAdmin(page);
  const user = await createUser(page);
  await postForm(page, "/users/media-only", { target: user.username, value: "1" });
  await logout(page);
  return user;
}

test.describe("Zugang Nur Media", () => {
  test("sieht nur Media, ohne Relay-Symbol, und kann sich abmelden", async ({ page }) => {
    const user = await nurMediaNutzer(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator("#media")).toBeVisible();
    await expect(page.locator(".mt-leer")).toBeVisible();
    for (const weg of [".navbar-brand", ".mt-raus", "#notif-btn", "#seitenmenue", "#page", "#board"]) {
      await expect(page.locator(weg), weg).toHaveCount(0);
    }
    await page.click("#mt-konto");
    const eintraege = page.locator(".mt-konto-panel .menu-item");
    await expect(eintraege).toHaveCount(4);
    // Falle gewesen: dunkle Schrift (--ink) auf dem dunklen Panel
    const hell = await eintraege.first().evaluate((e) =>
      Math.min(...getComputedStyle(e).color.match(/\d+/g).slice(0, 3).map(Number)));
    expect(hell).toBeGreaterThan(150);
    await Promise.all([page.waitForURL(/\/login/), eintraege.last().click()]);
  });

  test("Server sperrt alles ausserhalb von Media, auch den Chat", async ({ page }) => {
    const user = await nurMediaNutzer(page);
    await login(page, user.username, user.password);
    for (const url of ["/api/files", "/changed", "/search?q=a", "/chatfiles", "/circle/api/me"]) {
      const res = await page.request.get(url, { headers: { accept: "application/json" }, maxRedirects: 0 });
      expect(res.status(), url).toBe(404);
    }
    for (const url of ["/mkdir", "/profile", "/password", "/passwort-setzen", "/users/media-only"]) {
      expect((await postForm(page, url, { target: user.username, value: "0", name: "x" })).status(), url).toBe(404);
    }
    expect((await page.request.get("/mediathek/katalog")).status()).toBe(200);
  });

  test("andere sehen das Konto nicht; Zurueckschalten bringt alles wieder", async ({ page }) => {
    const user = await nurMediaNutzer(page);
    await loginAsAdmin(page);
    const anderer = await createUser(page);
    await logout(page);
    await login(page, anderer.username, anderer.password);
    await waitAppReady(page);
    expect(await page.content()).not.toContain(user.username);
    await logout(page);

    await loginAsAdmin(page);
    await postForm(page, "/users/media-only", { target: user.username, value: "0" });
    await logout(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    await expect(page.locator("#notif-btn")).toBeVisible();
    await expect(page.locator("#page")).toBeVisible();
  });

  test("Admin und Nur Media schliessen sich aus", async ({ page }) => {
    const user = await nurMediaNutzer(page);
    await loginAsAdmin(page);
    await postForm(page, "/users/admin", { target: user.username, value: "1" });
    await page.goto("/");
    await waitAppReady(page);
    const zeile = page.locator("#dlg-users tr", { hasText: user.username });
    await expect(zeile.locator(".badge", { hasText: "Nur Media" })).toHaveCount(1);
    await expect(zeile.locator(".badge", { hasText: "Admin" })).toHaveCount(0);
  });
});
