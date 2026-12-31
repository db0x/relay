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
    const panel = page.locator("#mt-konto-panel");
    await expect(panel).toBeVisible();
    await expect(page.locator("#profil-zu")).toBeFocused();
    // Schublade: ganze Hoehe am rechten Rand, nicht im Media-Kopf gefangen
    await expect.poll(async () => {
      const b = await panel.boundingBox(), v = page.viewportSize();
      return [Math.round(b.x + b.width) - v.width, Math.round(b.height) - v.height];
    }).toEqual([0, 0]);
    // Fernbedienung: rechts durch die Sprachen, Zurueck schliesst
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowRight");
    await expect(panel.locator('[data-sprach-wahl="en"]')).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(panel).toBeHidden();
    await expect(page.locator("#mt-konto")).toBeFocused();
    await page.keyboard.press("Enter");
    const eintraege = panel.locator(".menu-item");
    await expect(eintraege).toHaveCount(2);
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
    for (const url of ["/mkdir", "/theme", "/doc-tab", "/passwort-setzen", "/users/media-only"]) {
      expect((await postForm(page, url, { target: user.username, value: "0", name: "x" })).status(), url).toBe(404);
    }
    expect((await page.request.get("/mediathek/katalog")).status()).toBe(200);
  });

  test("Mein Konto: Profilbild, Name und Passwort, per Fernbedienung zu bedienen", async ({ page }) => {
    const user = await nurMediaNutzer(page);
    await login(page, user.username, user.password);
    await waitAppReady(page);
    const dlg = page.locator("#dlg-account");
    const auf = async () => {
      await page.click("#mt-konto");
      await page.click('#mt-konto-panel [data-dialog="dlg-account"]');
      await expect(dlg).toBeVisible();
    };
    await auf();
    await expect(dlg.locator("#acc-doc-tab")).toHaveCount(0);
    await expect(dlg.locator(".avatar-edit")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(dlg.locator("#acc-display")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Backspace");
    await expect(dlg).toBeHidden();
    await expect(page.locator("#mt-konto")).toBeFocused();

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await Promise.all([page.waitForNavigation(),
      dlg.locator("input[type=file]").setInputFiles({ name: "ich.png", mimeType: "image/png", buffer: png })]);
    await waitAppReady(page);
    await expect(page.locator("#flash-tray .flash.ok")).toBeVisible();
    await expect(page.locator("#dlg-account img.avatar-preview")).toHaveCount(1);
    // durchsichtige Stellen bleiben durchsichtig: keine Initialen-Farbe dahinter
    await expect(page.locator("#mt-konto-panel .chat-av-face")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    // der Knopf bleibt das Media-Symbol, auch mit Profilbild
    await expect(page.locator("#mt-konto img")).toHaveAttribute("src", /media\.svg/);

    await auf();
    await dlg.locator("#acc-display").fill("Wohnzimmer");
    await Promise.all([page.waitForNavigation(), dlg.locator('form[action$="/profile"] button').click()]);
    await waitAppReady(page);
    await expect(page.locator("#mt-konto-panel .profil-name")).toHaveText("Wohnzimmer");

    // falsches altes Passwort: abgelehnt, Dialog geht am Feld wieder auf
    await postForm(page, "/password", { old: "falsch", new1: "Neues-Passwort-42", new2: "Neues-Passwort-42" });
    await page.goto("/");
    await expect(dlg.locator("input[name=old]")).toHaveClass(/field-invalid/);
    await expect(dlg).toBeVisible();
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
